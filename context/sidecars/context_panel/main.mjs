/**
 * Context Panel sidecar backend.
 *
 * Read-only HTTP server using Antigravity's SidecarApp SDK.
 * Exposes `GET /api/context` powered by on-disk transcript token accounting
 * and customization discovery at zero token / zero request cost.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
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
const SYNC_INTERVAL_MS = 30_000;
let lastHistorySyncAt = 0;
let historySyncInFlight = false;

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

    const pricingCfg = loadPricingConfig();
    const planId = typeof data.plan === 'string' && pricingCfg.plans?.[data.plan] ? data.plan : 'pro';
    const activePlan = pricingCfg.plans?.[planId] || { windowBudgetUsd: 55, weeklyBudgetUsd: 275 };

    if (snap.transcriptStats?.activeSize >= 0) {
      try {
        const win = costStore.getWindowUsageUsd();
        const end5hPct = Number(((win.usd5h / Math.max(0.1, activePlan.windowBudgetUsd || 55)) * 100).toFixed(2));
        const endWPct = Number(((win.usd7d / Math.max(0.1, activePlan.weeklyBudgetUsd || 275)) * 100).toFixed(2));
        costStore.upsertSessionUsage({
          conversationId: conv,
          transcriptMtime: snap.transcriptStats.activeMtime,
          transcriptSize: snap.transcriptStats.activeSize,
          pricingVersion: snap.cost?.pricingVersion || '',
          ownModelUsage: snap.details.ownModelUsage || [],
          cavemanSavedTokens: snap.caveman?.grossSavedTokens || 0,
          cavemanSavedUsd: snap.caveman?.savedUsd || 0,
          lastStepAt: snap.lastStepAt,
          quotaSnapshot: {
            planId,
            end5hPct,
            endWPct,
            at: snap.lastStepAt || new Date().toISOString(),
          },
        });
      } catch {}
    }
    scheduleHistorySync();
    const totalCost = costStore.getTotalUsageSummary(snap.cost?.currency || 'USD');

    const subSig = snap.details.spawnedSubagents
      .map((s) => `${s.conversationId || ''}:${s.stats?.steps || 0}`)
      .join(',');
    const modelSig = (snap.details.modelUsage || [])
      .map((m) => `${m.id}:${m.turns}:${m.totalTokens}`)
      .join(',');
    const etag = [
      conv,
      snap.contextLimit,
      snap.model?.id || '',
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
      (snap.cost?.totalUsd || 0).toFixed(6),
      snap.cost?.pricingVersion || '',
      totalCost.sessionCount,
      totalCost.totalTokens,
      totalCost.totalCostUsd.toFixed(6),
      (totalCost.cavemanSavedUsd || 0).toFixed(6),
      totalCost.last30Days?.sessionCount || 0,
      totalCost.last30Days?.totalTokens || 0,
      (totalCost.last30Days?.totalCostUsd || 0).toFixed(6),
      (totalCost.last30Days?.cavemanSavedUsd || 0).toFixed(6),
    ].join('|');

    if (data.etag && data.etag === etag) {
      return { conversationId: conv, found: true, unchanged: true, etag };
    }

    return { ...snap, totalCost, plans: pricingCfg.plans, etag };
  },
  'GET'
);

app.api(
  '/api/quota-checkpoint',
  async (data) => {
    const parsePct = (v) => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 100) return null;
      return Number(n.toFixed(2));
    };
    const saved = costStore.recordQuotaCheckpoint({
      conversationId: typeof data.conversationId === 'string' ? data.conversationId.trim() : null,
      planId: typeof data.planId === 'string' && data.planId.trim() ? data.planId.trim() : 'pro',
      real5hRemainingPct: parsePct(data.real5hRemainingPct),
      realWRemainingPct: parsePct(data.realWRemainingPct),
      convUsd: Number(data.convUsd) || 0,
      convTokens: Number(data.convTokens) || 0,
      note: typeof data.note === 'string' ? data.note.slice(0, 200) : '',
    });
    return { ok: true, ...saved };
  },
  'POST'
);

app.run();
