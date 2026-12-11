/**
 * ANSI/Unicode Terminal Renderer for AGY Context TUI.
 *
 * Feature parity with the GUI sidecar panel:
 * - Summary hero (% used, used/limit, model badge, session cost & compaction pills)
 * - Stacked Bar view AND 10x10 Grid view
 * - Live Antigravity account quota (`5h left` / `Weekly left` meters + reset times)
 * - 4 KPI cards (Cache hit, Context left, Efficiency, Cache saved)
 * - Guidance tips + per-conversation Guidance History
 * - Category breakdown (12 categories + expandable agentResponses/toolCalls sub-rows + deferred chips)
 * - All 10 drill-down sections:
 *   [1] Agent & model usage
 *   [2] Total cost (This conv / 30 days / All time + by-model)
 *   [3] Caveman savings
 *   [4] Tool calls
 *   [5] MCP tools (servers + nested schemas)
 *   [6] Rules & memory
 *   [7] Skills
 *   [8] Agents & subagents
 *   [9] Artifacts
 *   [0] Context growth (sparkline + turn bars)
 */

import {
  CATEGORIES,
  fmtLimit,
  fmtPct,
  fmtResetShort,
  fmtTok,
  fmtUsd,
  fmtUsdSigned,
  quotaTone,
} from './metrics.mjs';

const ANSI_RE = /\x1b\[[0-9;]*m/g;
const SPARK_CHARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

export function createStyler(enabled) {
  const wrap = (open, close = '\x1b[0m') => (s) => (enabled ? `${open}${s}${close}` : String(s));
  return {
    enabled,
    bold: wrap('\x1b[1m'),
    dim: wrap('\x1b[2m'),
    italic: wrap('\x1b[3m'),
    inverse: wrap('\x1b[7m'),
    fg256: (code, s) => (enabled ? `\x1b[38;5;${code}m${s}\x1b[0m` : String(s)),
    bg256: (code, s) => (enabled ? `\x1b[48;5;${code}m${s}\x1b[0m` : String(s)),
    tone: (tone, s) => {
      if (!enabled) return String(s);
      const code = tone === 'good' ? 78 : tone === 'warn' ? 214 : tone === 'bad' ? 203 : 250;
      return `\x1b[38;5;${code}m${s}\x1b[0m`;
    },
    cyan: wrap('\x1b[38;5;81m'),
    blue: wrap('\x1b[38;5;39m'),
    green: wrap('\x1b[38;5;78m'),
    yellow: wrap('\x1b[38;5;214m'),
    red: wrap('\x1b[38;5;203m'),
    magenta: wrap('\x1b[38;5;177m'),
    gray: wrap('\x1b[38;5;244m'),
    white: wrap('\x1b[38;5;255m'),
  };
}

export function stripAnsi(str) {
  return String(str ?? '').replace(ANSI_RE, '');
}

export function visibleLen(str) {
  return stripAnsi(str).length;
}

export function truncateVisible(str, maxWidth) {
  const s = String(str ?? '');
  if (maxWidth <= 0) return '';
  if (visibleLen(s) <= maxWidth) return s;
  // Strip ANSI when truncating to avoid broken escape sequences
  const plain = stripAnsi(s);
  if (maxWidth <= 1) return plain.slice(0, maxWidth);
  return `${plain.slice(0, maxWidth - 1)}…`;
}

export function padRight(str, width) {
  const len = visibleLen(str);
  if (len >= width) return str;
  return str + ' '.repeat(width - len);
}

export function padLeft(str, width) {
  const len = visibleLen(str);
  if (len >= width) return str;
  return ' '.repeat(width - len) + str;
}

function rowSplit(left, right, width) {
  const rLen = visibleLen(right);
  const availLeft = Math.max(4, width - rLen - 1);
  const l = visibleLen(left) > availLeft ? truncateVisible(left, availLeft) : left;
  const gap = Math.max(1, width - visibleLen(l) - rLen);
  return `${l}${' '.repeat(gap)}${right}`;
}

function hr(width, S, label = '') {
  if (!label) return S.gray('─'.repeat(Math.max(10, width)));
  const clean = ` ${label} `;
  const rem = Math.max(2, width - visibleLen(clean) - 2);
  return `${S.gray('──')}${clean}${S.gray('─'.repeat(rem))}`;
}

function progressBar(pct, width, tone, S) {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  const filled = Math.round((clamped / 100) * width);
  const empty = Math.max(0, width - filled);
  return S.tone(tone, '█'.repeat(filled)) + S.gray('░'.repeat(empty));
}

function renderStackedBar(snap, width, S) {
  const limit = snap.contextLimit || 1048576;
  const denom = Math.max(limit, snap.usedTokens, 1);
  const barW = Math.max(20, width);
  const activeCats = CATEGORIES.filter((c) => (snap.categories[c.key] || 0) > 0);
  let out = '';
  let usedCols = 0;

  for (const c of activeCats) {
    const val = snap.categories[c.key] || 0;
    const cols = Math.min(barW - usedCols, Math.max(1, Math.round((val / denom) * barW)));
    if (cols <= 0) continue;
    out += S.fg256(c.ansi, '█'.repeat(cols));
    usedCols += cols;
    if (usedCols >= barW) break;
  }
  if (usedCols < barW) {
    out += S.gray('░'.repeat(barW - usedCols));
  }
  return out;
}

function renderCellGrid(snap, S) {
  const limit = snap.contextLimit || 1048576;
  const denom = Math.max(limit, snap.usedTokens, 1);
  const activeCats = CATEGORIES.filter((c) => (snap.categories[c.key] || 0) > 0);
  const cells = [];

  for (const c of activeCats) {
    const val = snap.categories[c.key] || 0;
    const count = Math.round((val / denom) * 100);
    for (let i = 0; i < count && cells.length < 100; i++) {
      cells.push(S.fg256(c.ansi, '■'));
    }
  }
  while (cells.length < 100) {
    cells.push(S.gray('·'));
  }

  // Render as 5 rows x 20 cols (compact 100-cell proportional grid)
  const lines = [];
  for (let row = 0; row < 5; row++) {
    const slice = cells.slice(row * 20, row * 20 + 20);
    lines.push(`  ${slice.join(' ')}`);
  }
  return lines;
}

function renderLiveQuotaSection(snap, width, S) {
  const lq = snap?.liveQuota;
  const groups = Array.isArray(lq?.groups) ? lq.groups : [];
  if (groups.length === 0) return [];

  const fetchedLabel = lq.fetchedAt
    ? new Date(lq.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';
  const lines = [
    hr(width, S, `${S.green('●')} ${S.bold('Live Quota')}${fetchedLabel ? S.gray(` · ${fetchedLabel}`) : ''}`),
  ];

  const barW = width >= 72 ? 16 : 10;
  for (const g of groups) {
    const buckets = Array.isArray(g.buckets) ? g.buckets : [];
    const b5h = buckets.find((b) => b.window === '5h');
    const bW = buckets.find((b) => b.window === 'weekly');
    const shortName = g.name.replace(/\s+models?$/i, '');
    const parts = [];

    if (b5h) {
      const pct = Math.max(0, Math.min(100, Number(b5h.remainingPct) || 0));
      const tone = quotaTone(pct);
      const reset = fmtResetShort(b5h.resetTime);
      parts.push(
        `5h ${progressBar(pct, barW, tone, S)} ${S.tone(tone, padLeft(`${pct.toFixed(0)}%`, 4))}` +
        (reset && width >= 88 ? S.gray(` (${reset})`) : '')
      );
    }
    if (bW) {
      const pct = Math.max(0, Math.min(100, Number(bW.remainingPct) || 0));
      const tone = quotaTone(pct);
      parts.push(
        `wk ${progressBar(pct, barW, tone, S)} ${S.tone(tone, padLeft(`${pct.toFixed(0)}%`, 4))}`
      );
    }
    if (parts.length > 0) {
      const nameCol = padRight(truncateVisible(shortName, 18), 18);
      lines.push(`  ${S.bold(nameCol)} ${parts.join('  ')}`);
    }
  }
  return lines;
}

function renderKpiSection(snap, width, S) {
  const cache = snap.cache || {};
  const usedPct = Number(snap.usedPercent) || 0;
  const eff = snap.efficiency;
  const limitLabel = fmtLimit(snap.contextLimit || 1048576);

  const cacheTone = eff.effHit >= 75 ? 'good' : eff.effHit >= 50 ? 'warn' : 'bad';
  const headroomTone = usedPct >= 85 ? 'bad' : usedPct >= 70 ? 'warn' : 'good';
  const cacheSub = eff.hasSessionCache
    ? `${eff.effHit}% sess · ${fmtTok(cache.cachedTokens || 0)}`
    : cache.lastPromptTokens > 0
      ? `${fmtTok(cache.cachedTokens || 0)} cached`
      : 'turn 1 pending';

  const estTurnsLeft =
    snap.plannerTurnCount > 0 && (snap.categories?.sinceLastCache || 0) > 0
      ? Math.max(0, Math.floor((snap.freeTokens || 0) / Math.max(1500, snap.categories.sinceLastCache)))
      : null;
  const headroomSub =
    estTurnsLeft !== null && estTurnsLeft < 99
      ? `of ${limitLabel} · ~${estTurnsLeft}t`
      : `of ${limitLabel} limit`;

  const savedSub =
    snap.cost?.totalUsd > 0 ? `vs ${fmtUsd(snap.cost.totalUsd)} spent` : 'prompt cache';

  const cards = [
    { label: 'Cache hit', val: `${eff.lastHit}%`, sub: cacheSub, tone: cacheTone },
    { label: 'Context left', val: fmtTok(snap.freeTokens), sub: headroomSub, tone: headroomTone },
    { label: 'Efficiency', val: `${eff.score}/100`, sub: eff.scoreLabel, tone: eff.scoreTone },
    { label: 'Cache saved', val: fmtUsd(eff.cacheSavedUsd), sub: savedSub, tone: 'good' },
  ];

  if (width >= 76) {
    const colW = Math.floor((width - 6) / 4);
    const l1 = cards.map((c) => padRight(S.gray(truncateVisible(c.label, colW)), colW)).join('  ');
    const l2 = cards.map((c) => padRight(S.bold(S.tone(c.tone, truncateVisible(c.val, colW))), colW)).join('  ');
    const l3 = cards.map((c) => padRight(S.gray(truncateVisible(c.sub, colW)), colW)).join('  ');
    return [`  ${l1}`, `  ${l2}`, `  ${l3}`];
  }

  // 2x2 grid for narrower terminals
  const colW = Math.max(20, Math.floor((width - 4) / 2));
  const out = [];
  for (let i = 0; i < 4; i += 2) {
    const a = cards[i];
    const b = cards[i + 1];
    out.push(`  ${padRight(S.gray(a.label), colW)}  ${S.gray(b.label)}`);
    out.push(
      `  ${padRight(`${S.bold(S.tone(a.tone, a.val))} ${S.gray(a.sub)}`, colW)}  ` +
      `${S.bold(S.tone(b.tone, b.val))} ${S.gray(b.sub)}`
    );
  }
  return out;
}

function renderGuidanceSection(snap, width, S, showHistory) {
  const eff = snap.efficiency;
  const history = snap.guidanceHistory || [];
  if (!eff?.tips?.length && history.length === 0) return [];

  const lines = [];
  const primaryTone = eff.tips[0]?.tone || 'good';
  const histTag = history.length > 0 ? S.gray(` [h] History · ${history.length}`) : '';
  lines.push(hr(width, S, `${S.tone(primaryTone, '◆')} ${S.bold('Guidance')}${histTag}`));

  for (const tip of eff.tips || []) {
    const icon = tip.tone === 'bad' ? '✖' : tip.tone === 'warn' ? '▲' : '✔';
    lines.push(`  ${S.tone(tip.tone, `${icon} ${S.bold(tip.title)}`)}`);
    if (tip.detail) {
      lines.push(`    ${S.gray(truncateVisible(tip.detail, Math.max(20, width - 4)))}`);
    }
  }

  if (showHistory && history.length > 0) {
    lines.push(`  ${S.dim('Recent history:')}`);
    for (const h of [...history].reverse().slice(0, 12)) {
      const t = h.at ? new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      const right = S.gray(`${h.step ? `s${h.step}` : ''}${h.step && t ? ' · ' : ''}${t}`);
      const left = `    ${S.tone(h.tone || 'good', '•')} ${h.title}`;
      lines.push(rowSplit(left, right, width));
    }
  }
  return lines;
}

function renderCategoriesSection(snap, width, S, expandInline) {
  const limit = snap.contextLimit || 1048576;
  const cats = snap.categories || {};
  const lines = [
    hr(width, S, `${S.bold('Token Breakdown')}${S.gray(` [e] ${expandInline ? 'collapse' : 'expand'} sub-rows`)}`),
  ];

  const sortedCats = CATEGORIES
    .map((c, idx) => ({ c, val: cats[c.key] || 0, idx }))
    .filter(({ c, val }) => val > 0 || c.always)
    .sort((a, b) => (b.val - a.val) || (a.idx - b.idx));

  for (const { c, val } of sortedCats) {
    const swatch = S.fg256(c.ansi, '■');
    const expMark = c.expandGroup ? (expandInline ? S.gray(' ▾') : S.gray(' ▸')) : '';
    const left = `  ${swatch} ${c.label}${expMark}`;
    const right = `${S.bold(padLeft(fmtTok(val), 7))}  ${S.gray(padLeft(fmtPct(val, limit), 6))}`;
    lines.push(rowSplit(left, right, width));

    if (expandInline && c.key === 'agentResponses') {
      const subRows = [
        { label: 'Replies', val: cats.agentReplies || 0 },
        { label: 'Thinking / reasoning', val: cats.agentThinking || 0 },
      ].sort((a, b) => b.val - a.val);
      for (const sub of subRows) {
        lines.push(
          rowSplit(
            `    ${S.fg256(c.ansi, '└')} ${S.gray(sub.label)}`,
            `${padLeft(fmtTok(sub.val), 7)}  ${S.gray(padLeft(fmtPct(sub.val, limit), 6))}`,
            width
          )
        );
      }
    }
    if (expandInline && c.key === 'toolCalls') {
      const subRows = [
        { label: 'Tool outputs', val: cats.toolCallOutputs || 0 },
        { label: 'Tool arguments', val: cats.toolCallArgs || 0 },
      ].sort((a, b) => b.val - a.val);
      for (const sub of subRows) {
        lines.push(
          rowSplit(
            `    ${S.fg256(c.ansi, '└')} ${S.gray(sub.label)}`,
            `${padLeft(fmtTok(sub.val), 7)}  ${S.gray(padLeft(fmtPct(sub.val, limit), 6))}`,
            width
          )
        );
      }
    }
  }

  // Footer chips
  const chips = [
    `${S.yellow('•')} Uncached ${S.bold(fmtTok(cats.sinceLastCache))}`,
    `${S.gray('•')} Free ${S.bold(fmtTok(snap.freeTokens))} (${fmtPct(snap.freeTokens, limit)})`,
  ];
  if (cats.mcpDeferred > 0) chips.push(`${S.magenta('•')} MCP def ${S.bold(fmtTok(cats.mcpDeferred))}`);
  if (cats.skillsDeferred > 0) chips.push(`${S.green('•')} Skills def ${S.bold(fmtTok(cats.skillsDeferred))}`);
  if (cats.rulesDeferred > 0) chips.push(`${S.yellow('•')} Rules def ${S.bold(fmtTok(cats.rulesDeferred))}`);
  lines.push(`  ${chips.join('   ')}`);

  return lines;
}

function sectionHeader(keyNum, title, badge, isOpen, width, S) {
  const arrow = isOpen ? '▾' : '▸';
  const left = `${S.cyan(`[${keyNum}]`)} ${arrow} ${S.bold(title)}`;
  return rowSplit(left, badge, width);
}

function renderDrillDownSections(snap, width, S, state) {
  const d = snap.details || {};
  const open = state.openSections;
  const lines = [];

  // [1] Agent & model usage
  const modelUsage = d.modelUsage || [];
  if (modelUsage.length > 0) {
    const isOpen = open.has('1');
    const totalTurns = modelUsage.reduce((acc, m) => acc + (m.turns || 0), 0);
    const sessionCost = Number(snap.cost?.totalUsd) || modelUsage.reduce((acc, m) => acc + (m.costUsd || 0), 0);
    const badge = `${modelUsage.length} ${modelUsage.length === 1 ? 'model' : 'models'} · ${totalTurns}t · ${S.green(fmtUsd(sessionCost))}`;
    lines.push(sectionHeader('1', 'Agent & model usage', badge, isOpen, width, S));
    if (isOpen) {
      const barW = Math.min(24, Math.max(10, Math.floor(width / 4)));
      for (const m of modelUsage) {
        const pct = Math.min(100, Math.max(0, Number(m.tokenPercent) || 0));
        const subTag = m.subagentTurns > 0 ? S.gray(` [${m.subagentTurns} sub]`) : '';
        const paygTag = m.billingMode === 'payg' ? S.cyan(' [API]') : '';
        const left = `  ${S.bold(m.label)}${paygTag} ${S.gray(`(${m.turns}t)`)}${subTag}`;
        const right = `${fmtTok(m.totalTokens)} (${pct}%)  ${S.green(fmtUsd(m.costUsd))}`;
        lines.push(rowSplit(left, right, width));
        const bar = progressBar(pct, barW, 'good', S);
        const subDetail = S.gray(`in ${fmtTok(m.inputTokens)} · cache ${fmtTok(m.cachedTokens)} · out ${fmtTok(m.outputTokens)}`);
        lines.push(`    ${bar}  ${subDetail}`);
      }
    }
  }

  // [2] Total cost (Quota plan vs API PAYG · This conv / 30 days / All time)
  const tc = snap.totalCost;
  const paygTc = tc?.payg || null;
  const activeBilling = state.costBilling === 'quota' || state.costBilling === 'payg'
    ? state.costBilling
    : (snap.billing?.latestMode === 'payg' ? 'payg' : 'quota');
  const isPayg = activeBilling === 'payg';
  const quotaSessionSum = snap.sessionQuotaCostSummary || snap.sessionCostSummary;
  const paygSessionSum = snap.sessionPaygCostSummary || { totalTurns: 0, totalTokens: 0, totalCostUsd: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, inputCostUsd: 0, cachedCostUsd: 0, outputCostUsd: 0, byModel: [] };
  const sessionSum = isPayg ? paygSessionSum : quotaSessionSum;

  const hasAny =
    (quotaSessionSum && (quotaSessionSum.totalTokens > 0 || quotaSessionSum.totalTurns > 0)) ||
    (paygSessionSum && (paygSessionSum.totalTokens > 0 || paygSessionSum.totalTurns > 0)) ||
    (tc && (tc.sessionCount > 0 || tc.totalTokens > 0)) ||
    (paygTc && (paygTc.sessionCount > 0 || paygTc.totalTokens > 0));

  if (hasAny) {
    const isOpen = open.has('2');
    const sourceTc = isPayg ? paygTc : tc;
    const allTime = sourceTc?.allTime || sourceTc || sessionSum;
    const last30 = sourceTc?.last30Days || null;
    const activeRange =
      state.costRange === 'all' ? 'all' : state.costRange === '30d' && last30 ? '30d' : 'session';
    const active = activeRange === 'all' ? allTime : activeRange === '30d' ? last30 : sessionSum;

    const modeTag = isPayg ? S.cyan('API') : S.gray('Quota');
    const badge = last30
      ? `${modeTag} · Conv ${S.green(fmtUsd(sessionSum.totalCostUsd))} · 30d ${S.green(fmtUsd(last30.totalCostUsd))}`
      : `${modeTag} · Conv ${S.green(fmtUsd(sessionSum.totalCostUsd))} · All ${S.green(fmtUsd(allTime.totalCostUsd))}`;
    lines.push(sectionHeader('2', 'Total cost', badge, isOpen, width, S));

    if (isOpen) {
      const tab = (activeVal, id, label) =>
        activeVal === id
          ? (S.enabled ? S.inverse(` ${label} `) : `[${label}]`)
          : S.gray(` ${label} `);
      const paygAllUsd = Number(paygTc?.totalCostUsd) || paygSessionSum.totalCostUsd || 0;
      const paygLbl = paygAllUsd > 0 ? `API (PAYG) ${fmtUsd(paygAllUsd)}` : 'API (PAYG)';
      lines.push(`  Source [b]: ${tab(activeBilling, 'quota', 'Quota plan')} ${tab(activeBilling, 'payg', paygLbl)}`);
      lines.push(`  Period [p]: ${tab(activeRange, 'session', 'This conv')} ${tab(activeRange, '30d', '30 days')} ${tab(activeRange, 'all', 'All time')}`);

      const periodPrompt = (active.inputTokens || 0) + (active.cachedTokens || 0);
      const cachePct = typeof active.cacheHitRatio === 'number'
        ? active.cacheHitRatio
        : periodPrompt > 0
          ? Number(((active.cachedTokens / periodPrompt) * 100).toFixed(1))
          : 0;
      const metaParts = [];
      if (activeRange !== 'session') metaParts.push(`${active.sessionCount}s`);
      metaParts.push(`${active.totalTurns}t`, `${cachePct}% cache`);
      if (activeRange === '30d') metaParts.push(`${fmtUsd((active.totalCostUsd || 0) / 30)}/d`);

      lines.push(rowSplit(`  ${S.bold(S.green(fmtUsd(active.totalCostUsd)))}`, S.gray(metaParts.join(' · ')), width));
      lines.push(
        rowSplit(
          `  ${S.gray('Tokens')}`,
          `${fmtTok(active.totalTokens)} (${fmtTok(active.inputTokens)} in · ${fmtTok(active.cachedTokens)} cache · ${fmtTok(active.outputTokens)} out)`,
          width
        )
      );
      lines.push(
        rowSplit(
          `  ${S.gray('Breakdown')}`,
          `in ${fmtUsd(active.inputCostUsd)} · cache ${fmtUsd(active.cachedCostUsd)} · out ${fmtUsd(active.outputCostUsd)}`,
          width
        )
      );
      if ((active.cavemanSavedUsd || 0) > 0 || (active.cavemanSavedTokens || 0) > 0) {
        lines.push(
          rowSplit(
            `  ${S.gray('Caveman savings')} ${S.yellow(`~${fmtTok(active.cavemanSavedTokens || 0)} tok`)}`,
            S.yellow(`~${fmtUsd(active.cavemanSavedUsd || 0)}`),
            width
          )
        );
      }
      if (active.byModel?.length) {
        const pLabel = activeRange === 'session' ? 'this conv' : activeRange === '30d' ? 'last 30 days' : 'all time';
        lines.push(`  ${S.dim(`By model (${pLabel}):`)}`);
        for (const m of active.byModel) {
          lines.push(
            rowSplit(
              `    ${m.label} ${S.gray(`(${m.turns}t)`)}`,
              `${fmtTok(m.totalTokens)}  ${S.green(fmtUsd(m.costUsd))}`,
              width
            )
          );
        }
      }
    }
  }

  // [3] Caveman savings
  const cm = snap.caveman;
  if (cm && (cm.installed || cm.active)) {
    const isOpen = open.has('3');
    const usd = snap.cavemanUsd || { grossSavedUsd: 0, overheadUsd: 0, netSavedUsd: 0, outRatePer1M: 0 };
    const badge = cm.active
      ? `~${fmtTok(cm.grossSavedTokens)} saved${usd.grossSavedUsd > 0 ? ` · ${S.green(`~${fmtUsd(usd.grossSavedUsd)}`)}` : ''}`
      : S.gray('off');
    lines.push(sectionHeader('3', 'Caveman savings', badge, isOpen, width, S));
    if (isOpen) {
      const netSign = cm.netSavedTokens >= 0 ? '+' : '-';
      const netAbs = Math.abs(cm.netSavedTokens || 0);
      const hasRate = usd.outRatePer1M > 0;
      lines.push(
        rowSplit(
          `  Mode: ${S.bold(cm.mode)}${cm.globalRuleActive ? S.gray(' (always-on)') : ''}`,
          `${cm.ratePct}% prose target`,
          width
        )
      );
      lines.push(
        rowSplit(
          `  Active replies`,
          `${cm.activeReplies} (${fmtTok(cm.activeProseTokens)} prose · ${fmtTok(cm.activeCodeTokens)} code)`,
          width
        )
      );
      lines.push(
        rowSplit(
          `  Est. output saved (gross)`,
          `~${fmtTok(cm.grossSavedTokens)} (${cm.effectiveReductionPct}%)${usd.grossSavedUsd > 0 ? ` · ${S.green(`~${fmtUsd(usd.grossSavedUsd)}`)}` : ''}`,
          width
        )
      );
      lines.push(
        rowSplit(
          `  Caveman overhead (rule + skills)`,
          `${fmtTok(cm.overheadTokens)} (${fmtTok(cm.ruleTokens)} + ${fmtTok(cm.skillsIndexTokens)})${hasRate && usd.overheadUsd > 0 ? ` · ${fmtUsd(usd.overheadUsd)}` : ''}`,
          width
        )
      );
      lines.push(
        rowSplit(
          `  Est. net savings`,
          `${S.tone(cm.netSavedTokens >= 0 ? 'good' : 'warn', `${netSign}${fmtTok(netAbs)}`)}${hasRate ? ` · ${S.tone(usd.netSavedUsd >= 0 ? 'good' : 'warn', fmtUsdSigned(usd.netSavedUsd))}` : ''} ${S.gray(`vs ${fmtTok(cm.estimatedBaselineTokens)}`)}`,
          width
        )
      );
    }
  }

  // [4] Tool calls
  const toolsCount = d.totalToolCalls || d.heavyToolCalls?.length || 0;
  if (toolsCount > 0) {
    const isOpen = open.has('4');
    lines.push(sectionHeader('4', 'Tool calls', `${toolsCount}`, isOpen, width, S));
    if (isOpen) {
      for (const t of (d.heavyToolCalls || []).slice(0, 15)) {
        lines.push(rowSplit(`  ${t.label} ${S.gray(`(step ${t.stepIndex})`)}`, S.bold(fmtTok(t.tokens)), width));
      }
    }
  }

  // [5] MCP tools
  if (d.mcpServers?.length > 0) {
    const isOpen = open.has('5');
    lines.push(sectionHeader('5', 'MCP tools', `${d.totalMcpTools} tools · ${d.mcpServers.length} srv`, isOpen, width, S));
    if (isOpen) {
      for (const srv of d.mcpServers) {
        const st = srv.disabled ? S.yellow('disabled') : S.gray(`${srv.toolCount} tools`);
        lines.push(rowSplit(`  ${S.bold(srv.name)} ${st}`, `${fmtTok(srv.deferredTokens + srv.loadedTokens)} def`, width));
        for (const t of (srv.tools || []).slice(0, 8)) {
          const ld = t.loaded ? S.green(' [loaded]') : '';
          lines.push(rowSplit(`    ${t.name}${ld}`, S.gray(fmtTok(t.tokens)), width));
        }
        if ((srv.tools?.length || 0) > 8) {
          lines.push(`    ${S.gray(`… +${srv.tools.length - 8} more tools`)}`);
        }
      }
    }
  }

  // [6] Rules & memory
  if (d.rules?.length > 0) {
    const isOpen = open.has('6');
    lines.push(sectionHeader('6', 'Rules & memory', `${d.rules.length}`, isOpen, width, S));
    if (isOpen) {
      for (const r of d.rules) {
        const active = r.loaded ? S.green(' [active]') : '';
        lines.push(rowSplit(`  ${r.label} ${S.gray(`[${r.scope}]`)}${active}`, fmtTok(r.tokens), width));
      }
    }
  }

  // [7] Skills
  if (d.skills?.length > 0) {
    const isOpen = open.has('7');
    lines.push(sectionHeader('7', 'Skills', `${d.skills.length}`, isOpen, width, S));
    if (isOpen) {
      const sorted = [...d.skills].sort(
        (a, b) => Number(b.loaded) - Number(a.loaded) || b.bodyTokens - a.bodyTokens
      );
      for (const sk of sorted.slice(0, 20)) {
        const ld = sk.loaded ? S.green(' [loaded]') : '';
        const tokLabel = sk.loaded
          ? `${fmtTok(sk.indexTokens)} idx · ${fmtTok(sk.bodyTokens)} read`
          : `${fmtTok(sk.indexTokens)} idx · ${fmtTok(sk.bodyTokens)} def`;
        lines.push(rowSplit(`  ${sk.name} ${S.gray(`[${sk.scope}]`)}${ld}`, S.gray(tokLabel), width));
      }
      if (sorted.length > 20) {
        lines.push(`  ${S.gray(`… +${sorted.length - 20} more skills`)}`);
      }
    }
  }

  // [8] Agents & subagents
  const agentsTotal = (d.spawnedSubagents?.length || 0) + (d.customAgents?.length || 0);
  if (agentsTotal > 0) {
    const isOpen = open.has('8');
    lines.push(sectionHeader('8', 'Agents & subagents', `${agentsTotal}`, isOpen, width, S));
    if (isOpen) {
      for (const sub of d.spawnedSubagents || []) {
        const stats = sub.stats ? `${sub.stats.steps} steps · ${fmtTok(sub.stats.promptTokens)}` : 'spawned';
        const mLabel = sub.stats?.modelLabel || (sub.model && sub.model !== 'inherit' ? sub.model : '');
        lines.push(
          rowSplit(
            `  ${S.bold(sub.role || sub.typeName)} ${S.green(`[${sub.typeName}]`)}${mLabel ? S.gray(` ${mLabel}`) : ''}`,
            stats,
            width
          )
        );
      }
      for (const ag of d.customAgents || []) {
        lines.push(rowSplit(`  ${ag.name} ${S.gray(`[${ag.scope}]`)}`, fmtTok(ag.tokens), width));
      }
    }
  }

  // [9] Artifacts
  if (d.artifacts?.length > 0) {
    const isOpen = open.has('9');
    lines.push(sectionHeader('9', 'Artifacts', `${d.artifacts.length}`, isOpen, width, S));
    if (isOpen) {
      for (const a of d.artifacts) {
        lines.push(rowSplit(`  ${a.name}`, fmtTok(a.tokens), width));
      }
    }
  }

  // [0] Context growth
  const turns = d.turnsHistory || [];
  if (turns.length > 0) {
    const isOpen = open.has('0');
    lines.push(sectionHeader('0', 'Context growth', `${turns.length} ${turns.length === 1 ? 'turn' : 'turns'}`, isOpen, width, S));
    if (isOpen) {
      const maxPrompt = Math.max(1, ...turns.map((t) => t.promptTokens));
      const spark = turns
        .slice(-Math.max(10, Math.min(60, width - 6)))
        .map((t) => {
          const idx = Math.min(SPARK_CHARS.length - 1, Math.floor((t.promptTokens / maxPrompt) * (SPARK_CHARS.length - 1)));
          return t.compacted ? S.magenta(SPARK_CHARS[idx]) : S.blue(SPARK_CHARS[idx]);
        })
        .join('');
      lines.push(`  ${spark}  ${S.gray(`peak ${fmtTok(maxPrompt)}`)}`);

      const barW = Math.min(28, Math.max(10, width - 32));
      for (const t of [...turns].reverse().slice(0, 12)) {
        const pct = Math.min(100, (t.promptTokens / maxPrompt) * 100);
        const filled = Math.max(1, Math.round((pct / 100) * barW));
        const bar = (t.compacted ? S.magenta('█'.repeat(filled)) : S.blue('█'.repeat(filled))) + S.gray('░'.repeat(Math.max(0, barW - filled)));
        const tag = t.compacted ? S.magenta(' · compacted') : '';
        lines.push(`  ${S.gray(padRight(`step ${t.stepIndex}`, 8))} ${bar} ${fmtTok(t.promptTokens)}${tag}`);
      }
    }
  }

  return lines;
}

/**
 * Render the complete dashboard as an array of terminal lines.
 */
export function renderFullLines(snap, options = {}) {
  const width = Math.max(52, Math.min(120, options.width || 84));
  const S = createStyler(options.color !== false);
  const state = {
    viewMode: options.viewMode === 'grid' ? 'grid' : 'bar',
    costRange: options.costRange || 'session',
    expandInline: Boolean(options.expandInline),
    showHistory: Boolean(options.showHistory),
    openSections: options.openSections instanceof Set ? options.openSections : new Set(['1']),
  };

  if (!snap || !snap.found) {
    return [
      hr(width, S, S.bold('AGY Context TUI')),
      '',
      `  ${S.yellow('No recorded turns found for this conversation.')}`,
      `  ${S.gray('Send a message in Antigravity CLI/App or pass --conv <id> / --list.')}`,
      '',
    ];
  }

  const lines = [];
  const srcBadge = snap.source === 'cli' ? S.cyan('[CLI]') : S.magenta('[APP]');
  const convShort = String(snap.conversationId || '').slice(0, 8);
  const modelName = snap.model?.label || snap.model?.id || 'Active model';
  const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // Header
  lines.push(
    rowSplit(
      `${S.bold('AGY Context')} ${srcBadge} ${S.gray(convShort)} · ${S.white(modelName)}`,
      S.gray(nowStr),
      width
    )
  );
  lines.push(hr(width, S));

  // Summary Hero
  const usedTone = snap.usedPercent >= 85 ? 'bad' : snap.usedPercent >= 70 ? 'warn' : 'good';
  const rawMax = Number(snap.modelMaxTokens || 0);
  const rawNote = rawMax > (snap.contextLimit || 0) ? S.gray(` (max ${fmtLimit(rawMax)})`) : '';
  const viewTag = S.gray(`[v] ${state.viewMode === 'grid' ? '10x10 Grid' : 'Bar'}`);
  lines.push(
    rowSplit(
      `${S.bold(S.tone(usedTone, `${snap.usedPercent}% used`))}  ${S.bold(fmtTok(snap.usedTokens))} ${S.gray('/')} ${fmtLimit(snap.contextLimit)}${rawNote}`,
      viewTag,
      width
    )
  );

  // Bar or 10x10 Grid
  if (state.viewMode === 'grid') {
    lines.push(...renderCellGrid(snap, S));
  } else {
    lines.push(renderStackedBar(snap, width, S));
  }

  // Meta pills (Session cost & Compactions)
  const metaPills = [];
  const billing = snap.billing || {};
  if ((billing.paygCostUsd || 0) > 0) {
    metaPills.push(S.cyan(`API (PAYG) · ${fmtUsd(billing.paygCostUsd)}`));
  }
  if ((billing.quotaCostUsd || 0) > 0) {
    metaPills.push(S.green(`Quota · ${fmtUsd(billing.quotaCostUsd)}`));
  } else if (!(billing.paygCostUsd > 0)) {
    const sessionCost =
      Number(snap.cost?.totalUsd) ||
      (snap.details?.modelUsage || []).reduce((acc, m) => acc + (Number(m.costUsd) || 0), 0);
    if (sessionCost > 0) metaPills.push(`${S.green(`Session · ${fmtUsd(sessionCost)}`)}`);
  }
  const cpCount = snap.compaction?.count || 0;
  if (cpCount > 0) {
    metaPills.push(
      S.magenta(`${cpCount} ${cpCount === 1 ? 'compaction' : 'compactions'} · ${fmtTok(snap.compaction.totalSavedTokens)} saved`)
    );
  }
  if (metaPills.length > 0) {
    lines.push(`  ${metaPills.join('   ')}`);
  }

  // Live Quota
  const lqLines = renderLiveQuotaSection(snap, width, S);
  if (lqLines.length > 0) {
    lines.push('', ...lqLines);
  }

  // 4 KPI Cards
  lines.push('', hr(width, S, S.bold('Efficiency & Cache')), ...renderKpiSection(snap, width, S));

  // Guidance + History
  const gLines = renderGuidanceSection(snap, width, S, state.showHistory);
  if (gLines.length > 0) {
    lines.push('', ...gLines);
  }

  // Category Breakdown
  lines.push('', ...renderCategoriesSection(snap, width, S, state.expandInline));

  // Drill-down sections
  const ddLines = renderDrillDownSections(snap, width, S, state);
  if (ddLines.length > 0) {
    lines.push('', hr(width, S, `${S.bold('Details')} ${S.gray('[1-9,0] toggle · [a] all')}`), ...ddLines);
  }

  return lines;
}

/**
 * Compact report ideal for `/context-tui` inline skill output in `agy` chat.
 */
export function renderCompactLines(snap, options = {}) {
  const width = Math.max(52, Math.min(96, options.width || 78));
  const S = createStyler(options.color !== false);

  if (!snap || !snap.found) {
    return ['No recorded turns found for this conversation.'];
  }

  const eff = snap.efficiency;
  const usedTone = snap.usedPercent >= 85 ? 'bad' : snap.usedPercent >= 70 ? 'warn' : 'good';
  const srcBadge = snap.source === 'cli' ? '[CLI]' : '[APP]';
  const modelName = snap.model?.label || snap.model?.id || 'Active model';
  const sessionCost =
    Number(snap.cost?.totalUsd) ||
    (snap.details?.modelUsage || []).reduce((acc, m) => acc + (Number(m.costUsd) || 0), 0);

  const lines = [
    rowSplit(
      `${S.bold('AGY Context')} ${S.cyan(srcBadge)} ${S.gray(String(snap.conversationId).slice(0, 8))} · ${modelName}`,
      S.green(`Session ${fmtUsd(sessionCost)}`),
      width
    ),
    rowSplit(
      `${S.bold(S.tone(usedTone, `${snap.usedPercent}% used`))} (${fmtTok(snap.usedTokens)} / ${fmtLimit(snap.contextLimit)})`,
      `Cache ${S.bold(`${eff.lastHit}%`)} · Eff ${S.tone(eff.scoreTone, `${eff.score}/100`)} · Saved ${S.green(fmtUsd(eff.cacheSavedUsd))}`,
      width
    ),
    renderStackedBar(snap, width, S),
  ];

  // Top 5 non-zero categories
  const topCats = CATEGORIES
    .map((c) => ({ ...c, val: snap.categories?.[c.key] || 0 }))
    .filter((c) => c.val > 0)
    .sort((a, b) => b.val - a.val)
    .slice(0, 6);
  if (topCats.length > 0) {
    const parts = topCats.map((c) => `${S.fg256(c.ansi, '■')} ${c.label}: ${fmtTok(c.val)} (${fmtPct(c.val, snap.contextLimit)})`);
    lines.push(`  ${parts.slice(0, 3).join('  ·  ')}`);
    if (parts.length > 3) lines.push(`  ${parts.slice(3).join('  ·  ')}`);
  }

  // Live quota one-liner
  const groups = snap.liveQuota?.groups || [];
  if (groups.length > 0) {
    const qParts = groups.map((g) => {
      const name = g.name.replace(/\s+models?$/i, '');
      const b5h = g.buckets?.find((b) => b.window === '5h');
      const bW = g.buckets?.find((b) => b.window === 'weekly');
      const segs = [];
      if (b5h) segs.push(`5h:${Number(b5h.remainingPct || 0).toFixed(0)}%`);
      if (bW) segs.push(`wk:${Number(bW.remainingPct || 0).toFixed(0)}%`);
      return `${name} (${segs.join(' ')})`;
    });
    lines.push(`  ${S.green('●')} Live quota: ${qParts.join('  |  ')}`);
  }

  // 30d & All-time summary
  const tc = snap.totalCost;
  if (tc && tc.sessionCount > 0) {
    const d30 = tc.last30Days;
    const cm = snap.caveman?.active ? ` · Caveman ~${fmtTok(snap.caveman.grossSavedTokens)} saved` : '';
    lines.push(
      `  History: 30d ${S.green(fmtUsd(d30?.totalCostUsd || 0))} (${d30?.sessionCount || 0}s) · All ${S.green(fmtUsd(tc.totalCostUsd))} (${tc.sessionCount}s)${cm}`
    );
  }

  // Primary guidance tip
  if (eff.tips?.[0]) {
    const t = eff.tips[0];
    lines.push(`  ${S.tone(t.tone, `◆ ${t.title}`)} — ${S.gray(t.detail)}`);
  }

  return lines;
}

/**
 * Multi-line (2-line) rich status bar output for `~/.gemini/antigravity-cli/settings.json` `statusLine`.
 * Embedded directly inside the `agy` CLI TUI at the bottom bar.
 */
export function renderStatusLine(snap, options = {}) {
  const S = createStyler(options.color !== false);
  if (!snap || !snap.found) return S.gray('Ctx: idle');

  const eff = snap.efficiency;
  const usedTone = snap.usedPercent >= 85 ? 'bad' : snap.usedPercent >= 70 ? 'warn' : 'good';
  const sessionCost =
    Number(snap.cost?.totalUsd) ||
    (snap.details?.modelUsage || []).reduce((acc, m) => acc + (Number(m.costUsd) || 0), 0);

  // Line 1: Mini stacked bar + context % + cache hit/saved + efficiency + cost (conv + 30d)
  const miniBar = progressBar(snap.usedPercent, 10, usedTone, S);
  const savedStr = eff.cacheSavedUsd >= 0.005 ? S.green(` (+${fmtUsd(eff.cacheSavedUsd)})`) : '';
  const d30Cost = Number(snap.totalCost?.last30Days?.totalCostUsd || 0);
  const costStr =
    d30Cost > 0
      ? `${S.green(fmtUsd(sessionCost))} ${S.gray(`(30d ${fmtUsd(d30Cost)})`)}`
      : S.green(fmtUsd(sessionCost));

  const line1Parts = [
    `${S.tone(usedTone, `Ctx ${snap.usedPercent}%`)} ${miniBar} ${S.gray(`${fmtTok(snap.usedTokens)}/${fmtLimit(snap.contextLimit)}`)}`,
    `Cache ${S.bold(`${eff.lastHit}%`)}${savedStr}`,
    `Eff ${S.tone(eff.scoreTone, `${eff.score}`)}`,
    costStr,
  ];
  const line1 = line1Parts.join(S.gray(' · '));

  if (options.singleLine) return line1;

  // Line 2: Live quotas (all groups: 5h + wk) + Caveman savings + top 3 categories
  const line2Parts = [];

  const groups = snap.liveQuota?.groups || [];
  if (groups.length > 0) {
    const qSegs = groups.map((g) => {
      const shortName = String(g.name || '')
        .replace(/Claude and GPT models?/i, 'Claude/GPT')
        .replace(/Claude and GPT/i, 'Claude/GPT')
        .replace(/\s+models?$/i, '')
        .trim();
      const b5h = g.buckets?.find((b) => b.window === '5h');
      const bW = g.buckets?.find((b) => b.window === 'weekly');
      const bits = [];
      if (b5h && b5h.remainingPct != null) {
        const p = Number(b5h.remainingPct);
        bits.push(`5h ${S.tone(quotaTone(p), `${p.toFixed(0)}%`)}`);
      }
      if (bW && bW.remainingPct != null) {
        const p = Number(bW.remainingPct);
        bits.push(`wk ${S.tone(quotaTone(p), `${p.toFixed(0)}%`)}`);
      }
      return `${S.bold(shortName)} ${bits.join(' ')}`;
    });
    line2Parts.push(`${S.green('●')} ${qSegs.join(S.gray(' | '))}`);
  }

  if (snap.caveman?.active && snap.caveman.grossSavedTokens > 0) {
    line2Parts.push(S.cyan(`Caveman ~${fmtTok(snap.caveman.grossSavedTokens)}`));
  }

  const catShorts = [
    ['systemPrompt', 'Sys'],
    ['systemTools', 'Tools'],
    ['toolCalls', 'Calls'],
    ['skills', 'Skills'],
    ['messages', 'Msgs'],
    ['agentResponses', 'Agent'],
    ['mcpTools', 'MCP'],
    ['rulesMemory', 'Rules'],
  ];
  const topCats = catShorts
    .map(([k, label]) => ({ label, v: Number(snap.categories?.[k] || 0) }))
    .filter((c) => c.v > 0)
    .sort((a, b) => b.v - a.v)
    .slice(0, 3)
    .map((c) => `${S.gray(c.label)} ${fmtTok(c.v)}`);
  if (topCats.length > 0) {
    line2Parts.push(topCats.join(' '));
  }

  return line2Parts.length > 0 ? `${line1}\n${line2Parts.join(S.gray(' · '))}` : line1;
}

/**
 * Render conversation picker overlay for interactive mode (`c` key).
 */
export function renderConversationPicker(conversations, selectedIdx, currentConvId, width, S) {
  const lines = [
    hr(width, S, S.bold('Switch Conversation  [↑/↓] select · [Enter] open · [Esc] cancel')),
    '',
  ];
  conversations.forEach((c, idx) => {
    const isSel = idx === selectedIdx;
    const isCur = c.id === currentConvId;
    const src = c.source === 'cli' ? S.cyan('[CLI]') : S.magenta('[APP]');
    const time = new Date(c.mtime).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    const marker = isSel ? S.cyan('▸') : ' ';
    const curTag = isCur ? S.green(' (active)') : '';
    const left = `  ${marker} ${src} ${c.id.slice(0, 12)}${curTag}`;
    const right = S.gray(`${fmtTok(Math.round(c.size / 4))} est · ${time}`);
    const row = rowSplit(left, right, width);
    lines.push(isSel ? S.inverse(stripAnsi(row)) : row);
  });
  return lines;
}
