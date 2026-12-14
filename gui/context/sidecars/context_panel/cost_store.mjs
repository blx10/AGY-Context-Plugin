/**
 * Persistent local SQLite store for all-time session token usage and estimated API costs.
 */

import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getSidecarDataDir } from './pricing.mjs';

const ID_RE = /^[0-9a-f-]{8,}$/i;
const STORE_SCHEMA_TAG = 'v4';

function is3pModelId(modelId) {
  const s = String(modelId || '').toLowerCase();
  return s.startsWith('claude') || s.startsWith('gpt') || s.startsWith('o1') || s.startsWith('o3') || s.startsWith('o4');
}

function isOrchestratorModelId(modelId) {
  return /orchestrator/i.test(String(modelId || ''));
}

function computeBilledTokens(input, cached, output) {
  return Math.round((Number(input) || 0) + (Number(cached) || 0) * 0.1 + (Number(output) || 0) * 6);
}

function shortModelName(label) {
  const s = String(label || '').trim();
  if (!s) return 'Model';
  return s
    .replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, '')
    .replace(/^Orchestrator\s*\([^)]*\)/i, 'Orch')
    .replace(/\s*\(Medium\)$/i, ' Med')
    .replace(/\s*\(High\)$/i, ' High')
    .replace(/\s*\(Low\)$/i, ' Low')
    .replace(/\s*\(Xhigh\)$/i, ' XHigh')
    .trim();
}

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

      CREATE TABLE IF NOT EXISTS accounts (
        account_id TEXT PRIMARY KEY,
        label TEXT NOT NULL DEFAULT '',
        first_seen_at INTEGER NOT NULL,
        last_seen_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        conversation_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL DEFAULT '',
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
        handoff_saved_tokens INTEGER NOT NULL DEFAULT 0,
        handoff_saved_usd REAL NOT NULL DEFAULT 0,
        last_step_at TEXT,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_models (
        conversation_id TEXT NOT NULL,
        model_id TEXT NOT NULL,
        billing_mode TEXT NOT NULL DEFAULT 'quota',
        model_label TEXT NOT NULL,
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
        handoff_saved_tokens INTEGER NOT NULL DEFAULT 0,
        handoff_saved_usd REAL NOT NULL DEFAULT 0,
        PRIMARY KEY (conversation_id, model_id, billing_mode),
        FOREIGN KEY (conversation_id) REFERENCES sessions(conversation_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS quota_cycles (
        account_id TEXT NOT NULL DEFAULT '',
        group_kind TEXT NOT NULL,
        window_kind TEXT NOT NULL,
        cycle_key TEXT NOT NULL,
        group_name TEXT NOT NULL DEFAULT '',
        cycle_start_ms INTEGER NOT NULL,
        cycle_end_ms INTEGER NOT NULL,
        used_pct REAL NOT NULL DEFAULT 0,
        remaining_pct REAL NOT NULL DEFAULT 100,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        billed_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        turns INTEGER NOT NULL DEFAULT 0,
        samples INTEGER NOT NULL DEFAULT 1,
        first_seen_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (account_id, group_kind, window_kind, cycle_key)
      );
      CREATE INDEX IF NOT EXISTS idx_quota_cycles_lookup
        ON quota_cycles (group_kind, window_kind, cycle_end_ms DESC);

      CREATE TABLE IF NOT EXISTS quota_delta_state (
        account_id TEXT NOT NULL DEFAULT '',
        group_kind TEXT NOT NULL,
        window_kind TEXT NOT NULL,
        cycle_key TEXT NOT NULL,
        used_pct REAL NOT NULL DEFAULT 0,
        observed_at INTEGER NOT NULL,
        models_json TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (account_id, group_kind, window_kind)
      );

      CREATE TABLE IF NOT EXISTS quota_deltas (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL DEFAULT '',
        group_kind TEXT NOT NULL,
        window_kind TEXT NOT NULL,
        cycle_key TEXT NOT NULL,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        delta_pct REAL NOT NULL,
        is_pure INTEGER NOT NULL DEFAULT 0,
        strategy_kind TEXT NOT NULL DEFAULT 'single',
        primary_model_id TEXT NOT NULL DEFAULT '',
        primary_model_label TEXT NOT NULL DEFAULT '',
        combo_key TEXT NOT NULL DEFAULT '',
        combo_label TEXT NOT NULL DEFAULT '',
        turns INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        billed_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        models_json TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX IF NOT EXISTS idx_quota_deltas_lookup
        ON quota_deltas (account_id, window_kind, end_ms DESC);
    `);

    const cols = new Set(this.db.prepare('PRAGMA table_info(sessions)').all().map((r) => r.name));
    if (!cols.has('account_id')) {
      this.db.exec("ALTER TABLE sessions ADD COLUMN account_id TEXT NOT NULL DEFAULT ''");
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_account ON sessions (account_id)');
    if (!cols.has('caveman_saved_tokens')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN caveman_saved_tokens INTEGER NOT NULL DEFAULT 0');
    }
    if (!cols.has('caveman_saved_usd')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN caveman_saved_usd REAL NOT NULL DEFAULT 0');
    }
    if (!cols.has('handoff_saved_tokens')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN handoff_saved_tokens INTEGER NOT NULL DEFAULT 0');
    }
    if (!cols.has('handoff_saved_usd')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN handoff_saved_usd REAL NOT NULL DEFAULT 0');
    }

    // Migrate quota_cycles to composite PK (account_id, group_kind, window_kind, cycle_key)
    const qcCols = new Set(this.db.prepare('PRAGMA table_info(quota_cycles)').all().map((r) => r.name));
    if (!qcCols.has('account_id')) {
      this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE quota_cycles_v4 (
          account_id TEXT NOT NULL DEFAULT '',
          group_kind TEXT NOT NULL,
          window_kind TEXT NOT NULL,
          cycle_key TEXT NOT NULL,
          group_name TEXT NOT NULL DEFAULT '',
          cycle_start_ms INTEGER NOT NULL,
          cycle_end_ms INTEGER NOT NULL,
          used_pct REAL NOT NULL DEFAULT 0,
          remaining_pct REAL NOT NULL DEFAULT 100,
          input_tokens INTEGER NOT NULL DEFAULT 0,
          cached_tokens INTEGER NOT NULL DEFAULT 0,
          output_tokens INTEGER NOT NULL DEFAULT 0,
          total_tokens INTEGER NOT NULL DEFAULT 0,
          billed_tokens INTEGER NOT NULL DEFAULT 0,
          cost_usd REAL NOT NULL DEFAULT 0,
          turns INTEGER NOT NULL DEFAULT 0,
          samples INTEGER NOT NULL DEFAULT 1,
          first_seen_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (account_id, group_kind, window_kind, cycle_key)
        );
        INSERT INTO quota_cycles_v4 (
          account_id, group_kind, window_kind, cycle_key, group_name,
          cycle_start_ms, cycle_end_ms, used_pct, remaining_pct,
          input_tokens, cached_tokens, output_tokens, total_tokens, billed_tokens,
          cost_usd, turns, samples, first_seen_at, updated_at
        )
        SELECT
          '', group_kind, window_kind, cycle_key, group_name,
          cycle_start_ms, cycle_end_ms, used_pct, remaining_pct,
          input_tokens, cached_tokens, output_tokens, total_tokens, billed_tokens,
          cost_usd, turns, samples, first_seen_at, updated_at
        FROM quota_cycles;
        DROP TABLE quota_cycles;
        ALTER TABLE quota_cycles_v4 RENAME TO quota_cycles;
        CREATE INDEX IF NOT EXISTS idx_quota_cycles_lookup
          ON quota_cycles (group_kind, window_kind, cycle_end_ms DESC);
        COMMIT;
      `);
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_quota_cycles_account ON quota_cycles (account_id, group_kind, window_kind, cycle_end_ms DESC)');
    this._cleanupQuotaCycles();

    // Migrate session_models to composite PK (conversation_id, model_id, billing_mode) while preserving history
    const modelCols = new Set(this.db.prepare('PRAGMA table_info(session_models)').all().map((r) => r.name));
    if (!modelCols.has('billing_mode')) {
      this.db.exec(`
        BEGIN IMMEDIATE;
        CREATE TABLE session_models_v3 (
          conversation_id TEXT NOT NULL,
          model_id TEXT NOT NULL,
          billing_mode TEXT NOT NULL DEFAULT 'quota',
          model_label TEXT NOT NULL,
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
          handoff_saved_tokens INTEGER NOT NULL DEFAULT 0,
          handoff_saved_usd REAL NOT NULL DEFAULT 0,
          PRIMARY KEY (conversation_id, model_id, billing_mode),
          FOREIGN KEY (conversation_id) REFERENCES sessions(conversation_id) ON DELETE CASCADE
        );
        INSERT INTO session_models_v3 (
          conversation_id, model_id, billing_mode, model_label, turns,
          input_tokens, cached_tokens, output_tokens, total_tokens, cost_usd
        )
        SELECT
          conversation_id, model_id, 'quota', model_label, turns,
          input_tokens, cached_tokens, output_tokens, total_tokens, cost_usd
        FROM session_models;
        DROP TABLE session_models;
        ALTER TABLE session_models_v3 RENAME TO session_models;
        CREATE INDEX IF NOT EXISTS idx_session_models_billing
          ON session_models (billing_mode, conversation_id);
        COMMIT;
      `);
    } else {
      const extraModelCols = [
        ['input_cost_usd', 'REAL NOT NULL DEFAULT 0'],
        ['cached_cost_usd', 'REAL NOT NULL DEFAULT 0'],
        ['output_cost_usd', 'REAL NOT NULL DEFAULT 0'],
        ['caveman_saved_tokens', 'INTEGER NOT NULL DEFAULT 0'],
        ['caveman_saved_usd', 'REAL NOT NULL DEFAULT 0'],
        ['handoff_saved_tokens', 'INTEGER NOT NULL DEFAULT 0'],
        ['handoff_saved_usd', 'REAL NOT NULL DEFAULT 0'],
      ];
      for (const [col, def] of extraModelCols) {
        if (!modelCols.has(col)) {
          this.db.exec(`ALTER TABLE session_models ADD COLUMN ${col} ${def}`);
        }
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_session_models_billing ON session_models (billing_mode, conversation_id)');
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

    this._stmtUpsertAccount = this.db.prepare(`
      INSERT INTO accounts (account_id, label, first_seen_at, last_seen_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(account_id) DO UPDATE SET
        label = CASE WHEN excluded.label != '' THEN excluded.label ELSE accounts.label END,
        last_seen_at = excluded.last_seen_at
    `);
    this._stmtListAccounts = this.db.prepare(`
      SELECT
        a.account_id AS id,
        a.label AS label,
        a.last_seen_at AS last_seen_at,
        COALESCE(s.session_count, 0) AS session_count,
        COALESCE(s.total_cost_usd, 0) AS total_cost_usd
      FROM (
        SELECT account_id, label, last_seen_at FROM accounts
        UNION
        SELECT DISTINCT account_id, account_id AS label, 0 AS last_seen_at
        FROM sessions WHERE account_id != '' AND account_id NOT IN (SELECT account_id FROM accounts)
        UNION
        SELECT DISTINCT account_id, account_id AS label, 0 AS last_seen_at
        FROM quota_cycles WHERE account_id != '' AND account_id NOT IN (SELECT account_id FROM accounts)
      ) a
      LEFT JOIN (
        SELECT account_id, COUNT(*) AS session_count, COALESCE(SUM(cost_usd), 0) AS total_cost_usd
        FROM sessions WHERE turns > 0 AND account_id != ''
        GROUP BY account_id
      ) s ON s.account_id = a.account_id
      ORDER BY a.last_seen_at DESC, s.session_count DESC, a.account_id ASC
    `);

    this._stmtGetSig = this.db.prepare(
      'SELECT account_id, transcript_mtime, transcript_size, pricing_version FROM sessions WHERE conversation_id = ?'
    );
    this._stmtAllSigs = this.db.prepare(
      'SELECT conversation_id, account_id, transcript_mtime, transcript_size, pricing_version FROM sessions'
    );
    this._stmtUpsertSession = this.db.prepare(`
      INSERT INTO sessions (
        conversation_id, account_id, transcript_mtime, transcript_size, pricing_version,
        turns, input_tokens, cached_tokens, output_tokens, total_tokens,
        cost_usd, input_cost_usd, cached_cost_usd, output_cost_usd,
        caveman_saved_tokens, caveman_saved_usd,
        handoff_saved_tokens, handoff_saved_usd,
        last_step_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET
        account_id = CASE WHEN sessions.account_id != '' THEN sessions.account_id ELSE excluded.account_id END,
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
        handoff_saved_tokens = excluded.handoff_saved_tokens,
        handoff_saved_usd = excluded.handoff_saved_usd,
        last_step_at = excluded.last_step_at,
        updated_at = excluded.updated_at
    `);
    this._stmtTagSessionAccount = this.db.prepare(`
      UPDATE sessions SET account_id = ?, updated_at = ? WHERE conversation_id = ? AND account_id = ''
    `);
    this._stmtDeleteModels = this.db.prepare('DELETE FROM session_models WHERE conversation_id = ?');
    this._stmtInsertModel = this.db.prepare(`
      INSERT INTO session_models (
        conversation_id, model_id, billing_mode, model_label, turns,
        input_tokens, cached_tokens, output_tokens, total_tokens, cost_usd,
        input_cost_usd, cached_cost_usd, output_cost_usd,
        caveman_saved_tokens, caveman_saved_usd,
        handoff_saved_tokens, handoff_saved_usd
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const modelSummaryCols = `
      COUNT(DISTINCT m.conversation_id) AS session_count,
      COALESCE(SUM(m.turns), 0) AS total_turns,
      COALESCE(SUM(m.input_tokens), 0) AS input_tokens,
      COALESCE(SUM(m.cached_tokens), 0) AS cached_tokens,
      COALESCE(SUM(m.output_tokens), 0) AS output_tokens,
      COALESCE(SUM(m.total_tokens), 0) AS total_tokens,
      COALESCE(SUM(m.cost_usd), 0) AS total_cost_usd,
      COALESCE(SUM(m.input_cost_usd), 0) AS input_cost_usd,
      COALESCE(SUM(m.cached_cost_usd), 0) AS cached_cost_usd,
      COALESCE(SUM(m.output_cost_usd), 0) AS output_cost_usd,
      COALESCE(SUM(m.caveman_saved_tokens), 0) AS caveman_saved_tokens,
      COALESCE(SUM(m.caveman_saved_usd), 0) AS caveman_saved_usd,
      COALESCE(SUM(m.handoff_saved_tokens), 0) AS handoff_saved_tokens,
      COALESCE(SUM(m.handoff_saved_usd), 0) AS handoff_saved_usd
    `;
    const sinceFilter = (prefix = '') => `
      (CASE
        WHEN ${prefix}last_step_at IS NOT NULL AND ${prefix}last_step_at != ''
          THEN ${prefix}last_step_at >= ?
        ELSE ${prefix}transcript_mtime >= ?
      END)
    `;

    const acctFilter = `(? = '' OR s.account_id = ?)`;

    this._stmtSummaryByMode = this.db.prepare(`
      SELECT ${modelSummaryCols}
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = ? AND ${acctFilter}
    `);
    this._stmtSummaryByModeSince = this.db.prepare(`
      SELECT ${modelSummaryCols}
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = ? AND ${acctFilter} AND ${sinceFilter('s.')}
    `);
    this._stmtByModelByMode = this.db.prepare(`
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
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = ? AND ${acctFilter}
      GROUP BY m.model_id
      ORDER BY cost_usd DESC, total_tokens DESC
    `);
    this._stmtByModelByModeSince = this.db.prepare(`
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
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = ? AND ${acctFilter} AND ${sinceFilter('s.')}
      GROUP BY m.model_id
      ORDER BY cost_usd DESC, total_tokens DESC
    `);
    this._stmtTopConvsByMode = this.db.prepare(`
      SELECT
        s.conversation_id AS id,
        COALESCE(SUM(m.turns), 0) AS turns,
        COALESCE(SUM(m.total_tokens), 0) AS total_tokens,
        COALESCE(SUM(m.cost_usd), 0) AS cost_usd,
        MAX(m.model_label) AS primary_model,
        COALESCE(s.last_step_at, '') AS last_step_at,
        s.transcript_mtime AS transcript_mtime
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = ? AND ${acctFilter}
      GROUP BY s.conversation_id
      ORDER BY cost_usd DESC, total_tokens DESC
      LIMIT 5
    `);
    this._stmtTopConvsByModeSince = this.db.prepare(`
      SELECT
        s.conversation_id AS id,
        COALESCE(SUM(m.turns), 0) AS turns,
        COALESCE(SUM(m.total_tokens), 0) AS total_tokens,
        COALESCE(SUM(m.cost_usd), 0) AS cost_usd,
        MAX(m.model_label) AS primary_model,
        COALESCE(s.last_step_at, '') AS last_step_at,
        s.transcript_mtime AS transcript_mtime
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = ? AND ${acctFilter} AND ${sinceFilter('s.')}
      GROUP BY s.conversation_id
      ORDER BY cost_usd DESC, total_tokens DESC
      LIMIT 5
    `);
    this._stmtGroupCostSinceAll = this.db.prepare(`
      SELECT COALESCE(SUM(m.cost_usd), 0) AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = 'quota' AND ${acctFilter} AND ${sinceFilter('s.')}
    `);
    this._stmtGroupCostSince3p = this.db.prepare(`
      SELECT COALESCE(SUM(m.cost_usd), 0) AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = 'quota' AND ${acctFilter} AND ${sinceFilter('s.')}
        AND (LOWER(m.model_id) LIKE 'claude%' OR LOWER(m.model_id) LIKE 'gpt%' OR LOWER(m.model_id) LIKE 'o1%' OR LOWER(m.model_id) LIKE 'o3%' OR LOWER(m.model_id) LIKE 'o4%')
    `);
    this._stmtGroupCostSinceGemini = this.db.prepare(`
      SELECT COALESCE(SUM(m.cost_usd), 0) AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = 'quota' AND ${acctFilter} AND ${sinceFilter('s.')}
        AND NOT (LOWER(m.model_id) LIKE 'claude%' OR LOWER(m.model_id) LIKE 'gpt%' OR LOWER(m.model_id) LIKE 'o1%' OR LOWER(m.model_id) LIKE 'o3%' OR LOWER(m.model_id) LIKE 'o4%')
    `);

    const betweenFilter = `
      (CASE
        WHEN s.last_step_at IS NOT NULL AND s.last_step_at != ''
          THEN s.last_step_at >= ? AND s.last_step_at <= ?
        ELSE s.transcript_mtime >= ? AND s.transcript_mtime <= ?
      END)
    `;
    const groupUsageCols = `
      COALESCE(SUM(m.turns), 0) AS turns,
      COALESCE(SUM(m.input_tokens), 0) AS input_tokens,
      COALESCE(SUM(m.cached_tokens), 0) AS cached_tokens,
      COALESCE(SUM(m.output_tokens), 0) AS output_tokens,
      COALESCE(SUM(m.total_tokens), 0) AS total_tokens,
      COALESCE(SUM(m.cost_usd), 0) AS cost_usd
    `;
    const is3pExpr = `(LOWER(m.model_id) LIKE 'claude%' OR LOWER(m.model_id) LIKE 'gpt%' OR LOWER(m.model_id) LIKE 'o1%' OR LOWER(m.model_id) LIKE 'o3%' OR LOWER(m.model_id) LIKE 'o4%')`;

    this._stmtGroupUsageBetweenAll = this.db.prepare(`
      SELECT ${groupUsageCols}
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = 'quota' AND ${acctFilter} AND ${betweenFilter}
    `);
    this._stmtGroupUsageBetween3p = this.db.prepare(`
      SELECT ${groupUsageCols}
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = 'quota' AND ${acctFilter} AND ${betweenFilter} AND ${is3pExpr}
    `);
    this._stmtGroupUsageBetweenGemini = this.db.prepare(`
      SELECT ${groupUsageCols}
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = 'quota' AND ${acctFilter} AND ${betweenFilter} AND NOT ${is3pExpr}
    `);

    this._stmtUpsertQuotaCycle = this.db.prepare(`
      INSERT INTO quota_cycles (
        account_id, group_kind, window_kind, cycle_key, group_name,
        cycle_start_ms, cycle_end_ms, used_pct, remaining_pct,
        input_tokens, cached_tokens, output_tokens, total_tokens, billed_tokens,
        cost_usd, turns, samples, first_seen_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(account_id, group_kind, window_kind, cycle_key) DO UPDATE SET
        group_name = excluded.group_name,
        cycle_start_ms = excluded.cycle_start_ms,
        cycle_end_ms = excluded.cycle_end_ms,
        used_pct = excluded.used_pct,
        remaining_pct = excluded.remaining_pct,
        input_tokens = CASE WHEN excluded.total_tokens >= quota_cycles.total_tokens THEN excluded.input_tokens ELSE quota_cycles.input_tokens END,
        cached_tokens = CASE WHEN excluded.total_tokens >= quota_cycles.total_tokens THEN excluded.cached_tokens ELSE quota_cycles.cached_tokens END,
        output_tokens = CASE WHEN excluded.total_tokens >= quota_cycles.total_tokens THEN excluded.output_tokens ELSE quota_cycles.output_tokens END,
        total_tokens = MAX(quota_cycles.total_tokens, excluded.total_tokens),
        billed_tokens = CASE WHEN excluded.total_tokens >= quota_cycles.total_tokens THEN excluded.billed_tokens ELSE quota_cycles.billed_tokens END,
        cost_usd = CASE WHEN excluded.total_tokens >= quota_cycles.total_tokens THEN excluded.cost_usd ELSE quota_cycles.cost_usd END,
        turns = CASE WHEN excluded.total_tokens >= quota_cycles.total_tokens THEN excluded.turns ELSE quota_cycles.turns END,
        samples = quota_cycles.samples + 1,
        updated_at = excluded.updated_at
    `);
    this._stmtGetQuotaCycles = this.db.prepare(`
      SELECT *
      FROM quota_cycles
      WHERE (? = '' OR account_id = ?) AND group_kind = ? AND window_kind = ?
      ORDER BY cycle_end_ms DESC
      LIMIT ?
    `);

    this._stmtCumulativeModelsGemini = this.db.prepare(`
      SELECT
        m.model_id AS model_id,
        MAX(m.model_label) AS model_label,
        COALESCE(SUM(m.turns), 0) AS turns,
        COALESCE(SUM(m.input_tokens), 0) AS input_tokens,
        COALESCE(SUM(m.cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(m.output_tokens), 0) AS output_tokens,
        COALESCE(SUM(m.total_tokens), 0) AS total_tokens,
        COALESCE(SUM(m.cost_usd), 0) AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = 'quota' AND ${acctFilter} AND NOT ${is3pExpr}
      GROUP BY m.model_id
    `);
    this._stmtCumulativeModels3p = this.db.prepare(`
      SELECT
        m.model_id AS model_id,
        MAX(m.model_label) AS model_label,
        COALESCE(SUM(m.turns), 0) AS turns,
        COALESCE(SUM(m.input_tokens), 0) AS input_tokens,
        COALESCE(SUM(m.cached_tokens), 0) AS cached_tokens,
        COALESCE(SUM(m.output_tokens), 0) AS output_tokens,
        COALESCE(SUM(m.total_tokens), 0) AS total_tokens,
        COALESCE(SUM(m.cost_usd), 0) AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = 'quota' AND ${acctFilter} AND ${is3pExpr}
      GROUP BY m.model_id
    `);
    this._stmtGetDeltaState = this.db.prepare(`
      SELECT * FROM quota_delta_state
      WHERE account_id = ? AND group_kind = ? AND window_kind = ?
    `);
    this._stmtUpsertDeltaState = this.db.prepare(`
      INSERT INTO quota_delta_state (
        account_id, group_kind, window_kind, cycle_key, used_pct, observed_at, models_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, group_kind, window_kind) DO UPDATE SET
        cycle_key = excluded.cycle_key,
        used_pct = excluded.used_pct,
        observed_at = excluded.observed_at,
        models_json = excluded.models_json
    `);
    this._stmtInsertQuotaDelta = this.db.prepare(`
      INSERT INTO quota_deltas (
        account_id, group_kind, window_kind, cycle_key, start_ms, end_ms, delta_pct,
        is_pure, strategy_kind, primary_model_id, primary_model_label, combo_key, combo_label,
        turns, input_tokens, cached_tokens, output_tokens, total_tokens, billed_tokens, cost_usd, models_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this._stmtGetQuotaDeltas = this.db.prepare(`
      SELECT * FROM quota_deltas
      WHERE (? = '' OR account_id = ?) AND window_kind = ? AND end_ms >= ?
      ORDER BY end_ms DESC
    `);
    this._stmtSessionModelsAll = this.db.prepare(`
      SELECT
        m.conversation_id AS conversation_id,
        m.model_id AS model_id,
        m.model_label AS model_label,
        m.turns AS turns,
        m.input_tokens AS input_tokens,
        m.cached_tokens AS cached_tokens,
        m.output_tokens AS output_tokens,
        m.total_tokens AS total_tokens,
        m.cost_usd AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = ? AND ${acctFilter}
    `);
    this._stmtSessionModelsSince = this.db.prepare(`
      SELECT
        m.conversation_id AS conversation_id,
        m.model_id AS model_id,
        m.model_label AS model_label,
        m.turns AS turns,
        m.input_tokens AS input_tokens,
        m.cached_tokens AS cached_tokens,
        m.output_tokens AS output_tokens,
        m.total_tokens AS total_tokens,
        m.cost_usd AS cost_usd
      FROM session_models m
      JOIN sessions s ON s.conversation_id = m.conversation_id
      WHERE m.turns > 0 AND s.turns > 0 AND m.billing_mode = ? AND ${acctFilter} AND ${sinceFilter('s.')}
    `);
  }

  _cleanupQuotaCycles() {
    try {
      // 1. Remove idle 0% / 0-token rows caused by sliding resetTime before a cycle starts
      this.db.exec('DELETE FROM quota_cycles WHERE used_pct <= 0 AND total_tokens <= 0');

      // 2. Deduplicate legacy account_id='' rows when a named account row exists for the same cycle
      const legacyDupes = this.db.prepare(`
        SELECT l.*
        FROM quota_cycles l
        WHERE l.account_id = ''
          AND EXISTS (
            SELECT 1 FROM quota_cycles n
            WHERE n.account_id != ''
              AND n.group_kind = l.group_kind
              AND n.window_kind = l.window_kind
              AND n.cycle_key = l.cycle_key
          )
      `).all();

      if (legacyDupes.length > 0) {
        const findNamed = this.db.prepare(`
          SELECT * FROM quota_cycles
          WHERE account_id != '' AND group_kind = ? AND window_kind = ? AND cycle_key = ?
          ORDER BY updated_at DESC
          LIMIT 1
        `);
        const updateNamed = this.db.prepare(`
          UPDATE quota_cycles
          SET used_pct = ?, remaining_pct = ?,
              input_tokens = ?, cached_tokens = ?, output_tokens = ?,
              total_tokens = ?, billed_tokens = ?, cost_usd = ?, turns = ?,
              samples = ?, first_seen_at = ?
          WHERE account_id = ? AND group_kind = ? AND window_kind = ? AND cycle_key = ?
        `);
        const deleteLegacy = this.db.prepare(`
          DELETE FROM quota_cycles
          WHERE account_id = '' AND group_kind = ? AND window_kind = ? AND cycle_key = ?
        `);

        this.db.exec('BEGIN IMMEDIATE');
        try {
          for (const l of legacyDupes) {
            const n = findNamed.get(l.group_kind, l.window_kind, l.cycle_key);
            if (n) {
              const useLegacyUsage = (Number(l.total_tokens) || 0) > (Number(n.total_tokens) || 0);
              updateNamed.run(
                Math.max(Number(n.used_pct) || 0, Number(l.used_pct) || 0),
                Math.min(Number(n.remaining_pct) || 100, Number(l.remaining_pct) || 100),
                useLegacyUsage ? l.input_tokens : n.input_tokens,
                useLegacyUsage ? l.cached_tokens : n.cached_tokens,
                useLegacyUsage ? l.output_tokens : n.output_tokens,
                useLegacyUsage ? l.total_tokens : n.total_tokens,
                useLegacyUsage ? l.billed_tokens : n.billed_tokens,
                useLegacyUsage ? l.cost_usd : n.cost_usd,
                useLegacyUsage ? l.turns : n.turns,
                (Number(n.samples) || 0) + (Number(l.samples) || 0),
                Math.min(Number(n.first_seen_at) || Date.now(), Number(l.first_seen_at) || Date.now()),
                n.account_id,
                n.group_kind,
                n.window_kind,
                n.cycle_key
              );
              deleteLegacy.run(l.group_kind, l.window_kind, l.cycle_key);
            }
          }
          this.db.exec('COMMIT');
        } catch (err) {
          try { this.db.exec('ROLLBACK'); } catch {}
          throw err;
        }
      }
    } catch {}
  }

  _normalizeAccountFilter(accountId) {
    const s = String(accountId || '').trim().toLowerCase();
    return !s || s === 'all' ? '' : s;
  }

  recordAccount(accountId, label = '') {
    const id = this._normalizeAccountFilter(accountId);
    if (!id) return false;
    const now = Date.now();
    this._stmtUpsertAccount.run(id, String(label || id).trim(), now, now);
    return true;
  }

  listAccounts() {
    return this._stmtListAccounts.all().map((r) => {
      const id = String(r.id || '');
      const label = String(r.label || id);
      const shortLabel = label.includes('@') ? label.split('@')[0] : label;
      return {
        id,
        label,
        shortLabel,
        sessionCount: Number(r.session_count) || 0,
        totalCostUsd: Number(r.total_cost_usd) || 0,
        lastSeenAt: Number(r.last_seen_at) || 0,
      };
    });
  }

  /**
   * Upsert a single conversation's direct usage if its transcript or pricing changed.
   */
  upsertSessionUsage({
    conversationId,
    accountId = '',
    transcriptMtime,
    transcriptSize,
    pricingVersion,
    ownModelUsage,
    cavemanSavedTokens = 0,
    cavemanSavedUsd = 0,
    handoffSavedTokens = 0,
    handoffSavedUsd = 0,
    lastStepAt = null,
  }) {
    if (!conversationId || !ID_RE.test(conversationId)) return false;
    const mtime = Number(transcriptMtime) || 0;
    const size = Number(transcriptSize) || 0;
    const pVer = sigVersion(pricingVersion);
    const normAcct = this._normalizeAccountFilter(accountId);
    const now = Date.now();

    const existing = this._stmtGetSig.get(conversationId);
    if (
      existing &&
      existing.transcript_mtime === mtime &&
      existing.transcript_size === size &&
      existing.pricing_version === pVer
    ) {
      // Tag recently active untagged session with the active account
      if (!existing.account_id && normAcct && now - mtime < 15 * 60 * 1000) {
        this._stmtTagSessionAccount.run(normAcct, now, conversationId);
        return true;
      }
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
    const hoSavedTok = Math.max(0, Math.round(Number(handoffSavedTokens) || 0));
    const hoSavedUsd = Math.max(0, Number(handoffSavedUsd) || 0);

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this._stmtUpsertSession.run(
        conversationId,
        normAcct,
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
        hoSavedTok,
        hoSavedUsd,
        lastStepAt || null,
        now
      );
      this._stmtDeleteModels.run(conversationId);
      for (const m of models) {
        if (!m || !m.id || (Number(m.turns) || 0) <= 0) continue;
        const billingMode = m.billingMode === 'payg' ? 'payg' : 'quota';
        this._stmtInsertModel.run(
          conversationId,
          String(m.id),
          billingMode,
          String(m.label || m.id),
          Number(m.turns) || 0,
          Number(m.inputTokens) || 0,
          Number(m.cachedTokens) || 0,
          Number(m.outputTokens) || 0,
          Number(m.totalTokens) || 0,
          Number(m.costUsd) || 0,
          Number(m.inputCostUsd) || 0,
          Number(m.cachedCostUsd) || 0,
          Number(m.outputCostUsd) || 0,
          Math.max(0, Math.round(Number(m.cavemanSavedTokens) || 0)),
          Math.max(0, Number(m.cavemanSavedUsd) || 0),
          Math.max(0, Math.round(Number(m.handoffSavedTokens) || 0)),
          Math.max(0, Number(m.handoffSavedUsd) || 0)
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

  _buildPeriodSummary(row, modelRows, currency, periodDays = null, topConvRows = []) {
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
    const topConversations = (topConvRows || []).map((c) => ({
      id: c.id,
      turns: Number(c.turns) || 0,
      totalTokens: Number(c.total_tokens) || 0,
      costUsd: Number(c.cost_usd) || 0,
      primaryModel: c.primary_model || '',
      lastStepAt: c.last_step_at || (c.transcript_mtime ? new Date(c.transcript_mtime).toISOString() : ''),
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
      handoffSavedTokens: Number(row?.handoff_saved_tokens) || 0,
      handoffSavedUsd: Number(row?.handoff_saved_usd) || 0,
      cacheHitRatio,
      dailyAvgCostUsd: periodDays > 0 ? totalCostUsd / periodDays : null,
      byModel,
      topConversations,
    };
  }

  _getBillingUsageSummary(billingMode, currency = 'USD', accountId = 'all') {
    const mode = billingMode === 'payg' ? 'payg' : 'quota';
    const acct = this._normalizeAccountFilter(accountId);
    const allTime = this._buildPeriodSummary(
      this._stmtSummaryByMode.get(mode, acct, acct),
      this._stmtByModelByMode.all(mode, acct, acct),
      currency,
      null,
      this._stmtTopConvsByMode.all(mode, acct, acct)
    );

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const todayIso = new Date(todayStart).toISOString();
    const today = this._buildPeriodSummary(
      this._stmtSummaryByModeSince.get(mode, acct, acct, todayIso, todayStart),
      this._stmtByModelByModeSince.all(mode, acct, acct, todayIso, todayStart),
      currency,
      1,
      this._stmtTopConvsByModeSince.all(mode, acct, acct, todayIso, todayStart)
    );

    const cutoff7Ms = Date.now() - 7 * 86400 * 1000;
    const cutoff7Iso = new Date(cutoff7Ms).toISOString();
    const last7Days = this._buildPeriodSummary(
      this._stmtSummaryByModeSince.get(mode, acct, acct, cutoff7Iso, cutoff7Ms),
      this._stmtByModelByModeSince.all(mode, acct, acct, cutoff7Iso, cutoff7Ms),
      currency,
      7,
      this._stmtTopConvsByModeSince.all(mode, acct, acct, cutoff7Iso, cutoff7Ms)
    );

    const cutoffMs = Date.now() - 30 * 86400 * 1000;
    const cutoffIso = new Date(cutoffMs).toISOString();
    const last30Days = this._buildPeriodSummary(
      this._stmtSummaryByModeSince.get(mode, acct, acct, cutoffIso, cutoffMs),
      this._stmtByModelByModeSince.all(mode, acct, acct, cutoffIso, cutoffMs),
      currency,
      30,
      this._stmtTopConvsByModeSince.all(mode, acct, acct, cutoffIso, cutoffMs)
    );

    return {
      ...allTime,
      allTime,
      today,
      last7Days,
      last30Days,
    };
  }

  /**
   * Aggregate historical tokens and costs separately for Quota plan (`allTime`/`last30Days`)
   * and Pay-As-You-Go API (`payg.allTime`/`payg.last30Days`), optionally scoped to a single account.
   */
  getTotalUsageSummary(currency = 'USD', accountId = 'all') {
    const quota = this._getBillingUsageSummary('quota', currency, accountId);
    const payg = this._getBillingUsageSummary('payg', currency, accountId);
    return {
      ...quota,
      payg,
    };
  }

  _effectiveAccountFilter(accountId) {
    const acct = this._normalizeAccountFilter(accountId);
    if (!acct) return '';
    // When only a single account is known, include legacy untagged (account_id = '')
    // sessions so quota calibration and cycle totals don't drop pre-migration usage.
    try {
      if (this._stmtListAccounts.all().length <= 1) return '';
    } catch {}
    return acct;
  }

  getGroupCostSince(cutoffMs, groupKind = 'all', accountId = 'all') {
    const ms = Number(cutoffMs) || 0;
    const iso = new Date(ms).toISOString();
    const acct = this._effectiveAccountFilter(accountId);
    const stmt = groupKind === 'gemini'
      ? this._stmtGroupCostSinceGemini
      : groupKind === '3p'
        ? this._stmtGroupCostSince3p
        : this._stmtGroupCostSinceAll;
    const row = stmt.get(acct, acct, iso, ms);
    return Number(row?.cost_usd) || 0;
  }

  getGroupUsageBetween(startMs, endMs, groupKind = 'all', accountId = 'all') {
    const sMs = Number(startMs) || 0;
    const eMs = Number(endMs) || Date.now();
    const sIso = new Date(sMs).toISOString();
    const eIso = new Date(eMs).toISOString();
    const acct = this._effectiveAccountFilter(accountId);
    const stmt = groupKind === 'gemini'
      ? this._stmtGroupUsageBetweenGemini
      : groupKind === '3p'
        ? this._stmtGroupUsageBetween3p
        : this._stmtGroupUsageBetweenAll;
    const row = stmt.get(acct, acct, sIso, eIso, sMs, eMs) || {};
    const inputTokens = Number(row.input_tokens) || 0;
    const cachedTokens = Number(row.cached_tokens) || 0;
    const outputTokens = Number(row.output_tokens) || 0;
    const totalTokens = Number(row.total_tokens) || 0;
    const billedTokens = Math.round(inputTokens + cachedTokens * 0.1 + outputTokens * 6);
    return {
      turns: Number(row.turns) || 0,
      inputTokens,
      cachedTokens,
      outputTokens,
      totalTokens,
      billedTokens,
      costUsd: Number(row.cost_usd) || 0,
    };
  }

  /**
   * Persist live quota snapshots per account, model group, and quota cycle (weekly & 5h),
   * keyed by (account_id, group_kind, window_kind, cycle_key).
   */
  recordLiveQuotaSnapshot(liveQuota, accountId = '') {
    const groups = Array.isArray(liveQuota?.groups) ? liveQuota.groups : [];
    if (groups.length === 0) return 0;
    const acct = this._normalizeAccountFilter(accountId);
    const now = Date.now();
    let recorded = 0;

    for (const g of groups) {
      const groupName = String(g.name || '');
      const groupKind = /claude|gpt|3p/i.test(groupName) ? '3p' : 'gemini';
      for (const b of g.buckets || []) {
        const windowKind = b.window === 'weekly' ? 'weekly' : b.window === '5h' ? '5h' : null;
        if (!windowKind || !b.resetTime) continue;
        const rem = Number(b.remainingFraction);
        if (!Number.isFinite(rem) || rem < 0 || rem > 1) continue;
        const resetMs = Date.parse(b.resetTime);
        if (!Number.isFinite(resetMs)) continue;

        // Round resetMs slightly so minor timestamp jitter stays in the same cycle
        const bucketMs = windowKind === 'weekly' ? 3600 * 1000 : 10 * 60 * 1000;
        const snappedEndMs = Math.round(resetMs / bucketMs) * bucketMs;
        const windowMs = windowKind === 'weekly' ? 7 * 86400 * 1000 : 5 * 3600 * 1000;
        const cycleStartMs = snappedEndMs - windowMs;
        const cycleKey = new Date(snappedEndMs).toISOString().slice(0, 16) + 'Z';

        const usage = this.getGroupUsageBetween(
          cycleStartMs,
          Math.min(now + 60000, snappedEndMs),
          groupKind,
          acct || 'all'
        );
        const remainingPct = Number((rem * 100).toFixed(2));
        const usedPct = Number(((1 - rem) * 100).toFixed(2));

        // Skip idle 0% windows: before any usage occurs, resetTime slides forward
        // with the clock (now + windowMs), creating duplicate 0% rows.
        if (usedPct <= 0 && usage.totalTokens <= 0) continue;

        this._stmtUpsertQuotaCycle.run(
          acct,
          groupKind,
          windowKind,
          cycleKey,
          groupName,
          cycleStartMs,
          snappedEndMs,
          usedPct,
          remainingPct,
          usage.inputTokens,
          usage.cachedTokens,
          usage.outputTokens,
          usage.totalTokens,
          usage.billedTokens,
          usage.costUsd,
          usage.turns,
          now,
          now
        );
        this._recordQuotaDelta(acct, groupKind, windowKind, cycleKey, usedPct, now);
        recorded++;
      }
    }
    return recorded;
  }

  _snapshotGroupModelTotals(accountId, groupKind) {
    const effAcct = this._effectiveAccountFilter(accountId || 'all');
    const stmt = groupKind === '3p' ? this._stmtCumulativeModels3p : this._stmtCumulativeModelsGemini;
    const rows = stmt.all(effAcct, effAcct);
    const out = {};
    for (const r of rows) {
      out[r.model_id] = {
        label: r.model_label || r.model_id,
        turns: Number(r.turns) || 0,
        inputTokens: Number(r.input_tokens) || 0,
        cachedTokens: Number(r.cached_tokens) || 0,
        outputTokens: Number(r.output_tokens) || 0,
        totalTokens: Number(r.total_tokens) || 0,
        costUsd: Number(r.cost_usd) || 0,
      };
    }
    return out;
  }

  _recordQuotaDelta(acct, groupKind, windowKind, cycleKey, usedPct, now) {
    try {
      const currModels = this._snapshotGroupModelTotals(acct, groupKind);
      const currJson = JSON.stringify(currModels);
      const prev = this._stmtGetDeltaState.get(acct, groupKind, windowKind);

      if (!prev || prev.cycle_key !== cycleKey || usedPct < Number(prev.used_pct) - 0.5) {
        this._stmtUpsertDeltaState.run(acct, groupKind, windowKind, cycleKey, usedPct, now, currJson);
        return;
      }

      const prevPct = Number(prev.used_pct) || 0;
      const deltaPct = Number((usedPct - prevPct).toFixed(3));
      // Wait for an observable quota tick (>= 0.05%) before recording a delta
      if (deltaPct < 0.05) return;

      let prevModels = {};
      try {
        prevModels = JSON.parse(prev.models_json || '{}') || {};
      } catch {}

      const active = [];
      for (const [modelId, curr] of Object.entries(currModels)) {
        const p = prevModels[modelId] || {};
        const dTurns = Math.max(0, curr.turns - (Number(p.turns) || 0));
        const dIn = Math.max(0, curr.inputTokens - (Number(p.inputTokens) || 0));
        const dCache = Math.max(0, curr.cachedTokens - (Number(p.cachedTokens) || 0));
        const dOut = Math.max(0, curr.outputTokens - (Number(p.outputTokens) || 0));
        const dTok = Math.max(0, curr.totalTokens - (Number(p.totalTokens) || 0));
        const dCost = Math.max(0, curr.costUsd - (Number(p.costUsd) || 0));
        if (dTok <= 0 && dTurns <= 0) continue;
        active.push({
          modelId,
          modelLabel: curr.label || modelId,
          turns: dTurns,
          inputTokens: dIn,
          cachedTokens: dCache,
          outputTokens: dOut,
          totalTokens: dTok,
          costUsd: dCost,
        });
      }

      if (active.length > 0) {
        active.sort((a, b) => (b.costUsd - a.costUsd) || (b.totalTokens - a.totalTokens));
        const sumTurns = active.reduce((s, m) => s + m.turns, 0);
        const sumIn = active.reduce((s, m) => s + m.inputTokens, 0);
        const sumCache = active.reduce((s, m) => s + m.cachedTokens, 0);
        const sumOut = active.reduce((s, m) => s + m.outputTokens, 0);
        const sumTok = active.reduce((s, m) => s + m.totalTokens, 0);
        const sumCost = active.reduce((s, m) => s + m.costUsd, 0);
        const sumBilled = computeBilledTokens(sumIn, sumCache, sumOut);

        const hasOrch = active.some((m) => isOrchestratorModelId(m.modelId));
        const nonOrch = active.filter((m) => !isOrchestratorModelId(m.modelId));
        const top = active[0];
        const topShare = sumCost > 0 ? top.costUsd / sumCost : (sumTok > 0 ? top.totalTokens / sumTok : 0);

        let strategyKind = 'mixed';
        let isPure = 0;
        let comboKey = '';
        let comboLabel = '';

        if (hasOrch) {
          strategyKind = 'orchestrator';
          const nonOrchCost = nonOrch.reduce((s, m) => s + m.costUsd, 0);
          const exec = nonOrch[0] || null;
          isPure = nonOrch.length <= 1 || (exec && nonOrchCost > 0 && exec.costUsd / nonOrchCost >= 0.85) ? 1 : 0;
          comboKey = exec ? `combo:orch+${exec.modelId}` : 'combo:orch';
          comboLabel = exec ? `Orch + ${shortModelName(exec.modelLabel)}` : (top.modelLabel || 'Orchestrator');
        } else if (active.length === 1 || topShare >= 0.92) {
          strategyKind = 'single';
          isPure = 1;
        }

        this._stmtInsertQuotaDelta.run(
          acct,
          groupKind,
          windowKind,
          cycleKey,
          Number(prev.observed_at) || now,
          now,
          deltaPct,
          isPure,
          strategyKind,
          top.modelId,
          top.modelLabel,
          comboKey,
          comboLabel,
          sumTurns,
          sumIn,
          sumCache,
          sumOut,
          sumTok,
          sumBilled,
          sumCost,
          JSON.stringify(active.map((m) => ({
            id: m.modelId,
            label: m.modelLabel,
            turns: m.turns,
            totalTokens: m.totalTokens,
            costUsd: Number(m.costUsd.toFixed(6)),
          })))
        );
      }

      this._stmtUpsertDeltaState.run(acct, groupKind, windowKind, cycleKey, usedPct, now, currJson);
    } catch {
      // Never block live quota recording on delta capture errors
    }
  }

  _buildQuotaSeries(groupKind, windowKind, limit = 16, accountId = 'all') {
    const acct = this._normalizeAccountFilter(accountId);
    const rawRows = this._stmtGetQuotaCycles.all(acct, acct, groupKind, windowKind, limit);
    const pctDelta = (curr, prev) => {
      if (!Number.isFinite(curr) || !Number.isFinite(prev) || prev <= 0) return null;
      return Number((((curr - prev) / prev) * 100).toFixed(1));
    };
    const classifyTrend = (deltaPct) => {
      if (deltaPct == null) return 'insufficient';
      if (deltaPct <= -5) return 'down';
      if (deltaPct >= 5) return 'up';
      return 'same';
    };

    const cycles = rawRows.map((r) => {
      const usedPct = Number(r.used_pct) || 0;
      const totalTokens = Number(r.total_tokens) || 0;
      const billedTokens = Number(r.billed_tokens) || 0;
      const costUsd = Number(r.cost_usd) || 0;
      const lowSample = usedPct < 5;
      const hasRate = usedPct >= 0.5 && totalTokens > 0;
      const tokensPerPct = hasRate ? Math.round(totalTokens / usedPct) : null;
      const billedPerPct = hasRate && billedTokens > 0 ? Math.round(billedTokens / usedPct) : null;
      const usdPerPct = usedPct >= 0.5 && costUsd > 0 ? Number((costUsd / usedPct).toFixed(4)) : null;
      const estFullTokens = tokensPerPct != null ? Math.round(tokensPerPct * 100) : null;
      const estFullUsd = usdPerPct != null ? Number((usdPerPct * 100).toFixed(2)) : null;
      return {
        accountId: r.account_id || '',
        cycleKey: r.cycle_key,
        groupName: r.group_name || (groupKind === 'gemini' ? 'Gemini' : 'Claude/GPT'),
        cycleStartMs: Number(r.cycle_start_ms) || 0,
        cycleEndMs: Number(r.cycle_end_ms) || 0,
        usedPct,
        remainingPct: Number(r.remaining_pct) || 0,
        inputTokens: Number(r.input_tokens) || 0,
        cachedTokens: Number(r.cached_tokens) || 0,
        outputTokens: Number(r.output_tokens) || 0,
        totalTokens,
        billedTokens,
        costUsd,
        turns: Number(r.turns) || 0,
        samples: Number(r.samples) || 1,
        lowSample,
        tokensPerPct,
        billedPerPct,
        usdPerPct,
        estFullTokens,
        estFullUsd,
        deltaTokensPct: null,
        deltaUsdPct: null,
        updatedAt: Number(r.updated_at) || 0,
      };
    });

    // Compute cycle-over-cycle deltas against the nearest prior valid (non-lowSample) cycle
    for (let i = 0; i < cycles.length; i++) {
      const curr = cycles[i];
      if (curr.tokensPerPct == null) continue;
      for (let j = i + 1; j < cycles.length; j++) {
        const prev = cycles[j];
        if (!prev.lowSample && prev.tokensPerPct != null) {
          curr.deltaTokensPct = pctDelta(curr.tokensPerPct, prev.tokensPerPct);
          curr.deltaUsdPct = pctDelta(curr.estFullUsd, prev.estFullUsd);
          break;
        }
      }
    }

    const current = cycles[0] || null;
    const priorValid = cycles.slice(1).filter((c) => !c.lowSample && c.tokensPerPct != null);
    const avg = (arr) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null);

    const baselineAvgTokensPerPct = priorValid.length > 0
      ? Math.round(avg(priorValid.map((c) => c.tokensPerPct)))
      : null;
    const baselineAvgBilledPerPct = priorValid.length > 0
      ? Math.round(avg(priorValid.map((c) => c.billedPerPct).filter((v) => v != null)))
      : null;
    const priorValidUsd = priorValid.map((c) => c.estFullUsd).filter((v) => v != null);
    const baselineAvgEstFullUsd = priorValidUsd.length > 0
      ? Number(avg(priorValidUsd).toFixed(2))
      : null;

    const vsBaselineTokensPct = current && baselineAvgTokensPerPct
      ? pctDelta(current.tokensPerPct, baselineAvgTokensPerPct)
      : null;
    const vsBaselineBilledPct = current && baselineAvgBilledPerPct
      ? pctDelta(current.billedPerPct, baselineAvgBilledPerPct)
      : null;
    const vsBaselineUsdPct = current && baselineAvgEstFullUsd
      ? pctDelta(current.estFullUsd, baselineAvgEstFullUsd)
      : null;

    return {
      groupKind,
      windowKind,
      current,
      cycles,
      baselineCount: priorValid.length,
      baselineAvgTokensPerPct,
      baselineAvgBilledPerPct,
      baselineAvgEstFullUsd,
      vsBaselineTokensPct,
      vsBaselineBilledPct,
      vsBaselineUsdPct,
      trend: classifyTrend(vsBaselineTokensPct),
      usdTrend: classifyTrend(vsBaselineUsdPct),
    };
  }

  getQuotaEfficiencyHistory(limitPerSeries = 16, accountId = 'all') {
    return {
      gemini: {
        weekly: this._buildQuotaSeries('gemini', 'weekly', limitPerSeries, accountId),
        '5h': this._buildQuotaSeries('gemini', '5h', limitPerSeries, accountId),
      },
      '3p': {
        weekly: this._buildQuotaSeries('3p', 'weekly', limitPerSeries, accountId),
        '5h': this._buildQuotaSeries('3p', '5h', limitPerSeries, accountId),
      },
    };
  }

  _getPoolUsdPerPct(accountId = 'all') {
    const qh = this.getQuotaEfficiencyHistory(12, accountId);
    const pick = (series) => {
      if (!series) return null;
      if (series.current && !series.current.lowSample && series.current.usdPerPct != null && series.current.usdPerPct > 0) {
        return series.current.usdPerPct;
      }
      if (series.baselineAvgEstFullUsd != null && series.baselineAvgEstFullUsd > 0) {
        return Number((series.baselineAvgEstFullUsd / 100).toFixed(4));
      }
      if (series.current && series.current.usdPerPct != null && series.current.usdPerPct > 0) {
        return series.current.usdPerPct;
      }
      return null;
    };
    return {
      gemini: {
        '5h': pick(qh.gemini['5h']),
        weekly: pick(qh.gemini.weekly),
      },
      '3p': {
        '5h': pick(qh['3p']['5h']),
        weekly: pick(qh['3p'].weekly),
      },
    };
  }

  _buildComparisonPeriod(billingMode, accountId, cutoffMs, windowKind, poolRates) {
    const mode = billingMode === 'payg' ? 'payg' : 'quota';
    const acct = this._normalizeAccountFilter(accountId);
    const rows = cutoffMs > 0
      ? this._stmtSessionModelsSince.all(mode, acct, acct, new Date(cutoffMs).toISOString(), cutoffMs)
      : this._stmtSessionModelsAll.all(mode, acct, acct);

    // Group rows by conversation to classify Single vs Orchestrator vs Multi-model sessions
    const convMap = new Map();
    for (const r of rows) {
      let arr = convMap.get(r.conversation_id);
      if (!arr) {
        arr = [];
        convMap.set(r.conversation_id, arr);
      }
      arr.push({
        modelId: r.model_id,
        modelLabel: r.model_label || r.model_id,
        turns: Number(r.turns) || 0,
        inputTokens: Number(r.input_tokens) || 0,
        cachedTokens: Number(r.cached_tokens) || 0,
        outputTokens: Number(r.output_tokens) || 0,
        totalTokens: Number(r.total_tokens) || 0,
        costUsd: Number(r.cost_usd) || 0,
      });
    }

    const makeBucket = (key, label, kind = 'model', groupKind = 'gemini') => ({
      key,
      label,
      kind,
      groupKind,
      sessions: 0,
      turns: 0,
      inputTokens: 0,
      cachedTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      billedTokens: 0,
      costUsd: 0,
      exactDeltaPct: 0,
      exactTokens: 0,
      exactBilled: 0,
      exactSamples: 0,
    });

    const strategyBuckets = new Map();
    const modelBuckets = new Map();
    const comboBuckets = new Map();

    const addUsage = (bucket, u, incSession = false) => {
      if (incSession) bucket.sessions += 1;
      bucket.turns += u.turns;
      bucket.inputTokens += u.inputTokens;
      bucket.cachedTokens += u.cachedTokens;
      bucket.outputTokens += u.outputTokens;
      bucket.totalTokens += u.totalTokens;
      bucket.billedTokens += computeBilledTokens(u.inputTokens, u.cachedTokens, u.outputTokens);
      bucket.costUsd += u.costUsd;
    };

    for (const models of convMap.values()) {
      const hasOrch = models.some((m) => isOrchestratorModelId(m.modelId));
      const nonOrch = models.filter((m) => !isOrchestratorModelId(m.modelId));
      const convTotals = {
        turns: 0,
        inputTokens: 0,
        cachedTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        costUsd: 0,
      };
      let cost3p = 0;
      let costGem = 0;
      for (const m of models) {
        convTotals.turns += m.turns;
        convTotals.inputTokens += m.inputTokens;
        convTotals.cachedTokens += m.cachedTokens;
        convTotals.outputTokens += m.outputTokens;
        convTotals.totalTokens += m.totalTokens;
        convTotals.costUsd += m.costUsd;
        if (is3pModelId(m.modelId)) cost3p += m.costUsd;
        else costGem += m.costUsd;

        // Per-model bucket
        let mb = modelBuckets.get(m.modelId);
        if (!mb) {
          mb = makeBucket(m.modelId, m.modelLabel, 'model', is3pModelId(m.modelId) ? '3p' : 'gemini');
          modelBuckets.set(m.modelId, mb);
        }
        addUsage(mb, m, true);
      }

      const dominantGroup = cost3p > costGem ? '3p' : 'gemini';
      const stratKey = hasOrch ? 'orchestrator' : models.length >= 2 ? 'multi' : 'single';
      let sb = strategyBuckets.get(stratKey);
      if (!sb) {
        sb = makeBucket(stratKey, stratKey, 'strategy', dominantGroup);
        strategyBuckets.set(stratKey, sb);
      }
      addUsage(sb, convTotals, true);

      // Track Orchestrator + Executor combo as a directly comparable row
      if (hasOrch && nonOrch.length > 0) {
        nonOrch.sort((a, b) => (b.costUsd - a.costUsd) || (b.totalTokens - a.totalTokens));
        const exec = nonOrch[0];
        const comboKey = `combo:orch+${exec.modelId}`;
        const comboLabel = `Orch + ${shortModelName(exec.modelLabel)}`;
        let cb = comboBuckets.get(comboKey);
        if (!cb) {
          cb = makeBucket(comboKey, comboLabel, 'combo', is3pModelId(exec.modelId) ? '3p' : 'gemini');
          comboBuckets.set(comboKey, cb);
        }
        addUsage(cb, convTotals, true);
      }
    }

    // Merge real exact quota_deltas (for quota billing only)
    let totalDeltaSamples = 0;
    let pureDeltaSamples = 0;
    if (mode === 'quota') {
      const deltas = this._stmtGetQuotaDeltas.all(acct, acct, windowKind, cutoffMs);
      totalDeltaSamples = deltas.length;
      for (const d of deltas) {
        if (!d.is_pure) continue;
        pureDeltaSamples += 1;
        const dPct = Number(d.delta_pct) || 0;
        const dTok = Number(d.total_tokens) || 0;
        const dBilled = Number(d.billed_tokens) || 0;
        if (dPct <= 0 || dTok <= 0) continue;

        const sb = strategyBuckets.get(d.strategy_kind);
        if (sb) {
          sb.exactDeltaPct += dPct;
          sb.exactTokens += dTok;
          sb.exactBilled += dBilled;
          sb.exactSamples += 1;
        }
        if (d.strategy_kind === 'single' && d.primary_model_id) {
          const mb = modelBuckets.get(d.primary_model_id);
          if (mb) {
            mb.exactDeltaPct += dPct;
            mb.exactTokens += dTok;
            mb.exactBilled += dBilled;
            mb.exactSamples += 1;
          }
        } else if (d.strategy_kind === 'orchestrator' && d.combo_key) {
          const cb = comboBuckets.get(d.combo_key);
          if (cb) {
            cb.exactDeltaPct += dPct;
            cb.exactTokens += dTok;
            cb.exactBilled += dBilled;
            cb.exactSamples += 1;
          }
        }
      }
    }

    const finalize = (b) => {
      const promptTokens = b.inputTokens + b.cachedTokens;
      const cacheHitRatio = promptTokens > 0
        ? Number(((b.cachedTokens / promptTokens) * 100).toFixed(1))
        : 0;
      const turns = b.turns;
      const sessions = b.sessions;
      const costPerTurn = turns > 0 ? b.costUsd / turns : 0;
      const costPerSession = sessions > 0 ? b.costUsd / sessions : 0;
      const outPerTurn = turns > 0 ? Math.round(b.outputTokens / turns) : 0;
      const uncachedInPerTurn = turns > 0 ? Math.round(b.inputTokens / turns) : 0;
      const turnsPerSession = sessions > 0 ? Number((turns / sessions).toFixed(1)) : 0;

      const usdPer1Pct = mode === 'quota' ? (poolRates?.[b.groupKind]?.[windowKind] || null) : null;
      const estQuotaPct = usdPer1Pct && usdPer1Pct > 0 && b.costUsd > 0
        ? Number((b.costUsd / usdPer1Pct).toFixed(2))
        : null;
      const estTokensPerPct = estQuotaPct && estQuotaPct > 0
        ? Math.round(b.totalTokens / estQuotaPct)
        : null;
      const estBilledPerPct = estQuotaPct && estQuotaPct > 0
        ? Math.round(b.billedTokens / estQuotaPct)
        : null;

      const hasExact = b.exactSamples > 0 && b.exactDeltaPct >= 0.25 && b.exactTokens > 0;
      const exactTokensPerPct = hasExact ? Math.round(b.exactTokens / b.exactDeltaPct) : null;
      const exactBilledPerPct = hasExact ? Math.round(b.exactBilled / b.exactDeltaPct) : null;

      return {
        key: b.key,
        label: b.label,
        kind: b.kind,
        groupKind: b.groupKind,
        sessions,
        turns,
        turnsPerSession,
        inputTokens: b.inputTokens,
        cachedTokens: b.cachedTokens,
        outputTokens: b.outputTokens,
        totalTokens: b.totalTokens,
        billedTokens: b.billedTokens,
        costUsd: Number(b.costUsd.toFixed(6)),
        cacheHitRatio,
        costPerTurn: Number(costPerTurn.toFixed(6)),
        costPerSession: Number(costPerSession.toFixed(6)),
        outPerTurn,
        uncachedInPerTurn,
        estQuotaPct,
        estTokensPerPct,
        estBilledPerPct,
        exactTokensPerPct,
        exactBilledPerPct,
        exactSamples: b.exactSamples,
        exactDeltaPct: Number(b.exactDeltaPct.toFixed(2)),
        rateSource: hasExact ? 'exact' : estTokensPerPct != null ? 'calibrated' : 'plan',
      };
    };

    const stratOrder = { single: 0, orchestrator: 1, multi: 2 };
    const strategies = [...strategyBuckets.values()]
      .filter((b) => b.turns > 0)
      .map(finalize)
      .sort((a, b) => (stratOrder[a.key] ?? 9) - (stratOrder[b.key] ?? 9));

    const models = [...comboBuckets.values(), ...modelBuckets.values()]
      .filter((b) => b.turns > 0)
      .map(finalize)
      .sort((a, b) => (b.costUsd - a.costUsd) || (b.totalTokens - a.totalTokens));

    return {
      windowKind,
      strategies,
      models,
      deltaSummary: {
        totalSamples: totalDeltaSamples,
        pureSamples: pureDeltaSamples,
        windowKind,
      },
    };
  }

  getEfficiencyComparison(accountId = 'all', billingMode = 'quota') {
    const poolRates = this._getPoolUsdPerPct(accountId);
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const cutoff7Ms = Date.now() - 7 * 86400 * 1000;
    const cutoff30Ms = Date.now() - 30 * 86400 * 1000;

    return {
      poolRates,
      today: this._buildComparisonPeriod(billingMode, accountId, todayStart, '5h', poolRates),
      last7Days: this._buildComparisonPeriod(billingMode, accountId, cutoff7Ms, 'weekly', poolRates),
      last30Days: this._buildComparisonPeriod(billingMode, accountId, cutoff30Ms, 'weekly', poolRates),
      allTime: this._buildComparisonPeriod(billingMode, accountId, 0, 'weekly', poolRates),
    };
  }

  close() {
    try {
      this.db.close();
    } catch {}
  }
}
