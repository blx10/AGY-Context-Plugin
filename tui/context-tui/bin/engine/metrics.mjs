/**
 * Metrics, live quota, guidance history, and snapshot loader for AGY Context TUI.
 *
 * Parity layer with the GUI sidecar (`app.js` + `main.mjs`):
 * - Same 12 context categories and efficiency score formula
 * - Same 6 guidance rules + persistent per-conversation guidance history
 * - Same Caveman USD savings & session/30d/all-time SQLite cost summaries
 * - Same live `agy usage --json` quota fetcher with 60s TTL cache
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import {
  ID_RE,
  analyzeConversation,
  findAppDataDirs,
  listRecentConversations,
  resolveConversationAppData,
  summarizeConversationUsage,
} from './analyzer.mjs';
import { CostStore } from './cost_store.mjs';
import { getSidecarDataDir, loadPricingConfig } from './pricing.mjs';

export const CATEGORIES = [
  { key: 'messages', label: 'Messages', ansi: 39, always: true },
  { key: 'agentResponses', label: 'Agent responses', ansi: 77, expandGroup: 'agent', always: true },
  { key: 'toolCalls', label: 'Tool calls', ansi: 214, expandGroup: 'tools', always: true },
  { key: 'mcpTools', label: 'MCP tools', ansi: 177 },
  { key: 'systemTools', label: 'System tools', ansi: 81, always: true },
  { key: 'systemPrompt', label: 'System prompt', ansi: 110, always: true },
  { key: 'rulesFiles', label: 'Rules & memory', ansi: 221 },
  { key: 'skills', label: 'Skills', ansi: 114 },
  { key: 'mcpInstructions', label: 'MCP server instructions', ansi: 141 },
  { key: 'customAgents', label: 'Custom agents', ansi: 209 },
  { key: 'systemMessages', label: 'System messages', ansi: 247 },
  { key: 'checkpointBuffer', label: 'Checkpoint buffer', ansi: 204 },
];

// ---------------------------------------------------------------------------
// Formatters (1:1 with GUI app.js)
// ---------------------------------------------------------------------------

export function fmtTok(n) {
  const v = Number(n) || 0;
  if (v >= 1_000_000) {
    const m = v / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
  return String(v);
}

export function fmtLimit(n) {
  const v = Number(n) || 0;
  if (v === 1048576 || v === 1000000) return '1M';
  if (v === 2097152 || v === 2000000) return '2M';
  if (v === 512000 || v === 524288) return '512k';
  if (v === 256000 || v === 262144) return '256k';
  if (v === 200000) return '200k';
  if (v === 131072 || v === 128000) return '128k';
  if (v === 65536) return '64k';
  if (v === 32768) return '32k';
  if (v >= 1_000_000) return `${+(v / 1_000_000).toFixed(1)}M`;
  if (v >= 1000) return `${Math.round(v / 1000)}k`;
  return String(v);
}

export function fmtPct(tokens, limit) {
  if (!limit) return '0.0%';
  return `${((tokens / limit) * 100).toFixed(1)}%`;
}

export function fmtUsd(amount) {
  const v = Number(amount) || 0;
  if (v <= 0) return '$0.00';
  if (v < 0.0001) return '<$0.0001';
  if (v < 0.01) return `$${v.toFixed(4)}`;
  if (v < 1) return `$${v.toFixed(3)}`;
  return `$${v.toFixed(2)}`;
}

export function fmtUsdSigned(amount) {
  const val = Number(amount) || 0;
  return `${val >= 0 ? '+' : '-'}${fmtUsd(Math.abs(val))}`;
}

export function fmtResetShort(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function quotaTone(remainingPct) {
  if (remainingPct >= 50) return 'good';
  if (remainingPct >= 20) return 'warn';
  return 'bad';
}

export function detectSourceFromAppData(appData) {
  const name = basename(String(appData || '')).toLowerCase();
  if (name.includes('cli')) return 'cli';
  if (name.includes('antigravity')) return 'app';
  return name || 'unknown';
}

// ---------------------------------------------------------------------------
// Live Quota (`agy usage --json`)
// ---------------------------------------------------------------------------

const LIVE_QUOTA_TTL_MS = 60_000;
const ACTIVE_ACCOUNT_TTL_MS = 60_000;
let liveQuotaCache = { data: null, fetchedAtMs: 0, error: null };
let liveQuotaInFlight = null;
let activeAccountCache = { data: null, fetchedAtMs: 0 };
let activeAccountInFlight = null;

function liveQuotaCacheFile() {
  return join(getSidecarDataDir(), 'live_quota_cache.json');
}

function readDiskLiveQuotaCache() {
  try {
    const p = liveQuotaCacheFile();
    if (!existsSync(p)) return null;
    const parsed = JSON.parse(readFileSync(p, 'utf-8'));
    if (parsed && parsed.data && Number.isFinite(parsed.fetchedAtMs)) {
      return parsed;
    }
  } catch {}
  return null;
}

function writeDiskLiveQuotaCache(entry) {
  try {
    const p = liveQuotaCacheFile();
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify({ data: entry.data, fetchedAtMs: entry.fetchedAtMs }), 'utf-8');
  } catch {}
}

function resolveAgyBin() {
  const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const candidates = [
    process.env.AGY_BIN,
    ...(process.platform === 'win32'
      ? [
          join(localAppData, 'agy', 'bin', 'agy.exe'),
          join(homedir(), '.local', 'bin', 'agy.exe'),
        ]
      : [
          '/opt/homebrew/bin/agy',
          '/usr/local/bin/agy',
          join(homedir(), '.local', 'bin', 'agy'),
        ]),
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return process.platform === 'win32' ? 'agy.exe' : 'agy';
}

export function parseAgyUsageJson(stdout) {
  const raw = String(stdout || '').trim();
  const start = raw.indexOf('{');
  if (start < 0) return null;
  const parsed = JSON.parse(raw.slice(start));
  const data = parsed?.command?.data;
  if (!data || !Array.isArray(data.groups)) return null;
  const groups = data.groups.map((g) => ({
    name: String(g.name || ''),
    description: String(g.description || ''),
    buckets: (Array.isArray(g.buckets) ? g.buckets : []).map((b) => ({
      id: String(b.id || ''),
      name: String(b.name || ''),
      window: String(b.window || ''),
      remainingFraction: Number.isFinite(Number(b.remaining_fraction)) ? Number(b.remaining_fraction) : null,
      remainingPct: Number.isFinite(Number(b.remaining_fraction))
        ? Number((Number(b.remaining_fraction) * 100).toFixed(1))
        : null,
      resetTime: b.reset_time || null,
      description: String(b.description || ''),
    })),
  }));
  return {
    source: 'agy usage',
    fetchedAt: new Date().toISOString(),
    description: String(data.description || ''),
    groups,
  };
}

export function parseAgyLoginStatus(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return null;
  const emailMatch = raw.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/);
  if (emailMatch) {
    const email = emailMatch[1];
    return { id: email.toLowerCase(), label: email, shortLabel: email.split('@')[0] };
  }
  const signedMatch = raw.match(/signed in as\s+([^\n(]+)/i);
  if (signedMatch) {
    const label = signedMatch[1].trim();
    if (label) {
      return { id: label.toLowerCase(), label, shortLabel: label.includes('@') ? label.split('@')[0] : label };
    }
  }
  return null;
}

export function fetchActiveAccount(force = false, timeoutMs = 5000) {
  const now = Date.now();
  if (!force && activeAccountCache.fetchedAtMs > 0 && now - activeAccountCache.fetchedAtMs < ACTIVE_ACCOUNT_TTL_MS) {
    return Promise.resolve(activeAccountCache.data);
  }
  if (activeAccountInFlight) return activeAccountInFlight;

  const bin = resolveAgyBin();
  activeAccountInFlight = new Promise((resolve) => {
    execFile(bin, ['login', '--status'], { timeout: timeoutMs, maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
      activeAccountInFlight = null;
      const parsed = parseAgyLoginStatus(`${stdout || ''}\n${stderr || ''}`);
      if (parsed) {
        activeAccountCache = { data: parsed, fetchedAtMs: Date.now() };
        resolve(parsed);
        return;
      }
      if (!err) activeAccountCache = { data: activeAccountCache.data, fetchedAtMs: Date.now() };
      resolve(activeAccountCache.data);
    });
  });
  return activeAccountInFlight;
}

export function fetchLiveQuota(force = false, timeoutMs = 8000) {
  const now = Date.now();
  if (!force && liveQuotaCache.data && now - liveQuotaCache.fetchedAtMs < LIVE_QUOTA_TTL_MS) {
    return Promise.resolve(liveQuotaCache.data);
  }
  if (!force) {
    const disk = readDiskLiveQuotaCache();
    if (disk && now - disk.fetchedAtMs < LIVE_QUOTA_TTL_MS) {
      liveQuotaCache = { data: disk.data, fetchedAtMs: disk.fetchedAtMs, error: null };
      return Promise.resolve(disk.data);
    }
  }
  if (liveQuotaInFlight) return liveQuotaInFlight;

  const bin = resolveAgyBin();
  liveQuotaInFlight = new Promise((resolve) => {
    execFile(bin, ['usage', '--json'], { timeout: timeoutMs, maxBuffer: 512 * 1024 }, (err, stdout, stderr) => {
      liveQuotaInFlight = null;
      const combinedErr = `${stdout || ''} ${stderr || ''} ${err?.message || ''}`;
      if (!err && stdout) {
        try {
          const parsed = parseAgyUsageJson(stdout);
          if (parsed) {
            liveQuotaCache = { data: parsed, fetchedAtMs: Date.now(), error: null };
            writeDiskLiveQuotaCache(liveQuotaCache);
            resolve(parsed);
            return;
          }
          if (/no quota summary is available/i.test(combinedErr)) {
            liveQuotaCache = { data: null, fetchedAtMs: Date.now(), error: 'no_quota_summary' };
            resolve(null);
            return;
          }
        } catch (parseErr) {
          liveQuotaCache.error = String(parseErr?.message || 'parse_error');
        }
      } else {
        if (/no quota summary is available/i.test(combinedErr)) {
          liveQuotaCache = { data: null, fetchedAtMs: Date.now(), error: 'no_quota_summary' };
          resolve(null);
          return;
        }
        liveQuotaCache.error = String(err?.message || 'agy_usage_failed');
      }
      resolve(liveQuotaCache.data);
    });
  });
  return liveQuotaInFlight;
}

// ---------------------------------------------------------------------------
// Efficiency, Guidance & Caveman USD (1:1 with GUI app.js)
// ---------------------------------------------------------------------------

export function computeCavemanUsdSavings(snap) {
  const cm = snap?.caveman;
  const models = snap?.details?.modelUsage || [];
  let totalOutTokens = 0;
  let totalOutCost = 0;
  let fallbackOutRate = 0;
  let inRate = 0;
  let cachedRate = 0;

  for (const m of models) {
    totalOutTokens += Number(m.outputTokens) || 0;
    totalOutCost += Number(m.outputCostUsd) || 0;
    const r = m.rates || {};
    if (!fallbackOutRate && typeof r.output === 'number') fallbackOutRate = r.output;
    if (!inRate && typeof r.input === 'number') inRate = r.input;
    if (!cachedRate && typeof r.cachedInput === 'number') cachedRate = r.cachedInput;
  }

  const outRatePer1M = totalOutTokens > 0 && totalOutCost > 0
    ? (totalOutCost / totalOutTokens) * 1_000_000
    : fallbackOutRate;
  const grossSavedUsd = ((Number(cm?.grossSavedTokens) || 0) / 1_000_000) * outRatePer1M;
  const turns = Math.max(1, Number(snap?.plannerTurnCount) || 1);
  const overheadUsd =
    ((Number(cm?.overheadTokens) || 0) / 1_000_000) *
    (inRate + cachedRate * Math.max(0, turns - 1));
  const netSavedUsd = grossSavedUsd - overheadUsd;

  return { grossSavedUsd, overheadUsd, netSavedUsd, outRatePer1M };
}

export function buildSessionCostSummary(snap, billingFilter = 'all') {
  const allModels = snap?.details?.modelUsage || [];
  const models = billingFilter === 'quota' || billingFilter === 'payg'
    ? allModels.filter((m) => (m.billingMode === 'payg' ? 'payg' : 'quota') === billingFilter)
    : allModels;
  let turns = 0;
  let inputTokens = 0;
  let cachedTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let totalCostUsd = 0;
  let inputCostUsd = 0;
  let cachedCostUsd = 0;
  let outputCostUsd = 0;
  for (const m of models) {
    turns += Number(m.turns) || 0;
    inputTokens += Number(m.inputTokens) || 0;
    cachedTokens += Number(m.cachedTokens) || 0;
    outputTokens += Number(m.outputTokens) || 0;
    totalTokens += Number(m.totalTokens) || 0;
    totalCostUsd += Number(m.costUsd) || 0;
    inputCostUsd += Number(m.inputCostUsd) || 0;
    cachedCostUsd += Number(m.cachedCostUsd) || 0;
    outputCostUsd += Number(m.outputCostUsd) || 0;
  }
  if (billingFilter === 'all' && snap?.cost?.totalUsd > 0) totalCostUsd = snap.cost.totalUsd;
  const cm = snap?.caveman;
  const cmUsd = computeCavemanUsdSavings(snap);
  const totalAllOut = allModels.reduce((acc, m) => acc + (Number(m.outputTokens) || 0), 0);
  const totalAllTurns = allModels.reduce((acc, m) => acc + (Number(m.turns) || 0), 0);
  const cmShare = billingFilter === 'all'
    ? 1
    : totalAllOut > 0
      ? outputTokens / totalAllOut
      : totalAllTurns > 0
        ? turns / totalAllTurns
        : 0;
  return {
    sessionCount: turns > 0 ? 1 : 0,
    totalTurns: turns || (billingFilter === 'all' ? Number(snap?.plannerTurnCount) || 0 : 0),
    inputTokens,
    cachedTokens,
    outputTokens,
    totalTokens,
    totalCostUsd,
    inputCostUsd,
    cachedCostUsd,
    outputCostUsd,
    cavemanSavedTokens: cm?.active ? Math.round((cm.grossSavedTokens || 0) * cmShare) : 0,
    cavemanSavedUsd: cm?.active ? (cmUsd.grossSavedUsd || 0) * cmShare : 0,
    byModel: models.map((m) => ({ ...m, sessions: 1 })),
  };
}

export function computeEfficiencyAndGuidance(snap) {
  const cache = snap.cache || {};
  const cats = snap.categories || {};
  const details = snap.details || {};
  const limit = snap.contextLimit || 1048576;
  const used = Number(snap.usedTokens) || 0;
  const usedPct = Number(snap.usedPercent) || 0;
  const turns = Number(snap.plannerTurnCount) || 0;
  const hasSessionCache = typeof cache.sessionCacheHitRatio === 'number' && turns > 1;
  const lastHit = Number(cache.cacheHitRatio) || 0;
  const effHit = hasSessionCache ? Number(cache.sessionCacheHitRatio) : lastHit;

  let cacheSavedUsd = 0;
  for (const m of details.modelUsage || []) {
    const r = m.rates || {};
    const cached = Number(m.cachedTokens) || 0;
    if (cached > 0 && typeof r.input === 'number' && typeof r.cachedInput === 'number') {
      cacheSavedUsd += (cached / 1_000_000) * Math.max(0, r.input - r.cachedInput);
    }
  }

  const staticOverhead =
    (cats.rulesFiles || 0) +
    (cats.mcpTools || 0) +
    (cats.mcpInstructions || 0) +
    (cats.skills || 0);
  const toolShare = used > 0 ? (cats.toolCalls || 0) / used : 0;
  const sinceLastCache = cats.sinceLastCache || 0;

  let score = 100;
  if (turns >= 2) score -= Math.max(0, 90 - effHit) * 0.45;
  if (usedPct > 65) score -= (usedPct - 65) * 1.1;
  if (toolShare > 0.35 && used > 20000) score -= (toolShare - 0.35) * 35;
  if (staticOverhead > 20000) score -= Math.min(18, ((staticOverhead - 20000) / 10000) * 4);
  score = Math.max(5, Math.min(100, Math.round(score)));

  const scoreTone = score >= 60 ? 'good' : score >= 40 ? 'warn' : 'bad';
  const scoreLabel =
    score >= 80 ? 'Optimal' : score >= 60 ? 'Good' : score >= 40 ? 'Watch' : 'High burn';

  const tips = [];

  if (usedPct >= 85) {
    tips.push({
      kind: 'context-bad',
      tone: 'bad',
      title: `Context at ${usedPct}% (${fmtTok(snap.freeTokens)} left)`,
      detail: 'Run /compact or start a new session soon to avoid heavy truncation and cache misses.',
    });
  } else if (usedPct >= 70) {
    tips.push({
      kind: 'context-warn',
      tone: 'warn',
      title: `Context at ${usedPct}% (${fmtTok(snap.freeTokens)} left)`,
      detail: 'Good checkpoint to /compact before starting a large new subtask.',
    });
  }

  if (turns >= 3 && effHit < 60) {
    tips.push({
      kind: 'low-cache',
      tone: 'warn',
      title: `Low session cache hit (${effHit}%)`,
      detail: 'Avoid switching models or editing always-on rules/MCP servers mid-thread so prefixes stay cached.',
    });
  }

  if (sinceLastCache >= 15000) {
    tips.push({
      kind: 'uncached-spike',
      tone: 'warn',
      title: `Heavy uncached spike (+${fmtTok(sinceLastCache)} last turn)`,
      detail: 'Keep file reads and command outputs targeted to preserve prompt cache reuse.',
    });
  }

  if (toolShare >= 0.45 && used >= 30000) {
    tips.push({
      kind: 'tool-heavy',
      tone: 'warn',
      title: `Tool outputs use ${Math.round(toolShare * 100)}% of context`,
      detail: 'Large command logs or full-file reads dominate history; inspect heaviest calls below.',
    });
  }

  if (staticOverhead >= 25000) {
    tips.push({
      kind: 'static-overhead',
      tone: 'warn',
      title: `Always-on overhead: ${fmtTok(staticOverhead)} (${fmtPct(staticOverhead, limit)})`,
      detail: 'Disable unused MCP servers or move rare rules to on-demand triggers to reclaim quota.',
    });
  }

  if (tips.length === 0) {
    tips.push({
      kind: 'healthy',
      tone: 'good',
      title: turns <= 1
        ? `Fresh session · ${fmtTok(snap.freeTokens)} headroom`
        : `Efficient quota usage · ${effHit}% cache hit`,
      detail: cacheSavedUsd > 0.001
        ? `Caching saved ~${fmtUsd(cacheSavedUsd)} this session; keep working in this thread until ~70% full.`
        : 'Prefix cache is warm and context pressure is low; safe to continue in this thread.',
    });
  }

  return {
    lastHit,
    effHit,
    hasSessionCache,
    cacheSavedUsd,
    score,
    scoreTone,
    scoreLabel,
    tips: tips.slice(0, 2),
    staticOverhead,
  };
}

// ---------------------------------------------------------------------------
// Persistent Guidance History (per conversation, disk-backed)
// ---------------------------------------------------------------------------

function guidanceHistoryFile() {
  return join(getSidecarDataDir(), 'tui_guidance_history.json');
}

function readAllGuidanceHistory() {
  try {
    const p = guidanceHistoryFile();
    if (!existsSync(p)) return {};
    const parsed = JSON.parse(readFileSync(p, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAllGuidanceHistory(store) {
  try {
    const p = guidanceHistoryFile();
    mkdirSync(dirname(p), { recursive: true });
    // Keep at most 40 conversations in history store
    const keys = Object.keys(store);
    if (keys.length > 40) {
      for (const k of keys.slice(0, keys.length - 40)) delete store[k];
    }
    writeFileSync(p, JSON.stringify(store), 'utf-8');
  } catch {
    // ignore non-fatal persistence errors
  }
}

export function recordGuidanceHistory(snap, tips) {
  const convId = snap?.conversationId || '';
  if (!convId) return [];
  const all = readAllGuidanceHistory();
  let list = Array.isArray(all[convId]) ? all[convId] : [];
  let changed = false;

  if (list.length === 0) {
    for (const t of snap.details?.turnsHistory || []) {
      if (t.compacted) {
        list.push({
          kind: 'compaction',
          tone: 'good',
          title: `Compacted at step ${t.stepIndex}`,
          detail: `${fmtTok(t.promptTokens)} prompt after compaction`,
          step: t.stepIndex || 0,
          at: Date.now(),
        });
        changed = true;
      }
    }
  }

  const step = Number(snap.stepCount) || 0;
  for (const tip of tips || []) {
    const kind = tip.kind || tip.title;
    const prevSame = [...list].reverse().find((h) => h.kind === kind);
    if (!prevSame || prevSame.title !== tip.title) {
      list.push({
        kind,
        tone: tip.tone || 'good',
        title: tip.title,
        detail: tip.detail || '',
        step,
        at: Date.now(),
      });
      changed = true;
    }
  }

  if (list.length > 25) {
    list = list.slice(-25);
    changed = true;
  }

  if (changed) {
    all[convId] = list;
    writeAllGuidanceHistory(all);
  }
  return list;
}

// ---------------------------------------------------------------------------
// Conversation Listing & Snapshot Loader
// ---------------------------------------------------------------------------

export function listConversationsFiltered({ source = 'all', limit = 25 } = {}) {
  const all = listRecentConversations(200).map((c) => ({
    ...c,
    source: detectSourceFromAppData(c.appData),
  }));
  const filtered =
    source === 'cli' || source === 'app'
      ? all.filter((c) => c.source === source)
      : all;
  return filtered.slice(0, limit);
}

let sharedCostStore = null;
let lastHistorySyncAt = 0;
const HISTORY_SYNC_TTL_MS = 30_000;

export function getCostStore() {
  if (!sharedCostStore) sharedCostStore = new CostStore();
  return sharedCostStore;
}

export function closeCostStore() {
  if (sharedCostStore) {
    sharedCostStore.close();
    sharedCostStore = null;
  }
}

/**
 * Resolve target conversation and build full enriched snapshot matching GUI `/api/context`.
 */
export async function loadContextSnapshot({
  conversationId = '',
  source = 'auto',
  workspaceUris = [],
  includeLiveQuota = true,
  forceLiveQuota = false,
  syncHistory = true,
} = {}) {
  let conv = String(conversationId || '').trim();
  let appData = null;

  if (conv && ID_RE.test(conv)) {
    appData = resolveConversationAppData(conv);
  } else {
    const preferredSource = source === 'cli' || source === 'app' ? source : 'all';
    const recent = listConversationsFiltered({ source: preferredSource, limit: 1 });
    if (recent.length > 0) {
      conv = recent[0].id;
      appData = recent[0].appData;
    }
  }

  if (!conv || !appData) {
    return { conversationId: conv || null, found: false };
  }

  const snap = await analyzeConversation(appData, conv, { workspaceUris });
  if (!snap.found) {
    return { conversationId: conv, found: false };
  }

  const costStore = getCostStore();
  const activeAccount = await fetchActiveAccount(forceLiveQuota).catch(() => null);
  if (activeAccount?.id) {
    try {
      costStore.recordAccount(activeAccount.id, activeAccount.label);
    } catch {}
  }
  if (snap.transcriptStats?.activeSize >= 0) {
    try {
      costStore.upsertSessionUsage({
        conversationId: conv,
        accountId: activeAccount?.id || '',
        transcriptMtime: snap.transcriptStats.activeMtime,
        transcriptSize: snap.transcriptStats.activeSize,
        pricingVersion: snap.cost?.pricingVersion || '',
        ownModelUsage: snap.details.ownModelUsage || [],
        cavemanSavedTokens: snap.caveman?.grossSavedTokens || 0,
        cavemanSavedUsd: snap.caveman?.savedUsd || 0,
        lastStepAt: snap.lastStepAt,
      });
    } catch {}
  }

  if (syncHistory && Date.now() - lastHistorySyncAt >= HISTORY_SYNC_TTL_MS) {
    lastHistorySyncAt = Date.now();
    try {
      costStore.syncHistoricalSessions(findAppDataDirs(), summarizeConversationUsage, loadPricingConfig());
    } catch {}
  }

  const liveQuota = includeLiveQuota ? await fetchLiveQuota(forceLiveQuota) : liveQuotaCache.data;
  if (liveQuota) {
    try {
      costStore.recordLiveQuotaSnapshot(liveQuota, activeAccount?.id || '');
    } catch {}
  }
  const totalCost = costStore.getTotalUsageSummary(snap.cost?.currency || 'USD', 'all');
  const quotaHistory = costStore.getQuotaEfficiencyHistory(16, 'all');
  const accounts = costStore.listAccounts();
  const efficiency = computeEfficiencyAndGuidance(snap);
  const guidanceHistory = recordGuidanceHistory(snap, efficiency.tips);
  const sessionCostSummary = buildSessionCostSummary(snap, 'all');
  const sessionQuotaCostSummary = buildSessionCostSummary(snap, 'quota');
  const sessionPaygCostSummary = buildSessionCostSummary(snap, 'payg');
  const cavemanUsd = computeCavemanUsdSavings(snap);

  return {
    ...snap,
    source: detectSourceFromAppData(appData),
    activeAccount,
    accounts,
    totalCost,
    liveQuota,
    quotaHistory,
    efficiency,
    guidanceHistory,
    sessionCostSummary,
    sessionQuotaCostSummary,
    sessionPaygCostSummary,
    cavemanUsd,
  };
}
