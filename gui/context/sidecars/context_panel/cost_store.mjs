/**
 * Persistent local SQLite store for all-time session token usage and estimated API costs.
 */

import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getSidecarDataDir } from './pricing.mjs';

const ID_RE = /^[0-9a-f-]{8,}$/i;
const STORE_SCHEMA_TAG = 'v2';

function sigVersion(pricingVersion) {
  return `${String(pricingVersion || '')}|${STORE_SCHEMA_TAG}`;
}

export class CostStore {
  constructor(options = {}) {
    this.dbPath = options.dbPath || join(getSidecarDataDir(), 'usage_history.sqlite');
    mkdirSync(dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS sessions (
        conversation_id TEXT PRIMARY KEY,
        transcript_mtime REAL NOT NULL,
        transcript_size INTEGER NOT NULL,
        pricing_version TEXT NOT NULL,
        turns INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        input_cost_usd REAL NOT NULL DEFAULT 0,
        cached_cost_usd REAL NOT NULL DEFAULT 0,
        output_cost_usd REAL NOT NULL DEFAULT 0,
        caveman_saved_tokens INTEGER NOT NULL DEFAULT 0,
        caveman_saved_usd REAL NOT NULL DEFAULT 0,
        last_step_at TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_models (
        conversation_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        model_label TEXT NOT NULL,
        turns INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (conversation_id, model_id),
        FOREIGN KEY (conversation_id) REFERENCES sessions(conversation_id) ON DELETE CASCADE
      );
    `);

    const cols = new Set(this.db.prepare('PRAGMA table_info(sessions)').all().map((r) => r.name));
    if (!cols.has('caveman_saved_tokens')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN caveman_saved_tokens INTEGER NOT NULL DEFAULT 0');
    }
    if (!cols.has('caveman_saved_usd')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN caveman_saved_usd REAL NOT NULL DEFAULT 0');
    }

    // Drop legacy manual-quota table and columns from older versions
    let schemaCleaned = false;
    const hasLegacyQuotaTable = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'quota_checkpoints'")
      .get();
    if (hasLegacyQuotaTable) {
      this.db.exec('DROP TABLE IF EXISTS quota_checkpoints');
      schemaCleaned = true;
    }
    const legacyQuotaCols = [
      'quota_plan_id',
      'quota_start_5h_pct',
      'quota_start_w_pct',
      'quota_end_5h_pct',
      'quota_end_w_pct',
      'quota_start_at',
      'quota_end_at',
    ];
    for (const col of legacyQuotaCols) {
      if (cols.has(col)) {
        try {
          this.db.exec(`ALTER TABLE sessions DROP COLUMN ${col}`);
          schemaCleaned = true;
        } catch {}
      }
    }
    if (schemaCleaned) {
      try {
        this.db.exec('VACUUM');
      } catch {}
    }

    this._stmtGetSig = this.db.prepare(
      'SELECT transcript_mtime, transcript_size, pricing_version FROM sessions WHERE conversation_id = ?'
    );
    this._stmtAllSigs = this.db.prepare(
      'SELECT conversation_id, transcript_mtime, transcript_size, pricing_version FROM sessions'
    );
    this._stmtUpsertSession = this.db.prepare(`
      INSERT INTO sessions (
        conversation_id, transcript_mtime, transcript_size, pricing_version,
        turns, input_tokens, cached_tokens, output_tokens, total_tokens,
        cost_usd, input_cost_usd, cached_cost_usd, output_cost_usd,
        caveman_saved_tokens, caveman_saved_usd,
        last_step_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        transcript_mtime = excluded.transcript_mtime,
        transcript_size = excluded.transcript_size,
        pricing_version = excluded.pricing_version,
        turns = excluded.turns,
        input_tokens = excluded.input_tokens,
        cached_tokens = excluded.cached_tokens,
        output_tokens = excluded.output_tokens,
        total_tokens = excluded.total_tokens,
        cost_usd = excluded.cost_usd,
        input_cost_usd = excluded.input_cost_usd,
        cached_cost_usd = excluded.cached_cost_usd,
        output_cost_usd = excluded.output_cost_usd,
        caveman_saved_tokens = excluded.caveman_saved_tokens,
        caveman_saved_usd = excluded.caveman_saved_usd,
        last_step_at = excluded.last_step_at,
        updated_at = excluded.updated_at
    `);
    this._stmtDeleteModels = this.db.prepare('DELETE FROM session_models WHERE conversation_id = ?');
    this._stmtInsertModel = this.db.prepare(`
      INSERT INTO session_models (
        conversation_id, model_id, model_label, turns,
        input_tokens, cached_tokens, output_tokens, total_tokens, cost_usd
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const summaryCols = `
      COUNT(*) AS session_count,
      COALESCE(SUM(turns), 0) AS total_turns,
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(total_tokens), 0) AS total_tokens,
      COALESCE(SUM(cost_usd), 0) AS total_cost_usd,
      COALESCE(SUM(input_cost_usd), 0) AS input_cost_usd,
      COALESCE(SUM(cached_cost_usd), 0) AS cached_cost_usd,
      COALESCE(SUM(output_cost_usd), 0) AS output_cost_usd,
      COALESCE(SUM(caveman_saved_tokens), 0) AS caveman_saved_tokens,
      COALESCE(SUM(caveman_saved_usd), 0) AS caveman_saved_usd
    `;
    const sinceFilter = (prefix = '') => `
      (CASE
        WHEN ${prefix}last_step_at IS NOT NULL AND ${prefix}last_step_at != ''
          THEN ${prefix}last_step_at >= ?
        ELSE ${prefix}transcript_mtime >= ?
      END)
    `;

    this._stmtSummary = this.db.prepare(`
      SELECT ${summaryCols}
      FROM sessions
      WHERE turns > 0
    `);
    this._stmtSummarySince = this.db.prepare(`
      SELECT ${summaryCols}
      FROM sessions
      WHERE turns > 0 AND ${sinceFilter()}
    `);
    this._stmtByModel = this.db.prepare(`
      SELECT
        model_id AS id,
        MAX(model_label) AS label,
        COUNT(DISTINCT conversation_id) AS sessions,
        COALESCE(SUM(turns), 0) AS turns,
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(total_tokens), 0) AS total_tokens,
        COALESCE(SUM(cost_usd), 0) AS cost_usd
      FROM session_models
      WHERE turns > 0
      GROUP BY model_id
      ORDER BY cost_usd DESC, total_tokens DESC
    `);
    this._stmtByModelSince = this.db.prepare(`
      SELECT
        m.model_id AS id,
        MAX(m.model_label) AS label,
        COUNT(DISTINCT m.conversation_id) AS sessions,
        COALESCE(SUM(m.turns), 0) AS turns,
        COALESCE(SUM(m.input_tokens), 0) AS input_tokens,
        COALESCE(SUM(m.cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(m.output_tokens), 0) AS output_tokens,
        COALESCE(SUM(m.total_tokens), 0) AS total_tokens,
        COALESCE(SUM(m.cost_usd), 0) AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND ${sinceFilter('s.')}
      GROUP BY m.model_id
      ORDER BY cost_usd DESC, total_tokens DESC
    `);
    this._stmtGroupCostSinceAll = this.db.prepare(`
      SELECT COALESCE(SUM(m.cost_usd), 0) AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND ${sinceFilter('s.')}
    `);
    this._stmtGroupCostSince3p = this.db.prepare(`
      SELECT COALESCE(SUM(m.cost_usd), 0) AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND ${sinceFilter('s.')}
        AND (LOWER(m.model_id) LIKE 'claude%' OR LOWER(m.model_id) LIKE 'gpt%' OR LOWER(m.model_id) LIKE 'o1%' OR LOWER(m.model_id) LIKE 'o3%' OR LOWER(m.model_id) LIKE 'o4%')
    `);
    this._stmtGroupCostSinceGemini = this.db.prepare(`
      SELECT COALESCE(SUM(m.cost_usd), 0) AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND ${sinceFilter('s.')}
        AND NOT (LOWER(m.model_id) LIKE 'claude%' OR LOWER(m.model_id) LIKE 'gpt%' OR LOWER(m.model_id) LIKE 'o1%' OR LOWER(m.model_id) LIKE 'o3%' OR LOWER(m.model_id) LIKE 'o4%')
    `);
  }

  /**
   * Upsert a single conversation's direct usage if its transcript or pricing changed.
   */
  upsertSessionUsage({
    conversationId,
    transcriptMtime,
    transcriptSize,
    pricingVersion,
    ownModelUsage,
    cavemanSavedTokens = 0,
    cavemanSavedUsd = 0,
    lastStepAt = null,
  }) {
    if (!conversationId || !ID_RE.test(conversationId)) return false;
    const mtime = Number(transcriptMtime) || 0;
    const size = Number(transcriptSize) || 0;
    const pVer = sigVersion(pricingVersion);

    const existing = this._stmtGetSig.get(conversationId);
    if (
      existing &&
      existing.transcript_mtime === mtime &&
      existing.transcript_size === size &&
      existing.pricing_version === pVer
    ) {
      return false;
    }

    const models = Array.isArray(ownModelUsage) ? ownModelUsage : [];
    let turns = 0;
    let inputTokens = 0;
    let cachedTokens = 0;
    let outputTokens = 0;
    let totalTokens = 0;
    let costUsd = 0;
    let inputCostUsd = 0;
    let cachedCostUsd = 0;
    let outputCostUsd = 0;

    for (const m of models) {
      turns += Number(m.turns) || 0;
      inputTokens += Number(m.inputTokens) || 0;
      cachedTokens += Number(m.cachedTokens) || 0;
      outputTokens += Number(m.outputTokens) || 0;
      totalTokens += Number(m.totalTokens) || 0;
      costUsd += Number(m.costUsd) || 0;
      inputCostUsd += Number(m.inputCostUsd) || 0;
      cachedCostUsd += Number(m.cachedCostUsd) || 0;
      outputCostUsd += Number(m.outputCostUsd) || 0;
    }

    const cmSavedTok = Math.max(0, Math.round(Number(cavemanSavedTokens) || 0));
    const cmSavedUsd = Math.max(0, Number(cavemanSavedUsd) || 0);

    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this._stmtUpsertSession.run(
        conversationId,
        mtime,
        size,
        pVer,
        turns,
        inputTokens,
        cachedTokens,
        outputTokens,
        totalTokens,
        costUsd,
        inputCostUsd,
        cachedCostUsd,
        outputCostUsd,
        cmSavedTok,
        cmSavedUsd,
        lastStepAt || null,
        now
      );
      this._stmtDeleteModels.run(conversationId);
      for (const m of models) {
        if (!m || !m.id || (Number(m.turns) || 0) <= 0) continue;
        this._stmtInsertModel.run(
          conversationId,
          String(m.id),
          String(m.label || m.id),
          Number(m.turns) || 0,
          Number(m.inputTokens) || 0,
          Number(m.cachedTokens) || 0,
          Number(m.outputTokens) || 0,
          Number(m.totalTokens) || 0,
          Number(m.costUsd) || 0
        );
      }
      this.db.exec('COMMIT');
      return true;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {}
      throw err;
    }
  }

  /**
   * Scan all transcripts across appDataDirs and sync only new/modified/re-priced rows.
   * Preserves historical DB records even if a transcript is deleted later.
   */
  syncHistoricalSessions(appDataDirs, summarizeFn, pricingConfig) {
    const pVer = sigVersion(pricingConfig?.version);
    const existingMap = new Map();
    for (const row of this._stmtAllSigs.all()) {
      existingMap.set(row.conversation_id, row);
    }

    let synced = 0;
    const seen = new Set();

    for (const appData of appDataDirs || []) {
      const brainRoot = join(appData, 'brain');
      let ids = [];
      try {
        ids = readdirSync(brainRoot);
      } catch {
        continue;
      }

      for (const convId of ids) {
        if (!ID_RE.test(convId) || seen.has(convId)) continue;
        const logsDir = join(brainRoot, convId, '.system_generated', 'logs');
        const fullPath = join(logsDir, 'transcript_full.jsonl');
        const compactPath = join(logsDir, 'transcript.jsonl');
        const targetPath = existsSync(fullPath) ? fullPath : existsSync(compactPath) ? compactPath : '';
        if (!targetPath) continue;

        let st;
        try {
          st = statSync(targetPath);
        } catch {
          continue;
        }
        seen.add(convId);

        const prev = existingMap.get(convId);
        if (
          prev &&
          prev.transcript_mtime === st.mtimeMs &&
          prev.transcript_size === st.size &&
          prev.pricing_version === pVer
        ) {
          continue;
        }

        const summary = summarizeFn(appData, convId, pricingConfig);
        if (summary && this.upsertSessionUsage(summary)) {
          synced++;
        }
      }
    }

    return { scanned: seen.size, synced };
  }

  _buildPeriodSummary(row, modelRows, currency, periodDays = null) {
    const inputTokens = Number(row?.input_tokens) || 0;
    const cachedTokens = Number(row?.cached_tokens) || 0;
    const outputTokens = Number(row?.output_tokens) || 0;
    const totalTokens = Number(row?.total_tokens) || 0;
    const totalCostUsd = Number(row?.total_cost_usd) || 0;
    const promptTokens = inputTokens + cachedTokens;
    const cacheHitRatio = promptTokens > 0
      ? Number(((cachedTokens / promptTokens) * 100).toFixed(1))
      : 0;
    const byModel = (modelRows || []).map((m) => ({
      id: m.id,
      label: m.label,
      sessions: Number(m.sessions) || 0,
      turns: Number(m.turns) || 0,
      inputTokens: Number(m.input_tokens) || 0,
      cachedTokens: Number(m.cached_tokens) || 0,
      outputTokens: Number(m.output_tokens) || 0,
      totalTokens: Number(m.total_tokens) || 0,
      costUsd: Number(m.cost_usd) || 0,
    }));

    return {
      currency,
      sessionCount: Number(row?.session_count) || 0,
      totalTurns: Number(row?.total_turns) || 0,
      inputTokens,
      cachedTokens,
      outputTokens,
      totalTokens,
      totalCostUsd,
      inputCostUsd: Number(row?.input_cost_usd) || 0,
      cachedCostUsd: Number(row?.cached_cost_usd) || 0,
      outputCostUsd: Number(row?.output_cost_usd) || 0,
      cavemanSavedTokens: Number(row?.caveman_saved_tokens) || 0,
      cavemanSavedUsd: Number(row?.caveman_saved_usd) || 0,
      cacheHitRatio,
      dailyAvgCostUsd: periodDays > 0 ? totalCostUsd / periodDays : null,
      byModel,
    };
  }

  /**
   * Aggregate total historical tokens and costs across all-time and last-30-days windows.
   */
  getTotalUsageSummary(currency = 'USD') {
    const allTime = this._buildPeriodSummary(
      this._stmtSummary.get(),
      this._stmtByModel.all(),
      currency
    );
    const cutoffMs = Date.now() - 30 * 86400 * 1000;
    const cutoffIso = new Date(cutoffMs).toISOString();
    const last30Days = this._buildPeriodSummary(
      this._stmtSummarySince.get(cutoffIso, cutoffMs),
      this._stmtByModelSince.all(cutoffIso, cutoffMs),
      currency,
      30
    );

    return {
      ...allTime,
      allTime,
      last30Days,
    };
  }

  getGroupCostSince(cutoffMs, groupKind = 'all') {
    const ms = Number(cutoffMs) || 0;
    const iso = new Date(ms).toISOString();
    const stmt = groupKind === 'gemini'
      ? this._stmtGroupCostSinceGemini
      : groupKind === '3p'
        ? this._stmtGroupCostSince3p
        : this._stmtGroupCostSinceAll;
    const row = stmt.get(iso, ms);
    return Number(row?.cost_usd) || 0;
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }
}
