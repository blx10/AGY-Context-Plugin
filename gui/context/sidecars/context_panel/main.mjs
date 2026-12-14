/**
 * Context Panel sidecar backend.
 *
 * Read-only HTTP server using Antigravity's SidecarApp SDK.
 * Exposes `GET /api/context` powered by on-disk transcript token accounting
 * and customization discovery at zero token / zero request cost.
 */

import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  ID_RE,
  analyzeConversation,
  findAppDataDirs,
  listRecentConversations,
  resolveConversationAppData,
  summarizeConversationUsage,
} from './analyzer.mjs';
import { CostStore } from './cost_store.mjs';
import { loadPricingConfig } from './pricing.mjs';
import { createUpdater } from './updater.mjs';

const { SidecarApp, Response } = await import('sidecar_sdk').catch(() =>
  import(
    pathToFileURL(
      join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'index.mjs')
    ).href
  )
);

const __dirname = dirname(fileURLToPath(import.meta.url));
const STATIC = {
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
};
const NO_STORE = { 'Cache-Control': 'no-store' };

function parseWorkspaceUris(raw) {
  if (!raw || typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      return Array.isArray(arr) ? arr.filter((u) => typeof u === 'string' && u) : [];
    } catch {
      return [];
    }
  }
  return trimmed
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// HTTP Server
// ---------------------------------------------------------------------------

const app = new SidecarApp();
const costStore = new CostStore();
const PLUGIN_ROOT = resolve(__dirname, '..', '..');
const AUTO_UPDATE_ENV_DISABLED = process.env.AGY_CONTEXT_NO_AUTO_UPDATE === '1';
const updater = createUpdater({
  pluginRoot: PLUGIN_ROOT,
  subpath: 'gui/context',
});
const SYNC_INTERVAL_MS = 30_000;
const LIVE_QUOTA_TTL_MS = 60_000;
const ACTIVE_ACCOUNT_TTL_MS = 60_000;
let lastHistorySyncAt = 0;
let historySyncInFlight = false;
let liveQuotaCache = { data: null, fetchedAtMs: 0, error: null };
let liveQuotaInFlight = null;
let activeAccountCache = { data: null, fetchedAtMs: 0 };
let activeAccountInFlight = null;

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

function parseAgyUsageJson(stdout) {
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

function parseAgyLoginStatus(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) return null;
  const emailMatch = raw.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/);
  if (emailMatch) {
    const email = emailMatch[1];
    return {
      id: email.toLowerCase(),
      label: email,
      shortLabel: email.split('@')[0],
    };
  }
  const signedMatch = raw.match(/signed in as\s+([^\n(]+)/i);
  if (signedMatch) {
    const label = signedMatch[1].trim();
    if (label) {
      return {
        id: label.toLowerCase(),
        label,
        shortLabel: label.includes('@') ? label.split('@')[0] : label,
      };
    }
  }
  return null;
}

function fetchActiveAccount(force = false) {
  const now = Date.now();
  if (!force && activeAccountCache.fetchedAtMs > 0 && now - activeAccountCache.fetchedAtMs < ACTIVE_ACCOUNT_TTL_MS) {
    return Promise.resolve(activeAccountCache.data);
  }
  if (activeAccountInFlight) return activeAccountInFlight;

  const bin = resolveAgyBin();
  activeAccountInFlight = new Promise((resolve) => {
    execFile(bin, ['login', '--status'], { timeout: 6_000, maxBuffer: 64 * 1024 }, (err, stdout, stderr) => {
      activeAccountInFlight = null;
      const parsed = parseAgyLoginStatus(`${stdout || ''}\n${stderr || ''}`);
      if (parsed) {
        activeAccountCache = { data: parsed, fetchedAtMs: Date.now() };
        try {
          costStore.recordAccount(parsed.id, parsed.label);
        } catch {}
        resolve(parsed);
        return;
      }
      if (!err) {
        activeAccountCache = { data: activeAccountCache.data, fetchedAtMs: Date.now() };
      }
      resolve(activeAccountCache.data);
    });
  });
  return activeAccountInFlight;
}

function fetchLiveQuota(force = false) {
  const now = Date.now();
  if (!force && liveQuotaCache.data && now - liveQuotaCache.fetchedAtMs < LIVE_QUOTA_TTL_MS) {
    return Promise.resolve(liveQuotaCache.data);
  }
  if (liveQuotaInFlight) return liveQuotaInFlight;

  const bin = resolveAgyBin();
  liveQuotaInFlight = new Promise((resolve) => {
    execFile(bin, ['usage', '--json'], { timeout: 12_000, maxBuffer: 512 * 1024 }, async (err, stdout, stderr) => {
      liveQuotaInFlight = null;
      const combinedErr = `${stdout || ''} ${stderr || ''} ${err?.message || ''}`;
      if (!err && stdout) {
        try {
          const parsed = parseAgyUsageJson(stdout);
          if (parsed) {
            liveQuotaCache = { data: parsed, fetchedAtMs: Date.now(), error: null };
            const acct = activeAccountCache.data || await fetchActiveAccount(false);
            try {
              costStore.recordLiveQuotaSnapshot(parsed, acct?.id || '');
            } catch {}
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

fetchActiveAccount(false).finally(() => fetchLiveQuota(false));

function computeQuotaCalibration(liveQuota, accountId = 'all') {
  const defaultRes = {
    detectedPlan: 'Pro',
    weeklyBudgetUsd: 100,
    fiveHourBudgetUsd: 20,
    confidence: 'default',
    sampleNote: 'Default Pro estimate ($100/wk)',
  };
  const groups = Array.isArray(liveQuota?.groups) ? liveQuota.groups : [];
  if (groups.length === 0) return defaultRes;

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

function scheduleHistorySync() {
  const now = Date.now();
  if (historySyncInFlight || now - lastHistorySyncAt < SYNC_INTERVAL_MS) return;
  historySyncInFlight = true;
  lastHistorySyncAt = now;
  setImmediate(() => {
    try {
      costStore.syncHistoricalSessions(findAppDataDirs(), summarizeConversationUsage, loadPricingConfig());
    } catch {
      // ignore background sync errors to keep panel responsive
    } finally {
      historySyncInFlight = false;
    }
  });
}

scheduleHistorySync();
updater.checkAndAutoUpdate({ autoUpdate: !AUTO_UPDATE_ENV_DISABLED }).catch(() => {});

app.page('/', () => new Response(readFileSync(join(__dirname, 'index.html'), 'utf-8'), {
  contentType: 'text/html; charset=utf-8',
  headers: NO_STORE,
}));

for (const [route, [file, contentType]] of Object.entries(STATIC)) {
  app.api(
    route,
    () => new Response(readFileSync(join(__dirname, file), 'utf-8'), { contentType, headers: NO_STORE }),
    'GET'
  );
}

app.api(
  '/api/context',
  async (data) => {
    const requestedConv = typeof data.conversationId === 'string' ? data.conversationId.trim() : '';
    const isHosted = data.hosted === '1' || data.hosted === 'true';
    const hostConv = isHosted ? '' : (app.config.conversationId || '');
    const conv = requestedConv || hostConv || (isHosted ? '' : (listRecentConversations(1)[0]?.id || ''));

    const workspaceUris = parseWorkspaceUris(data.workspaces);

    if (!conv || !ID_RE.test(conv)) {
      return { conversationId: conv || null, found: false };
    }

    const appData = resolveConversationAppData(conv);
    if (!appData) {
      return { conversationId: conv, found: false };
    }

    const snap = await analyzeConversation(appData, conv, { workspaceUris });
    if (!snap.found) {
      return { conversationId: conv, found: false };
    }

    const requestedAccount = typeof data.account === 'string' ? data.account.trim().toLowerCase() : 'all';
    const selectedAccount = requestedAccount && requestedAccount !== 'all' ? requestedAccount : 'all';

    if (Date.now() - activeAccountCache.fetchedAtMs >= ACTIVE_ACCOUNT_TTL_MS) {
      fetchActiveAccount(false);
    }
    const activeAccount = activeAccountCache.data || null;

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
    scheduleHistorySync();
    updater.checkAndAutoUpdate({ autoUpdate: !AUTO_UPDATE_ENV_DISABLED }).catch(() => {});
    if (!liveQuotaCache.data || Date.now() - liveQuotaCache.fetchedAtMs >= LIVE_QUOTA_TTL_MS) {
      fetchLiveQuota(false);
    }
    const liveQuota = liveQuotaCache.data;
    const calAccount = selectedAccount === 'all' ? (activeAccount?.id || 'all') : selectedAccount;
    const quotaCalibration = computeQuotaCalibration(liveQuota, calAccount);
    const totalCost = costStore.getTotalUsageSummary(snap.cost?.currency || 'USD', selectedAccount);
    const quotaHistory = costStore.getQuotaEfficiencyHistory(16, selectedAccount);
    const efficiencyCompare = {
      quota: costStore.getEfficiencyComparison(selectedAccount, 'quota'),
      payg: costStore.getEfficiencyComparison(selectedAccount, 'payg'),
    };
    const accounts = costStore.listAccounts();

    const subSig = snap.details.spawnedSubagents
      .map((s) => `${s.conversationId || ''}:${s.stats?.steps || 0}`)
      .join(',');
    const modelSig = (snap.details.modelUsage || [])
      .map((m) => `${m.id}:${m.billingMode || 'quota'}:${m.turns}:${m.totalTokens}`)
      .join(',');
    const etag = [
      conv,
      selectedAccount,
      activeAccount?.id || '',
      accounts.map((a) => `${a.id}:${a.sessionCount}`).join(','),
      snap.contextLimit,
      snap.model?.id || '',
      snap.billing?.mode || 'quota',
      snap.billing?.latestMode || 'quota',
      workspaceUris.join(','),
      snap.transcriptStats.mtime,
      snap.transcriptStats.size,
      snap.stepCount,
      snap.compaction.count,
      snap.usedTokens,
      snap.categories.mcpDeferred,
      snap.categories.skillsDeferred,
      snap.details.artifacts.length,
      subSig,
      modelSig,
      snap.caveman?.mode || '',
      snap.caveman?.grossSavedTokens || 0,
      snap.caveman?.overheadTokens || 0,
      snap.handoff?.mode || '',
      snap.handoff?.grossSavedTokens || 0,
      snap.handoff?.overheadTokens || 0,
      (snap.cost?.totalUsd || 0).toFixed(6),
      snap.cost?.pricingVersion || '',
      totalCost.sessionCount,
      totalCost.totalTokens,
      totalCost.totalCostUsd.toFixed(6),
      (totalCost.cavemanSavedUsd || 0).toFixed(6),
      (totalCost.handoffSavedUsd || 0).toFixed(6),
      totalCost.last30Days?.sessionCount || 0,
      totalCost.last30Days?.totalTokens || 0,
      (totalCost.last30Days?.totalCostUsd || 0).toFixed(6),
      (totalCost.last30Days?.cavemanSavedUsd || 0).toFixed(6),
      (totalCost.last30Days?.handoffSavedUsd || 0).toFixed(6),
      totalCost.payg?.sessionCount || 0,
      totalCost.payg?.totalTokens || 0,
      (totalCost.payg?.totalCostUsd || 0).toFixed(6),
      totalCost.payg?.last30Days?.totalTokens || 0,
      (totalCost.payg?.last30Days?.totalCostUsd || 0).toFixed(6),
      liveQuota?.fetchedAt || '',
      quotaHistory?.gemini?.weekly?.current?.updatedAt || 0,
      quotaHistory?.gemini?.weekly?.cycles?.length || 0,
      efficiencyCompare?.quota?.allTime?.deltaSummary?.totalSamples || 0,
      efficiencyCompare?.quota?.today?.deltaSummary?.totalSamples || 0,
    ].join('|');

    if (data.etag && data.etag === etag) {
      return { conversationId: conv, found: true, unchanged: true, etag };
    }

    return {
      ...snap,
      pluginVersion: updater.getState().currentVersion || '',
      activeAccount,
      selectedAccount,
      accounts,
      totalCost,
      liveQuota,
      quotaCalibration,
      quotaHistory,
      efficiencyCompare,
      etag,
    };
  },
  'GET'
);

app.api(
  '/api/live-quota',
  async (data) => {
    const force = data.refresh === '1' || data.refresh === 'true';
    const requestedAccount = typeof data.account === 'string' ? data.account.trim().toLowerCase() : 'all';
    const selectedAccount = requestedAccount && requestedAccount !== 'all' ? requestedAccount : 'all';
    const activeAccount = await fetchActiveAccount(force);
    const liveQuota = await fetchLiveQuota(force);
    const calAccount = selectedAccount === 'all' ? (activeAccount?.id || 'all') : selectedAccount;
    const quotaCalibration = computeQuotaCalibration(liveQuota, calAccount);
    const quotaHistory = costStore.getQuotaEfficiencyHistory(16, selectedAccount);
    const efficiencyCompare = {
      quota: costStore.getEfficiencyComparison(selectedAccount, 'quota'),
      payg: costStore.getEfficiencyComparison(selectedAccount, 'payg'),
    };
    const accounts = costStore.listAccounts();
    return {
      ok: Boolean(liveQuota),
      pluginVersion: updater.getState().currentVersion || '',
      activeAccount,
      selectedAccount,
      accounts,
      liveQuota,
      quotaCalibration,
      quotaHistory,
      efficiencyCompare,
      error: liveQuota ? null : liveQuotaCache.error,
    };
  },
  'GET'
);

app.api('/api/update/status', () => updater.getState(), 'GET');

app.api(
  '/api/update/check',
  async (data) => {
    const force = data.force === '1' || data.force === 'true';
    const autoParam = data.auto !== '0' && data.auto !== 'false';
    const autoUpdate = !AUTO_UPDATE_ENV_DISABLED && autoParam;
    return updater.checkAndAutoUpdate({ autoUpdate, force });
  },
  'GET'
);

app.api(
  '/api/update/apply',
  async (data) => {
    const force = data.force === '1' || data.force === 'true';
    return updater.applyUpdate({ force });
  },
  'GET'
);

app.api(
  '/api/update/restart',
  () => {
    setTimeout(() => {
      try {
        costStore.close();
      } catch {}
      process.exit(0);
    }, 150);
    return { ok: true, restarting: true };
  },
  'GET'
);

app.run();
