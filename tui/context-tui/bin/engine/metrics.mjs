/**
 * Metrics, live quota, guidance history, and snapshot loader for AGY Context TUI.
 *
 * Parity layer with the GUI sidecar (`app.js` + `main.mjs`):
 * - Same 12 context categories and efficiency score formula
 * - Same 6 guidance rules + persistent per-conversation guidance history
 * - Same Caveman USD savings & session/30d/all-time SQLite cost summaries
 * - Same live `agy usage --json` quota fetcher with 60s TTL cache
 */

import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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

export function trPctAccSuffix(pct) {
  const n = Math.abs(Math.round(Number(pct) || 0));
  if (n === 0) return "'ını";
  if (n % 100 === 0) return "'ünü";
  const ones = n % 10;
  if (ones > 0) {
    if (ones === 2 || ones === 7) return "'sini";
    if (ones === 6) return "'sını";
    if (ones === 3 || ones === 4) return "'ünü";
    if (ones === 9) return "'unu";
    return "'ini";
  }
  const tens = n % 100;
  if (tens === 20 || tens === 50) return "'sini";
  if (tens === 10 || tens === 30) return "'unu";
  if (tens === 70 || tens === 80) return "'ini";
  return "'ını";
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

export const PLAN_PRESETS = {
  free: { label: 'Free', weeklyUsd: 15, fiveHourUsd: 3 },
  pro: { label: 'Pro', weeklyUsd: 100, fiveHourUsd: 20 },
  ultra: { label: 'Ultra', weeklyUsd: 500, fiveHourUsd: 100 },
};

export function fmtQuotaPct(usd, budget, suffix = '') {
  const val = Number(usd) || 0;
  const b = Math.max(0.01, Number(budget) || 1);
  const pct = (val / b) * 100;
  const str = pct < 0.1 && pct > 0 ? '<0.1%' : pct >= 100 ? `${pct.toFixed(0)}%` : `${pct.toFixed(1)}%`;
  return suffix ? `${str} ${suffix}` : str;
}

export function fmtResetCountdown(iso, lang = 'en') {
  if (!iso) return lang === 'tr' ? 'dolu' : 'full';
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return lang === 'tr' ? 'az kaldı' : 'soon';
  const totalMin = Math.round(ms / 60000);
  if (totalMin >= 1410) return `${Math.round(totalMin / 1440)}${lang === 'tr' ? 'g' : 'd'}`;
  if (totalMin >= 60) return `${Math.round(totalMin / 60)}${lang === 'tr' ? 's' : 'h'}`;
  return `${totalMin}${lang === 'tr' ? 'dk' : 'm'}`;
}

export function computeBurnEta(bucket, windowKind, lang = 'en') {
  if (!bucket || !bucket.resetTime) return null;
  const remPct = Number(bucket.remainingPct);
  if (!Number.isFinite(remPct) || remPct <= 0 || remPct >= 97) return null;
  const usedPct = 100 - remPct;
  const resetMs = Date.parse(bucket.resetTime);
  if (!Number.isFinite(resetMs)) return null;
  const windowMs = windowKind === 'weekly' ? 7 * 86400 * 1000 : 5 * 3600 * 1000;
  const remMs = resetMs - Date.now();
  if (remMs <= 0 || remMs >= windowMs) return null;
  const elapsedMs = windowMs - remMs;
  if (elapsedMs < 5 * 60 * 1000) return null;
  const etaMs = (remPct / usedPct) * elapsedMs;
  if (!Number.isFinite(etaMs) || etaMs <= 0) return null;
  const willDeplete = etaMs < remMs;
  const totalMin = Math.max(1, Math.round(etaMs / 60000));
  let label;
  if (totalMin < 60) label = `${totalMin}${lang === 'tr' ? 'dk' : 'm'}`;
  else if (totalMin < 24 * 60) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    label = m > 0 ? `${h}${lang === 'tr' ? 's' : 'h'}${m}` : `${h}${lang === 'tr' ? 's' : 'h'}`;
  } else {
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    label = h > 0 ? `${d}${lang === 'tr' ? 'g' : 'd'}${h}${lang === 'tr' ? 's' : 'h'}` : `${d}${lang === 'tr' ? 'g' : 'd'}`;
  }
  return { willDeplete, label, etaMs };
}

export function computeQuotaCalibration(costStore, liveQuota, accountId = 'all') {
  const defaultRes = {
    detectedPlan: 'Pro',
    weeklyBudgetUsd: 100,
    fiveHourBudgetUsd: 20,
    confidence: 'default',
    sampleNote: 'Default Pro estimate ($100/wk)',
  };
  const groups = Array.isArray(liveQuota?.groups) ? liveQuota.groups : [];
  if (groups.length === 0 || !costStore) return defaultRes;

  const weeklySamples = [];
  const fiveHourSamples = [];

  for (const g of groups) {
    const is3p = /claude|gpt|3p/i.test(g.name || '');
    const kind = is3p ? '3p' : 'gemini';
    for (const b of g.buckets || []) {
      const rem = Number(b.remainingFraction);
      if (!Number.isFinite(rem) || rem < 0 || rem >= 0.985 || !b.resetTime) continue;
      const usedFrac = 1 - rem;
      const resetMs = Date.parse(b.resetTime);
      if (!Number.isFinite(resetMs)) continue;

      if (b.window === 'weekly') {
        const startMs = resetMs - 7 * 86400 * 1000;
        const usd = costStore.getGroupCostSince(startMs, kind, accountId);
        if (usd >= 0.1) {
          const est100 = Math.min(2500, Math.max(10, usd / usedFrac));
          weeklySamples.push({
            est100,
            weight: usedFrac * (kind === 'gemini' ? 1.5 : 1),
            note: `${kind === 'gemini' ? 'Gemini' : 'Claude/GPT'} wk: $${usd.toFixed(2)} / ${(usedFrac * 100).toFixed(1)}%`,
          });
        }
      } else if (b.window === '5h') {
        const startMs = resetMs - 5 * 3600 * 1000;
        const usd = costStore.getGroupCostSince(startMs, kind, accountId);
        if (usd >= 0.05) {
          const est100 = Math.min(500, Math.max(2, usd / usedFrac));
          fiveHourSamples.push({
            est100,
            weight: usedFrac * (kind === 'gemini' ? 1.5 : 1),
            note: `${kind === 'gemini' ? 'Gemini' : 'Claude/GPT'} 5h: $${usd.toFixed(2)} / ${(usedFrac * 100).toFixed(1)}%`,
          });
        }
      }
    }
  }

  let weeklyUsd = null;
  let fiveHourUsd = null;
  let sampleNote = defaultRes.sampleNote;

  if (weeklySamples.length > 0) {
    const wSum = weeklySamples.reduce((a, s) => a + s.weight, 0);
    weeklyUsd = weeklySamples.reduce((a, s) => a + s.est100 * s.weight, 0) / wSum;
    sampleNote = weeklySamples.map((s) => s.note).join(' · ');
  }
  if (fiveHourSamples.length > 0) {
    const wSum = fiveHourSamples.reduce((a, s) => a + s.weight, 0);
    fiveHourUsd = fiveHourSamples.reduce((a, s) => a + s.est100 * s.weight, 0) / wSum;
    if (!weeklyUsd) {
      weeklyUsd = fiveHourUsd * 5;
      sampleNote = fiveHourSamples.map((s) => s.note).join(' · ');
    }
  }
  if (!weeklyUsd) return defaultRes;
  if (!fiveHourUsd) fiveHourUsd = weeklyUsd / 5;

  const detectedPlan = weeklyUsd < 40 ? 'Free' : weeklyUsd <= 220 ? 'Pro' : 'Ultra';
  return {
    detectedPlan,
    weeklyBudgetUsd: Number(weeklyUsd.toFixed(1)),
    fiveHourBudgetUsd: Number(fiveHourUsd.toFixed(1)),
    confidence: 'calibrated',
    sampleNote,
  };
}

export function getActivePlan(snap, planMode = 'auto', customWeeklyUsd = 100) {
  const cal = snap?.quotaCalibration || {
    detectedPlan: 'Pro',
    weeklyBudgetUsd: 100,
    fiveHourBudgetUsd: 20,
    confidence: 'default',
    sampleNote: 'Default Pro estimate ($100/wk)',
  };
  if (planMode === 'auto') {
    return {
      mode: 'auto',
      label: cal.detectedPlan || 'Pro',
      tag: cal.confidence === 'calibrated' ? 'auto' : 'est.',
      weeklyUsd: Math.max(5, Number(cal.weeklyBudgetUsd) || 100),
      fiveHourUsd: Math.max(1, Number(cal.fiveHourBudgetUsd) || 20),
      note: cal.sampleNote || '',
    };
  }
  if (planMode === 'custom') {
    const w = Math.max(5, Number(customWeeklyUsd) || 100);
    return {
      mode: 'custom',
      label: `Custom $${Math.round(w)}/wk`,
      tag: 'manual',
      weeklyUsd: w,
      fiveHourUsd: w / 5,
      note: `Manual weekly budget: $${w.toFixed(0)}/wk · $${(w / 5).toFixed(0)}/5h`,
    };
  }
  const preset = PLAN_PRESETS[planMode] || PLAN_PRESETS.pro;
  return {
    mode: planMode,
    label: preset.label,
    tag: 'manual',
    weeklyUsd: preset.weeklyUsd,
    fiveHourUsd: preset.fiveHourUsd,
    note: `${preset.label} preset: $${preset.weeklyUsd}/wk · $${preset.fiveHourUsd}/5h`,
  };
}

export function fmtCycleDate(startMs, endMs, windowKind) {
  try {
    const s = new Date(startMs);
    const e = new Date(endMs);
    if (windowKind === '5h') {
      const day = e.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      const hm = e.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
      return `${day} ${hm}`;
    }
    const sDay = s.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    const eDay = e.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return `${sDay}–${eDay}`;
  } catch {
    return '—';
  }
}

export function fmtSignedPct(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : '';
  return `${sign}${v.toFixed(1)}%`;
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
const ACTIVE_ACCOUNT_TTL_MS = 5 * 60_000;
const BG_REFRESH_LOCK_TTL_MS = 20_000;
let liveQuotaCache = { data: null, fetchedAtMs: 0, error: null };
let liveQuotaInFlight = null;
let activeAccountCache = { data: null, fetchedAtMs: 0 };
let activeAccountInFlight = null;

function liveQuotaCacheFile() {
  return join(getSidecarDataDir(), 'live_quota_cache.json');
}

function activeAccountCacheFile() {
  return join(getSidecarDataDir(), 'active_account_cache.json');
}

function bgRefreshLockFile() {
  return join(getSidecarDataDir(), 'cache_refresh.lock');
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

function readDiskActiveAccountCache() {
  try {
    const p = activeAccountCacheFile();
    if (!existsSync(p)) return null;
    const parsed = JSON.parse(readFileSync(p, 'utf-8'));
    if (parsed && parsed.data && Number.isFinite(parsed.fetchedAtMs)) {
      return parsed;
    }
  } catch {}
  return null;
}

function writeDiskActiveAccountCache(entry) {
  try {
    const p = activeAccountCacheFile();
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify({ data: entry.data, fetchedAtMs: entry.fetchedAtMs }), 'utf-8');
  } catch {}
}

function triggerBackgroundCacheRefresh(scriptPath, { includeQuota = true } = {}) {
  if (!scriptPath) return false;
  try {
    const lockPath = bgRefreshLockFile();
    if (existsSync(lockPath)) {
      const ageMs = Date.now() - statSync(lockPath).mtimeMs;
      if (ageMs >= 0 && ageMs < BG_REFRESH_LOCK_TTL_MS) return false;
    }
    mkdirSync(dirname(lockPath), { recursive: true });
    writeFileSync(lockPath, String(Date.now()), 'utf-8');
    const args = [scriptPath, '--refresh-cache', '--no-auto-update'];
    if (!includeQuota) args.push('--no-quota');
    const child = spawn(process.execPath, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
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

export function fetchActiveAccount(
  force = false,
  timeoutMs = 5000,
  { staleWhileRevalidate = false, refreshScriptPath = '' } = {}
) {
  const now = Date.now();
  if (!force && activeAccountCache.fetchedAtMs > 0 && now - activeAccountCache.fetchedAtMs < ACTIVE_ACCOUNT_TTL_MS) {
    return Promise.resolve(activeAccountCache.data);
  }
  if (!force) {
    const disk = readDiskActiveAccountCache();
    if (disk) {
      if (now - disk.fetchedAtMs < ACTIVE_ACCOUNT_TTL_MS) {
        activeAccountCache = { data: disk.data, fetchedAtMs: disk.fetchedAtMs };
        return Promise.resolve(disk.data);
      }
      if (staleWhileRevalidate && disk.data) {
        activeAccountCache = { data: disk.data, fetchedAtMs: disk.fetchedAtMs };
        triggerBackgroundCacheRefresh(refreshScriptPath, { includeQuota: false });
        return Promise.resolve(disk.data);
      }
    }
  }
  if (activeAccountInFlight) return activeAccountInFlight;

  const bin = resolveAgyBin();
  activeAccountInFlight = new Promise((resolve) => {
    execFile(bin, ['login', '--status'], { timeout: timeoutMs, maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
      activeAccountInFlight = null;
      const parsed = parseAgyLoginStatus(`${stdout || ''}\n${stderr || ''}`);
      if (parsed) {
        activeAccountCache = { data: parsed, fetchedAtMs: Date.now() };
        writeDiskActiveAccountCache(activeAccountCache);
        resolve(parsed);
        return;
      }
      if (!err) activeAccountCache = { data: activeAccountCache.data, fetchedAtMs: Date.now() };
      resolve(activeAccountCache.data);
    });
  });
  return activeAccountInFlight;
}

export function fetchLiveQuota(
  force = false,
  timeoutMs = 8000,
  { staleWhileRevalidate = false, refreshScriptPath = '' } = {}
) {
  const now = Date.now();
  if (!force && liveQuotaCache.data && now - liveQuotaCache.fetchedAtMs < LIVE_QUOTA_TTL_MS) {
    return Promise.resolve(liveQuotaCache.data);
  }
  if (!force) {
    const disk = readDiskLiveQuotaCache();
    if (disk) {
      if (now - disk.fetchedAtMs < LIVE_QUOTA_TTL_MS) {
        liveQuotaCache = { data: disk.data, fetchedAtMs: disk.fetchedAtMs, error: null };
        return Promise.resolve(disk.data);
      }
      if (staleWhileRevalidate && disk.data) {
        liveQuotaCache = { data: disk.data, fetchedAtMs: disk.fetchedAtMs, error: null };
        triggerBackgroundCacheRefresh(refreshScriptPath, { includeQuota: true });
        return Promise.resolve(disk.data);
      }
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

export async function refreshDiskCaches({ includeQuota = true } = {}) {
  const tasks = [fetchActiveAccount(true).catch(() => null)];
  if (includeQuota) tasks.push(fetchLiveQuota(true).catch(() => null));
  await Promise.allSettled(tasks);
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

export function computeHandoffUsdSavings(snap) {
  const ho = snap?.handoff;
  const models = snap?.details?.modelUsage || [];
  let inRate = 0;
  let cachedRate = 0;

  for (const m of models) {
    const r = m.rates || {};
    if (!inRate && typeof r.input === 'number') inRate = r.input;
    if (!cachedRate && typeof r.cachedInput === 'number') cachedRate = r.cachedInput;
  }
  if (!cachedRate && inRate > 0) cachedRate = inRate * 0.25;

  const grossSavedUsd = ho?.active
    ? typeof ho.savedUsd === 'number' && ho.savedUsd > 0
      ? ho.savedUsd
      : ((Number(ho.avoidedCarryPerTurn) || 0) / 1_000_000) *
        ((Number(ho.coldSavedTurns) || 0) * inRate + (Number(ho.warmSavedTurns) || 0) * cachedRate)
    : 0;
  const turns = Math.max(1, Number(snap?.plannerTurnCount) || 1);
  const resTurns = Math.max(1, Number(ho?.resumedTurns) || 1);
  const skillIdxUsd =
    ((Number(ho?.skillIndexTokens) || 0) / 1_000_000) * (inRate + cachedRate * Math.max(0, turns - 1));
  const skillBodyUsd = ((Number(ho?.skillBodyTokens) || 0) / 1_000_000) * inRate;
  const docUsd = ho?.resumed
    ? ((Number(ho?.handoffDocTokens) || 0) / 1_000_000) * (inRate + cachedRate * Math.max(0, resTurns - 1))
    : 0;
  const overheadUsd = skillIdxUsd + skillBodyUsd + docUsd;
  const netSavedUsd = grossSavedUsd - overheadUsd;

  return { grossSavedUsd, overheadUsd, netSavedUsd, inRatePer1M: inRate, cachedRatePer1M: cachedRate };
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
  const ho = snap?.handoff;
  const hoUsd = computeHandoffUsdSavings(snap);
  const totalAllOut = allModels.reduce((acc, m) => acc + (Number(m.outputTokens) || 0), 0);
  const totalAllPrompt = allModels.reduce(
    (acc, m) => acc + (Number(m.inputTokens) || 0) + (Number(m.cachedTokens) || 0),
    0
  );
  const totalAllTurns = allModels.reduce((acc, m) => acc + (Number(m.turns) || 0), 0);
  const cmShare = billingFilter === 'all'
    ? 1
    : totalAllOut > 0
      ? outputTokens / totalAllOut
      : totalAllTurns > 0
        ? turns / totalAllTurns
        : 0;
  const hoShare = billingFilter === 'all'
    ? 1
    : totalAllPrompt > 0
      ? (inputTokens + cachedTokens) / totalAllPrompt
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
    handoffSavedTokens: ho?.active ? Math.round((ho.grossSavedTokens || 0) * hoShare) : 0,
    handoffSavedUsd: ho?.active ? (hoUsd.grossSavedUsd || 0) * hoShare : 0,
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
  const toolOutTokens =
    typeof cats.toolCallOutputs === 'number'
      ? cats.toolCallOutputs
      : Number(cats.toolCalls) || 0;
  const toolOutShare = used > 0 ? toolOutTokens / used : 0;
  const heavyCalls = Array.isArray(details.heavyToolCalls) ? details.heavyToolCalls : [];
  const totalToolCalls = Number(details.totalToolCalls) || heavyCalls.length || 0;
  const avgToolOut = totalToolCalls > 0 ? toolOutTokens / totalToolCalls : 0;
  const topToolTokens = Number(heavyCalls[0]?.tokens) || 0;
  const bulkyToolTokens = heavyCalls.reduce((sum, c) => {
    const t = Number(c?.tokens) || 0;
    return t >= 10000 ? sum + t : sum;
  }, 0);
  const hasBulkyToolDumps =
    toolOutTokens >= 40000 &&
    toolOutShare >= 0.45 &&
    (topToolTokens >= 15000 || bulkyToolTokens >= 25000);
  const hasHeavyToolChurn =
    used >= 50000 &&
    (toolOutTokens >= 80000 || (limit > 0 && toolOutTokens / limit >= 0.25)) &&
    toolOutShare >= 0.65 &&
    (avgToolOut >= 2000 || topToolTokens >= 10000 || totalToolCalls === 0);
  const isToolHeavy = hasBulkyToolDumps || hasHeavyToolChurn;
  const sinceLastCache = cats.sinceLastCache || 0;
  const agentRepliesTok = Number(cats.agentResponses) || 0;
  const skillsArr = Array.isArray(details.skills) ? details.skills : [];
  const hasHandoffSkill = skillsArr.some((s) => s.name === 'handoff');
  const hasCavemanSkill =
    Boolean(snap.caveman?.installed) ||
    skillsArr.some((s) => s.name === 'caveman' || s.scope === 'Plugin:caveman');
  const cavemanActive = Boolean(snap.caveman?.active);
  const hasGrillMeSkill = skillsArr.some((s) => s.name === 'grill-me' || s.name === 'grilling');
  const grillMeUsed = skillsArr.some((s) => (s.name === 'grill-me' || s.name === 'grilling') && s.loaded);

  let score = 100;
  if (turns >= 2) score -= Math.max(0, 90 - effHit) * 0.45;
  const pctPenalty = usedPct > 60 ? (usedPct - 60) * 1.0 : 0;
  const tokPenalty = used > 80000 ? Math.min(38, ((used - 80000) / 10000) * 2.2) : 0;
  score -= Math.max(pctPenalty, tokPenalty);
  if (toolOutTokens >= 30000 && bulkyToolTokens > 0) score -= Math.min(12, (bulkyToolTokens / 10000) * 2.5);
  if (toolOutTokens > 60000 && toolOutShare > 0.60 && (avgToolOut >= 1800 || totalToolCalls === 0)) {
    score -= Math.min(10, (toolOutShare - 0.60) * 30);
  }
  if (staticOverhead > 20000) score -= Math.min(18, ((staticOverhead - 20000) / 10000) * 4);
  score = Math.max(5, Math.min(100, Math.round(score)));

  const scoreTone = score >= 60 ? 'good' : score >= 40 ? 'warn' : 'bad';
  const scoreLabel =
    score >= 80 ? 'Optimal' : score >= 60 ? 'Good' : score >= 40 ? 'Watch' : 'High burn';
  const scoreLabelTr =
    score >= 80 ? 'Optimal' : score >= 60 ? 'İyi' : score >= 40 ? 'Dikkat' : 'Yüksek yakım';

  const tips = [];
  let suggestedSkillInstall = false;
  let suggestedCaveman = false;

  if (used >= 200000 || usedPct >= 80) {
    const capTag = used >= 200000 ? '200K+' : `${usedPct}%`;
    if (!hasHandoffSkill) suggestedSkillInstall = true;
    tips.push({
      kind: 'context-bad',
      tone: 'bad',
      title: `High quota burn & context rot (${capTag})`,
      titleTr: `Yüksek kota yakımı ve bağlam çürümesi (${capTag})`,
      detail: hasHandoffSkill
        ? `Context is ${fmtTok(used)} (${usedPct}%); multi-step turns burn 4–5× quota (don't wait for 70%). Run /handoff now${!cavemanActive ? ', enable /caveman (~65% leaner replies),' : ''} and start ambiguous next phases with /grill-me.`
        : `Context is ${fmtTok(used)} (${usedPct}%); turns burn 4–5× quota (don't wait for 70%). Install /handoff (blx10/agy-handoff) for 1-turn resume, and pair new sessions with /grill-me + /caveman.`,
      detailTr: hasHandoffSkill
        ? `Bağlam ${fmtTok(used)} (%${usedPct}) oldu; her çok adımlı tur 4–5× kota yakar (%70'i beklemeyin). Hemen /handoff ile taze oturuma geçin${!cavemanActive ? ', çıktıyı ~%65 kısmak için /caveman açın' : ''} ve yeni fazda belirsizlik varsa /grill-me ile başlayın.`
        : `Bağlam ${fmtTok(used)} (%${usedPct}) oldu; her tur 4–5× kota yakar (%70'i beklemeyin). Kayıpsız devir için /handoff (blx10/agy-handoff) kurun, yeni oturumda /grill-me ve /caveman kullanın.`,
    });
  } else if (used >= 120000 || usedPct >= 60) {
    const bandTag = used >= 120000 ? '120K–200K' : `${usedPct}%`;
    if (!hasHandoffSkill) suggestedSkillInstall = true;
    tips.push({
      kind: 'handoff-heavy',
      tone: 'warn',
      title: `Context ${bandTag} · Finish active step, then /handoff`,
      titleTr: `Bağlam ${bandTag} · Aktif adımı bitirip /handoff yapın`,
      detail: hasHandoffSkill
        ? `Context at ${fmtTok(used)} (${usedPct}%). Don't split mid-debug—finish before 200K, then run /handoff.${!cavemanActive ? ' Turn on /caveman now to slow growth before 200K.' : ' Open new design phases with /grill-me.'}`
        : `Context at ${fmtTok(used)} (${usedPct}%). Finish before 200K and switch sessions; install /handoff (blx10/agy-handoff)${!hasCavemanSkill ? ' and Caveman' : ''} to save quota.`,
      detailTr: hasHandoffSkill
        ? `Bağlam ${fmtTok(used)} (%${usedPct}). Hata ayıklamanın ortasındaysanız bölmeyin; adımı 200K öncesi bitirip /handoff yapın.${!cavemanActive ? ' 200K öncesi şişmeyi yavaşlatmak için /caveman açın.' : ' Yeni faz tasarımına /grill-me ile başlayın.'}`
        : `Bağlam ${fmtTok(used)} (%${usedPct}). Aktif adımı 200K öncesi bitirip yeni oturuma geçin; /handoff (blx10/agy-handoff)${!hasCavemanSkill ? ' ve Caveman' : ''} kurmanız önerilir.`,
    });
  } else if (used >= 80000) {
    if (!hasHandoffSkill) suggestedSkillInstall = true;
    tips.push({
      kind: 'handoff-sweet',
      tone: 'warn',
      title: 'Context 80K–120K (sweet spot) · Phase-end /handoff',
      titleTr: 'Bağlam 80K–120K (tatlı nokta) · Faz sonu /handoff',
      detail: hasHandoffSkill
        ? `Context at ${fmtTok(used)} (${usedPct}%). Waiting for 70% (~358K on 512K) multiplies quota burn. Run /handoff if a slice is done (kick off ambiguous next phases with /grill-me${!cavemanActive ? ' and /caveman' : ''}), or finish up to 150K–200K.`
        : `Context at ${fmtTok(used)} (${usedPct}%). Waiting for 70% multiplies quota burn; install /handoff (blx10/agy-handoff) for phase handoffs and pair new phases with /grill-me.`,
      detailTr: hasHandoffSkill
        ? `Bağlam ${fmtTok(used)} (%${usedPct}). 512K+ modellerde %70'i (~358K) beklemek kotayı katlar. Adım bittiyse /handoff yapın (yeni fazda belirsiz kararları /grill-me ile netleştirin${!cavemanActive ? ', /caveman açın' : ''}); iş sürüyorsa 150K–200K'ya dek tamamlayın.`
        : `Bağlam ${fmtTok(used)} (%${usedPct}). %70'i beklemek kotayı katlar; faz sonunda tek turda devir için /handoff kurun (blx10/agy-handoff) ve yeni fazlara /grill-me ile başlayın.`,
    });
  }

  if (!cavemanActive && (agentRepliesTok >= 12000 || (turns >= 2 && used >= 35000))) {
    suggestedCaveman = true;
    if (!hasCavemanSkill) suggestedSkillInstall = true;
    tips.push({
      kind: hasCavemanSkill ? 'caveman-off' : 'caveman-install',
      tone: 'warn',
      title: hasCavemanSkill
        ? 'Caveman inactive · Cut reply tokens ~65%'
        : 'Recommended plugin · Cut reply tokens ~65% with Caveman',
      titleTr: hasCavemanSkill
        ? 'Caveman kapalı · Yanıt kotasını ~%65 koruyun'
        : 'Önerilen eklenti · Caveman ile çıktıyı ~%65 kısın',
      detail: hasCavemanSkill
        ? `Agent responses use ${fmtTok(agentRepliesTok)}. Run /caveman to strip prose fluff while keeping all technical substance.`
        : `Agent responses use ${fmtTok(agentRepliesTok)}. Install JuliusBrussee/caveman to cut output tokens and slow context growth ~65%.`,
      detailTr: hasCavemanSkill
        ? `Ajan yanıtları ${fmtTok(agentRepliesTok)} token tutuyor. Teknik detayı koruyup dolgu cümlelerini kesmek ve bağlam şişmesini yavaşlatmak için /caveman açın.`
        : `Ajan yanıtları ${fmtTok(agentRepliesTok)} token tutuyor. Yanıt maliyetini ve geçmiş şişmesini ~%65 düşürmek için kurun: github.com/JuliusBrussee/caveman`,
    });
  }

  if (turns >= 3 && effHit < 60) {
    tips.push({
      kind: 'low-cache',
      tone: 'warn',
      title: `Low session cache hit (${effHit}%)`,
      titleTr: `Düşük önbellek isabeti (%${effHit})`,
      detail: 'Avoid switching models or editing always-on rules/MCP servers mid-thread so prefixes stay cached.',
      detailTr: 'Önek önbelleğini korumak için sohbet ortasında model değiştirmekten veya her zaman açık kural/MCP düzenlemekten kaçının.',
    });
  }

  if (sinceLastCache >= 15000) {
    tips.push({
      kind: 'uncached-spike',
      tone: 'warn',
      title: `Heavy uncached spike (+${fmtTok(sinceLastCache)} last turn)`,
      titleTr: `Yüksek önbelleksiz sıçrama (son tur +${fmtTok(sinceLastCache)})`,
      detail: 'Keep reads and command outputs targeted; clarify ambiguous specs upfront with /grill-me to avoid exploratory churn.',
      detailTr: 'Dosya okumalarını ve çıktıları hedefli tutun; belirsiz işlerde boşa keşfi önlemek için başta /grill-me kullanın.',
    });
  }

  if (isToolHeavy) {
    const usedSharePct = Math.round(toolOutShare * 100);
    const topNoteEn = topToolTokens >= 10000 ? `, heaviest ${fmtTok(topToolTokens)}` : '';
    const topNoteTr = topToolTokens >= 10000 ? `, en ağır ${fmtTok(topToolTokens)}` : '';
    tips.push({
      kind: 'tool-heavy',
      tone: 'warn',
      title: `Heavy tool outputs: ${fmtTok(toolOutTokens)} (${fmtPct(toolOutTokens, limit)})`,
      titleTr: `Yoğun araç çıktısı: ${fmtTok(toolOutTokens)} (${fmtPct(toolOutTokens, limit)})`,
      detail: `Tool outputs make up ${usedSharePct}% of active history${topNoteEn}; trim logs/reads, lock down scope with /grill-me, and delegate broad scans.`,
      detailTr: `Araç çıktıları aktif geçmişin %${usedSharePct}${trPctAccSuffix(usedSharePct)} kaplıyor${topNoteTr}; log/okumaları kırpın, kapsamı /grill-me ile netleştirip geniş taramaları alt ajanlara devredin.`,
    });
  }

  if (staticOverhead >= 25000) {
    tips.push({
      kind: 'static-overhead',
      tone: 'warn',
      title: `Always-on overhead: ${fmtTok(staticOverhead)} (${fmtPct(staticOverhead, limit)})`,
      titleTr: `Sabit başlangıç yükü: ${fmtTok(staticOverhead)} (${fmtPct(staticOverhead, limit)})`,
      detail: 'Disable unused MCP servers or move rare rules to on-demand triggers to reclaim quota.',
      detailTr: 'Kotayı geri kazanmak için kullanılmayan MCP sunucularını kapatın veya nadir kuralları isteğe bağlı becerilere taşıyın.',
    });
  }

  const missingNames = [];
  if (!hasHandoffSkill) missingNames.push('/handoff');
  if (!hasCavemanSkill) missingNames.push('/caveman');
  if (!hasGrillMeSkill) missingNames.push('/grill-me');

  if (missingNames.length > 0 && !suggestedSkillInstall && tips.length < 2) {
    const namesStr = missingNames.join(', ');
    tips.push({
      kind: 'skills-recommend',
      tone: used >= 50000 ? 'warn' : 'good',
      title: `Recommended quota skills missing: ${namesStr}`,
      titleTr: `Önerilen kota becerileri eksik: ${namesStr}`,
      detail: 'Install /grill-me (mattpocock/skills), /caveman (JuliusBrussee/caveman), and /handoff (blx10/agy-handoff) to protect weekly quota.',
      detailTr: 'Planı başta netleştirmek için /grill-me (mattpocock/skills), çıktıyı ~%65 kısmak için /caveman (JuliusBrussee/caveman) ve 80K–120K faz devri için /handoff (blx10/agy-handoff) kurun.',
    });
  } else if (!cavemanActive && hasCavemanSkill && !suggestedCaveman && tips.length < 2) {
    tips.push({
      kind: 'caveman-tip',
      tone: 'good',
      title: 'Quota-saver trio · /grill-me + /caveman + /handoff',
      titleTr: 'Kota koruma üçlüsü · /grill-me + /caveman + /handoff',
      detail: 'Start complex tasks with /grill-me to prevent rework, turn on /caveman (~65% leaner replies), and run /handoff around ~80K–120K.',
      detailTr: 'Karmaşık işlere yanlış varsayımla kota yakmamak için /grill-me ile başlayın, yanıtları ~%65 kısmak için /caveman açın ve ~80K–120K faz sonunda /handoff yapın.',
    });
  }

  if (tips.length === 0) {
    const freshSession = turns <= 2 && !grillMeUsed;
    const cmSavedTok = Number(snap.caveman?.grossSavedTokens) || 0;
    const hoSavedTok = snap.handoff?.active ? Number(snap.handoff?.grossSavedTokens) || 0 : 0;
    const hoSuffixTr = hoSavedTok > 0 ? ` · Handoff (~${fmtTok(hoSavedTok)} tasarruf)` : '';
    const hoSuffixEn = hoSavedTok > 0 ? ` · Handoff (~${fmtTok(hoSavedTok)} saved)` : '';
    const cmNoteTr = (cavemanActive
      ? (cmSavedTok > 0 ? `Caveman aktif (~${fmtTok(cmSavedTok)} tasarruf)` : 'Caveman aktif')
      : 'Caveman hazır') + hoSuffixTr;
    const cmNoteEn = (cavemanActive
      ? (cmSavedTok > 0 ? `Caveman active (~${fmtTok(cmSavedTok)} saved)` : 'Caveman active')
      : 'Caveman ready') + hoSuffixEn;
    tips.push({
      kind: 'healthy',
      tone: 'good',
      title: turns <= 1
        ? `Fresh session · ${fmtTok(snap.freeTokens)} headroom`
        : `Efficient quota usage · ${effHit}% cache hit`,
      titleTr: turns <= 1
        ? `Taze oturum · ${fmtTok(snap.freeTokens)} boş alan`
        : `Verimli kota kullanımı · %${effHit} önbellek`,
      detail: freshSession
        ? `${cmNoteEn}. Start complex tasks with /grill-me to lock down design decisions upfront, and run /handoff around ~80K–120K instead of waiting for 70%.`
        : cacheSavedUsd > 0.001
          ? `Cache saved ~${fmtUsd(cacheSavedUsd)} · ${cmNoteEn}. Use /grill-me for new design branches and run /handoff around ~80K–120K instead of waiting for 70%.`
          : `${cmNoteEn} and context pressure is low; use /grill-me for new decisions and run /handoff at a ~80K–120K phase boundary.`,
      detailTr: freshSession
        ? `${cmNoteTr}. Karmaşık görevlerde boşa kod/kota yakmamak için önce /grill-me ile tasarımı netleştirin; ~80K–120K faz sonunda /handoff ile devredin.`
        : cacheSavedUsd > 0.001
          ? `Önbellek ~${fmtUsd(cacheSavedUsd)} korudu · ${cmNoteTr}. Yeni mimari kararlarda /grill-me kullanın; %70'i beklemek yerine ~80K–120K faz sonunda /handoff yapın.`
          : `${cmNoteTr} ve bağlam baskısı düşük; yeni kararlarda /grill-me kullanın, ~80K–120K faz sonuna kadar güvenle devam edip /handoff yapın.`,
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
    scoreLabelTr,
    tips: tips.slice(0, 2),
    staticOverhead,
    hasHandoffSkill,
    hasCavemanSkill,
    hasGrillMeSkill,
  };
}

// ---------------------------------------------------------------------------
// Persistent Guidance History (per conversation, disk-backed)
// ---------------------------------------------------------------------------

function tuiSettingsFile() {
  return join(getSidecarDataDir(), 'tui_settings.json');
}

export function loadTuiSettings() {
  try {
    const p = tuiSettingsFile();
    if (!existsSync(p)) return {};
    const parsed = JSON.parse(readFileSync(p, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveTuiSettings(patch) {
  try {
    const p = tuiSettingsFile();
    mkdirSync(dirname(p), { recursive: true });
    const cur = loadTuiSettings();
    const next = { ...cur, ...patch };
    writeFileSync(p, JSON.stringify(next, null, 2), 'utf-8');
    return next;
  } catch {
    return patch;
  }
}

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

  const hasActiveToolHeavy = Array.isArray(tips) && tips.some((t) => t.kind === 'tool-heavy');
  if (!hasActiveToolHeavy && list.length > 0) {
    const filtered = list.filter(
      (h) =>
        !(
          h?.kind === 'tool-heavy' &&
          /^(Tool outputs use |Araç çıktıları bağlamın %)/.test(String(h.titleTr || h.title || ''))
        )
    );
    if (filtered.length !== list.length) {
      list = filtered;
      changed = true;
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
        titleTr: tip.titleTr || tip.title,
        detail: tip.detail || '',
        detailTr: tip.detailTr || tip.detail || '',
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
  account = 'all',
  workspaceUris = [],
  includeLiveQuota = true,
  forceLiveQuota = false,
  syncHistory = true,
  staleWhileRevalidate = false,
  refreshScriptPath = '',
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

  const cacheOpts = { staleWhileRevalidate, refreshScriptPath };
  const [snap, activeAccount, liveQuota] = await Promise.all([
    analyzeConversation(appData, conv, { workspaceUris }),
    fetchActiveAccount(forceLiveQuota, 5000, cacheOpts).catch(() => null),
    includeLiveQuota
      ? fetchLiveQuota(forceLiveQuota, 8000, cacheOpts).catch(() => liveQuotaCache.data)
      : Promise.resolve(liveQuotaCache.data),
  ]);
  if (!snap.found) {
    return { conversationId: conv, found: false };
  }

  const costStore = getCostStore();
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
        handoffSavedTokens: snap.handoff?.grossSavedTokens || 0,
        handoffSavedUsd: snap.handoff?.savedUsd || 0,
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

  if (liveQuota) {
    try {
      costStore.recordLiveQuotaSnapshot(liveQuota, activeAccount?.id || '');
    } catch {}
  }
  const requestedAccount = typeof account === 'string' ? account.trim().toLowerCase() : 'all';
  const selectedAccount = requestedAccount && requestedAccount !== 'all' ? requestedAccount : 'all';
  const calAccount = selectedAccount === 'all' ? (activeAccount?.id || 'all') : selectedAccount;
  const quotaCalibration = computeQuotaCalibration(costStore, liveQuota, calAccount);
  const totalCost = costStore.getTotalUsageSummary(snap.cost?.currency || 'USD', selectedAccount);
  const quotaHistory = costStore.getQuotaEfficiencyHistory(16, selectedAccount);
  const efficiencyCompare = {
    quota: costStore.getEfficiencyComparison(selectedAccount, 'quota'),
    payg: costStore.getEfficiencyComparison(selectedAccount, 'payg'),
  };
  const accounts = costStore.listAccounts();
  const efficiency = computeEfficiencyAndGuidance(snap);
  const guidanceHistory = recordGuidanceHistory(snap, efficiency.tips);
  const sessionCostSummary = buildSessionCostSummary(snap, 'all');
  const sessionQuotaCostSummary = buildSessionCostSummary(snap, 'quota');
  const sessionPaygCostSummary = buildSessionCostSummary(snap, 'payg');
  const cavemanUsd = computeCavemanUsdSavings(snap);
  const handoffUsd = computeHandoffUsdSavings(snap);

  return {
    ...snap,
    source: detectSourceFromAppData(appData),
    activeAccount,
    selectedAccount,
    accounts,
    totalCost,
    liveQuota,
    quotaCalibration,
    quotaHistory,
    efficiencyCompare,
    efficiency,
    guidanceHistory,
    sessionCostSummary,
    sessionQuotaCostSummary,
    sessionPaygCostSummary,
    cavemanUsd,
    handoffUsd,
  };
}
