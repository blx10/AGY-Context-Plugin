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
  computeBurnEta,
  fmtCycleDate,
  fmtLimit,
  fmtPct,
  fmtQuotaPct,
  fmtResetCountdown,
  fmtResetShort,
  fmtSignedPct,
  fmtTok,
  fmtUsd,
  fmtUsdSigned,
  getActivePlan,
  quotaTone,
} from './metrics.mjs';

const ANSI_RE = /\x1b\[[0-9;]*m/g;
const SPARK_CHARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

const I18N = {
  en: {
    liveQuota: 'Live Quota',
    effCache: 'Efficiency & Cache',
    guidance: 'Guidance',
    history: 'History',
    recentHistory: 'Recent history:',
    breakdown: 'Token Breakdown',
    expand: 'expand',
    collapse: 'collapse',
    subRows: 'sub-rows',
    details: 'Details',
    secModels: 'Agent & model usage',
    secCost: 'Total cost',
    secCaveman: 'Caveman savings',
    secHandoff: 'Handoff savings',
    secTools: 'Tool calls',
    secMcp: 'MCP tools',
    secRules: 'Rules & memory',
    secSkills: 'Skills',
    secAgents: 'Agents & subagents',
    secArtifacts: 'Artifacts',
    secGrowth: 'Context growth',
    kpiCache: 'Cache hit',
    kpiLeft: 'Context left',
    kpiEff: 'Efficiency',
    kpiSaved: 'Cache saved',
    allAccounts: 'All',
    periodSession: 'Conv',
    periodToday: 'Today',
    period7d: '7d',
    period30d: '30d',
    periodAll: 'All',
    quotaPlan: 'Quota plan',
    paygApi: 'API (PAYG)',
    topConvs: 'Top costly conversations',
    byModel: 'By model',
    qhTitle: 'Quota Efficiency',
    qhWin7d: '7d',
    qhWeekly: 'Weekly',
    qh5h: '5-hour',
    qhCurrCycle: 'Curr cycle',
    qhEstFull: 'Est. 100%',
    qhAvg: 'avg',
    qhActive: 'now',
    qhLow: 'low sample',
    qhDown: 'less tok/1%',
    qhUp: 'more tok/1%',
    qhSame: 'on par',
    qhGathering: 'gathering data',
    qhEmpty: 'No quota history yet (records automatically on live quota checks).',
    burnPrefix: '~',
    noTurns: 'No recorded turns found for this conversation.',
    noTurnsHint: 'Send a message in Antigravity CLI/App or pass --conv <id> / --list.',
    cmpTitle: 'Efficiency Compare',
    cmpModels: 'Models',
    cmpModes: 'Modes',
    cmpRaw: 'Tok/1%',
    cmpBilled: 'Billed/1%',
    cmpRawPayg: 'Tok/$',
    cmpBilledPayg: 'Billed/$',
    cmpSingle: 'Single Model',
    cmpOrch: 'Orchestrator',
    cmpMulti: 'Multi-Model',
    cmpExact: 'exact',
    cmpEmpty: 'No model data to compare for this period.',
  },
  tr: {
    liveQuota: 'Canlı Kota',
    effCache: 'Verimlilik & Önbellek',
    guidance: 'Öneriler',
    history: 'Geçmiş',
    recentHistory: 'Son geçmiş:',
    breakdown: 'Token Dağılımı',
    expand: 'aç',
    collapse: 'kapat',
    subRows: 'alt satırlar',
    details: 'Detaylar',
    secModels: 'Ajan & model kullanımı',
    secCost: 'Toplam maliyet',
    secCaveman: 'Caveman tasarrufu',
    secHandoff: 'Handoff tasarrufu',
    secTools: 'Araç çağrıları',
    secMcp: 'MCP araçları',
    secRules: 'Kurallar & hafıza',
    secSkills: 'Yetenekler',
    secAgents: 'Ajanlar & alt ajanlar',
    secArtifacts: 'Çıktılar',
    secGrowth: 'Bağlam büyümesi',
    kpiCache: 'Önbellek',
    kpiLeft: 'Boş alan',
    kpiEff: 'Verim',
    kpiSaved: 'Önbellek tasarruf',
    allAccounts: 'Tümü',
    periodSession: 'Konuşma',
    periodToday: 'Bugün',
    period7d: '7g',
    period30d: '30g',
    periodAll: 'Tümü',
    quotaPlan: 'Kota planı',
    paygApi: 'API (PAYG)',
    topConvs: 'En maliyetli konuşmalar',
    byModel: 'Modele göre',
    qhTitle: 'Kota Verimi',
    qhWin7d: '7g',
    qhWeekly: 'Haftalık',
    qh5h: '5 saatlik',
    qhCurrCycle: 'Aktif döngü',
    qhEstFull: 'Tahm. %100',
    qhAvg: 'ort',
    qhActive: 'aktif',
    qhLow: 'az veri',
    qhDown: 'az tok/%1',
    qhUp: 'fazla tok/%1',
    qhSame: 'normal',
    qhGathering: 'veri toplanıyor',
    qhEmpty: 'Henüz kota geçmişi yok (canlı kota yenilendikçe otomatik kaydedilir).',
    burnPrefix: '~',
    noTurns: 'Bu konuşma için kayıtlı tur bulunamadı.',
    noTurnsHint: 'Antigravity CLI/App içinde mesaj gönderin veya --conv <id> / --list kullanın.',
    cmpTitle: 'Verim Kıyaslama',
    cmpModels: 'Model',
    cmpModes: 'Mod',
    cmpRaw: 'Tok/1%',
    cmpBilled: 'Ağır./1%',
    cmpRawPayg: 'Tok/$',
    cmpBilledPayg: 'Ağır./$',
    cmpSingle: 'Tek Model',
    cmpOrch: 'Orchestrator',
    cmpMulti: 'Çoklu Model',
    cmpExact: 'gerçek',
    cmpEmpty: 'Bu dönem için kıyaslanacak model verisi yok.',
  },
};

function makeT(lang) {
  const dict = I18N[lang] || I18N.en;
  return (k) => dict[k] ?? I18N.en[k] ?? k;
}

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

function renderLiveQuotaSection(snap, width, S, state, t) {
  const lq = snap?.liveQuota;
  const groups = Array.isArray(lq?.groups) ? lq.groups : [];
  const isPaygActive = snap?.billing?.latestMode === 'payg';
  const lang = state?.lang || 'en';
  const wkLbl = t('qhWin7d');

  if (groups.length === 0) {
    if (!isPaygActive) return [];
    const paygSessionUsd = Number(snap?.billing?.paygCostUsd) || 0;
    const paygTotal30d = Number(snap?.totalCost?.payg?.last30Days?.totalCostUsd) || 0;
    return [
      hr(width, S, `${S.cyan('●')} ${S.bold('API · PAYG')}`),
      `  ${S.cyan('PAYG')} ${S.gray(`${t('periodSession')} ${fmtUsd(paygSessionUsd)} · ${t('period30d')} ${fmtUsd(paygTotal30d)}`)}`,
    ];
  }

  const fetchedLabel = lq.fetchedAt
    ? new Date(lq.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';
  const plan = getActivePlan(snap, state?.planMode, state?.customWeeklyUsd);
  const planBadge = S.gray(` · ${plan.label} (${plan.tag})`);
  const lines = [
    hr(width, S, `${S.green('●')} ${S.bold(t('liveQuota'))}${planBadge}${fetchedLabel ? S.gray(` · ${fetchedLabel}`) : ''}`),
  ];

  const barW = width >= 82 ? 14 : 10;
  for (const g of groups) {
    const buckets = Array.isArray(g.buckets) ? g.buckets : [];
    const b5h = buckets.find((b) => b.window === '5h');
    const bW = buckets.find((b) => b.window === 'weekly');
    const shortName = g.name.replace(/\s+models?$/i, '').replace(/\s+and\s+/i, '/');
    const parts = [];
    const metaParts = [];

    if (b5h) {
      const pct = Math.max(0, Math.min(100, Number(b5h.remainingPct) || 0));
      const tone = quotaTone(pct);
      const cd = fmtResetCountdown(b5h.resetTime, lang);
      parts.push(`5h ${progressBar(pct, barW, tone, S)} ${S.tone(tone, padLeft(`${pct.toFixed(0)}%`, 4))}`);
      metaParts.push(`5h ${cd}`);
    }
    if (bW) {
      const pct = Math.max(0, Math.min(100, Number(bW.remainingPct) || 0));
      const tone = quotaTone(pct);
      const cd = fmtResetCountdown(bW.resetTime, lang);
      parts.push(`${wkLbl} ${progressBar(pct, barW, tone, S)} ${S.tone(tone, padLeft(`${pct.toFixed(0)}%`, 4))}`);
      metaParts.push(`${wkLbl} ${cd}`);
    }

    const eta5 = computeBurnEta(b5h, '5h', lang);
    const etaW = computeBurnEta(bW, 'weekly', lang);
    const burnWarn = eta5?.willDeplete
      ? S.yellow(` ⚠ ${t('burnPrefix')}${eta5.label} (5h)`)
      : etaW?.willDeplete
        ? S.yellow(` ⚠ ${t('burnPrefix')}${etaW.label} (${wkLbl})`)
        : '';

    if (parts.length > 0) {
      const nameCol = padRight(truncateVisible(shortName, 14), 14);
      lines.push(`  ${S.bold(nameCol)} ${parts.join('  ')}`);
      if (metaParts.length > 0 || burnWarn) {
        lines.push(`  ${' '.repeat(14)} ${S.gray(`↻ ${metaParts.join(' · ')}`)}${burnWarn}`);
      }
    }
  }
  return lines;
}

function wrapDetailLines(text, maxWidth, maxLines = 2) {
  if (!text) return [];
  const words = String(text).split(/\s+/).filter(Boolean);
  const out = [];
  let cur = '';
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxWidth || !cur) {
      cur = next;
    } else {
      out.push(cur);
      if (out.length >= maxLines - 1) {
        const rest = [w, ...words.slice(i + 1)].join(' ');
        out.push(truncateVisible(rest, maxWidth));
        cur = '';
        break;
      }
      cur = w;
    }
  }
  if (cur && out.length < maxLines) out.push(truncateVisible(cur, maxWidth));
  return out;
}

function renderKpiSection(snap, width, S, t, lang = 'en') {
  const cache = snap.cache || {};
  const usedTok = Number(snap.usedTokens) || 0;
  const usedPct = Number(snap.usedPercent) || 0;
  const eff = snap.efficiency;
  const limitLabel = fmtLimit(snap.contextLimit || 1048576);
  const isTr = lang === 'tr';

  const cacheTone = eff.effHit >= 75 ? 'good' : eff.effHit >= 50 ? 'warn' : 'bad';
  const headroomTone =
    usedTok >= 200000 || usedPct >= 80
      ? 'bad'
      : usedTok >= 80000 || usedPct >= 60
        ? 'warn'
        : 'good';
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

  const scoreSub = isTr && eff.scoreLabelTr ? eff.scoreLabelTr : eff.scoreLabel;
  const cards = [
    { label: t('kpiCache'), val: `${eff.lastHit}%`, sub: cacheSub, tone: cacheTone },
    { label: t('kpiLeft'), val: fmtTok(snap.freeTokens), sub: headroomSub, tone: headroomTone },
    { label: t('kpiEff'), val: `${eff.score}/100`, sub: scoreSub, tone: eff.scoreTone },
    { label: t('kpiSaved'), val: fmtUsd(eff.cacheSavedUsd), sub: savedSub, tone: 'good' },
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

function renderGuidanceSection(snap, width, S, showHistory, t, lang = 'en') {
  const eff = snap.efficiency;
  const history = snap.guidanceHistory || [];
  if (!eff?.tips?.length && history.length === 0) return [];

  const isTr = lang === 'tr';
  const lines = [];
  const primaryTone = eff.tips[0]?.tone || 'good';
  const histTag = history.length > 0 ? S.gray(` [h] ${t('history')} · ${history.length}`) : '';
  lines.push(hr(width, S, `${S.tone(primaryTone, '◆')} ${S.bold(t('guidance'))}${histTag}`));

  for (const tip of eff.tips || []) {
    const icon = tip.tone === 'bad' ? '✖' : tip.tone === 'warn' ? '▲' : '✔';
    const title = isTr && tip.titleTr ? tip.titleTr : tip.title;
    const detail = isTr && tip.detailTr ? tip.detailTr : tip.detail;
    lines.push(`  ${S.tone(tip.tone, `${icon} ${S.bold(title)}`)}`);
    if (detail) {
      for (const dl of wrapDetailLines(detail, Math.max(24, width - 4), 3)) {
        lines.push(`    ${S.gray(dl)}`);
      }
    }
  }

  if (showHistory && history.length > 0) {
    lines.push(`  ${S.dim(t('recentHistory'))}`);
    for (const h of [...history].reverse().slice(0, 12)) {
      const tm = h.at ? new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
      const right = S.gray(`${h.step ? `s${h.step}` : ''}${h.step && tm ? ' · ' : ''}${tm}`);
      const hTitle = isTr && h.titleTr ? h.titleTr : h.title;
      const left = `    ${S.tone(h.tone || 'good', '•')} ${hTitle}`;
      lines.push(rowSplit(left, right, width));
    }
  }
  return lines;
}

function renderCategoriesSection(snap, width, S, expandInline, t) {
  const limit = snap.contextLimit || 1048576;
  const cats = snap.categories || {};
  const lines = [
    hr(width, S, `${S.bold(t('breakdown'))}${S.gray(` [e] ${expandInline ? t('collapse') : t('expand')} ${t('subRows')}`)}`),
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

function renderEfficiencyCompareBlock(snap, activeRange, isPayg, plan, width, S, state, t) {
  const cmpRoot = isPayg ? snap?.efficiencyCompare?.payg : snap?.efficiencyCompare?.quota;
  const poolRates = cmpRoot?.poolRates || null;

  let periodData = null;
  if (activeRange === 'all') periodData = cmpRoot?.allTime;
  else if (activeRange === '30d') periodData = cmpRoot?.last30Days;
  else if (activeRange === '7d') periodData = cmpRoot?.last7Days;
  else if (activeRange === 'today') periodData = cmpRoot?.today;
  else {
    const mode = isPayg ? 'payg' : 'quota';
    const rawModels = (snap?.details?.modelUsage || []).filter(
      (m) => (m.billingMode || 'quota') === mode && (Number(m.turns) || 0) > 0
    );
    const is3p = (id) => /^(?:claude|gpt|o1|o3|o4)/i.test(String(id || ''));
    const isOrch = (id) => /orchestrator/i.test(String(id || ''));
    const shortName = (lbl) =>
      String(lbl || '')
        .replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, '')
        .replace(/^Orchestrator\s*\([^)]*\)/i, 'Orch')
        .replace(/\s*\(Medium\)$/i, ' Med')
        .replace(/\s*\(High\)$/i, ' High')
        .replace(/\s*\(Low\)$/i, ' Low')
        .trim();
    const planUsdPer1Pct = plan && plan.fiveHourUsd > 0 ? plan.fiveHourUsd / 100 : null;
    const fin = (it) => {
      const prompt = it.inputTokens + it.cachedTokens;
      const cacheHitRatio = prompt > 0 ? Number(((it.cachedTokens / prompt) * 100).toFixed(1)) : 0;
      const billedTokens = Math.round(it.inputTokens + it.cachedTokens * 0.1 + it.outputTokens * 6);
      const costPerTurn = it.turns > 0 ? it.costUsd / it.turns : 0;
      const usdPer1Pct = !isPayg ? (poolRates?.[it.groupKind]?.['5h'] || planUsdPer1Pct) : null;
      const estQuotaPct = usdPer1Pct && usdPer1Pct > 0 && it.costUsd > 0 ? Number((it.costUsd / usdPer1Pct).toFixed(2)) : null;
      const estTokensPerPct = estQuotaPct && estQuotaPct > 0 ? Math.round(it.totalTokens / estQuotaPct) : null;
      const estBilledPerPct = estQuotaPct && estQuotaPct > 0 ? Math.round(billedTokens / estQuotaPct) : null;
      return { ...it, billedTokens, cacheHitRatio, costPerTurn, estQuotaPct, estTokensPerPct, estBilledPerPct, exactTokensPerPct: null, exactBilledPerPct: null, exactSamples: 0, exactDeltaPct: 0 };
    };
    const models = rawModels.map((m) => fin({
      key: m.id, label: m.label || m.id, kind: 'model', groupKind: is3p(m.id) ? '3p' : 'gemini',
      sessions: 1, turns: Number(m.turns) || 0, inputTokens: Number(m.inputTokens) || 0,
      cachedTokens: Number(m.cachedTokens) || 0, outputTokens: Number(m.outputTokens) || 0,
      totalTokens: Number(m.totalTokens) || 0, costUsd: Number(m.costUsd) || 0,
    }));
    const hasOrch = rawModels.some((m) => isOrch(m.id));
    const nonOrch = rawModels.filter((m) => !isOrch(m.id));
    const tot = rawModels.reduce((a, m) => ({
      turns: a.turns + (Number(m.turns) || 0), inputTokens: a.inputTokens + (Number(m.inputTokens) || 0),
      cachedTokens: a.cachedTokens + (Number(m.cachedTokens) || 0), outputTokens: a.outputTokens + (Number(m.outputTokens) || 0),
      totalTokens: a.totalTokens + (Number(m.totalTokens) || 0), costUsd: a.costUsd + (Number(m.costUsd) || 0),
    }), { turns: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0 });
    if (hasOrch && nonOrch.length > 0) {
      nonOrch.sort((a, b) => (Number(b.costUsd) - Number(a.costUsd)) || (Number(b.totalTokens) - Number(a.totalTokens)));
      const ex = nonOrch[0];
      models.unshift(fin({
        key: `combo:orch+${ex.id}`, label: `Orch + ${shortName(ex.label || ex.id)}`, kind: 'combo',
        groupKind: is3p(ex.id) ? '3p' : 'gemini', sessions: 1, ...tot,
      }));
    }
    const stratKey = hasOrch ? 'orchestrator' : rawModels.length >= 2 ? 'multi' : 'single';
    periodData = {
      windowKind: '5h',
      models,
      strategies: rawModels.length > 0 ? [fin({ key: stratKey, label: stratKey, kind: 'strategy', groupKind: 'gemini', sessions: 1, ...tot })] : [],
      deltaSummary: { totalSamples: 0, pureSamples: 0, windowKind: '5h' },
    };
  }

  if (!periodData) return [];

  const view = state.cmpView === 'strategies' ? 'strategies' : 'models';
  const metric = state.cmpMetric === 'billed' ? 'billed' : 'tok';
  const rows = view === 'strategies' ? (periodData.strategies || []) : (periodData.models || []);
  const winKind = periodData.windowKind || (activeRange === 'session' || activeRange === 'today' ? '5h' : 'weekly');
  const winLabel = isPayg ? 'API' : (winKind === '5h' ? '5h' : t('qhWin7d'));
  const tab = (activeVal, id, label) =>
    activeVal === id
      ? (S.enabled ? S.inverse(` ${label} `) : `[${label}]`)
      : S.gray(` ${label} `);

  const lines = [];
  const hdrLeft = `  ${S.bold(t('cmpTitle'))} ${S.gray(`(${winLabel})`)}`;
  const hdrRight = `${S.gray('[x]')} ${tab(view, 'models', t('cmpModels'))}${tab(view, 'strategies', t('cmpModes'))} ${S.gray('[z]')} ${tab(metric, 'tok', isPayg ? t('cmpRawPayg') : t('cmpRaw'))}${tab(metric, 'billed', isPayg ? t('cmpBilledPayg') : t('cmpBilled'))}`;
  lines.push('', rowSplit(hdrLeft, hdrRight, width));

  if (rows.length === 0) {
    lines.push(`    ${S.gray(t('cmpEmpty'))}`);
    return lines;
  }

  const planUsdPer1Pct = plan ? ((winKind === '5h' ? plan.fiveHourUsd : plan.weeklyUsd) / 100) : null;
  const stratLabel = (k) => (k === 'orchestrator' ? t('cmpOrch') : k === 'multi' ? t('cmpMulti') : t('cmpSingle'));

  const enriched = rows.slice(0, 8).map((r) => {
    let rateVal = null;
    let isExact = false;
    let quotaPct = r.estQuotaPct;
    if (isPayg) {
      if (r.costUsd > 0) rateVal = Math.round((metric === 'billed' ? r.billedTokens : r.totalTokens) / r.costUsd);
    } else {
      const exVal = metric === 'billed' ? r.exactBilledPerPct : r.exactTokensPerPct;
      const esVal = metric === 'billed' ? r.estBilledPerPct : r.estTokensPerPct;
      if (exVal != null && exVal > 0) { rateVal = exVal; isExact = true; }
      else if (esVal != null && esVal > 0) { rateVal = esVal; }
      else if (planUsdPer1Pct && planUsdPer1Pct > 0 && r.costUsd > 0) {
        const pct = r.costUsd / planUsdPer1Pct;
        quotaPct = Number(pct.toFixed(2));
        rateVal = pct > 0 ? Math.round((metric === 'billed' ? r.billedTokens : r.totalTokens) / pct) : null;
      }
    }
    return { ...r, _rateVal: rateVal, _isExact: isExact, _quotaPct: quotaPct };
  });

  const maxRate = enriched.reduce((m, r) => (r._rateVal != null && r._rateVal > m ? r._rateVal : m), 0);
  for (const r of enriched) {
    const name = r.kind === 'strategy' ? stratLabel(r.key) : r.label;
    const tag = r.kind === 'combo'
      ? S.cyan(' [mix]')
      : r._isExact
        ? S.green(` [${t('cmpExact')}]`)
        : '';
    const isBest = enriched.length > 1 && r._rateVal != null && r._rateVal === maxRate;
    const rateRaw = r._rateVal != null ? `${!isPayg && !r._isExact ? '~' : ''}${fmtTok(r._rateVal)}` : '—';
    const rateStr = isBest ? S.green(padLeft(rateRaw, 7)) : padLeft(rateRaw, 7);
    const cacheStr = padLeft(`${r.cacheHitRatio.toFixed(0)}%`, 4);
    const turnStr = padLeft(fmtUsd(r.costPerTurn), 6);
    const tailStr = isPayg
      ? padLeft(`${r.turns}t`, 5)
      : padLeft(r._quotaPct != null ? `${r._quotaPct >= 10 ? r._quotaPct.toFixed(0) : r._quotaPct.toFixed(1)}%` : '—', 5);
    const left = `    ${truncateVisible(name, Math.max(14, width - 38))}${tag}`;
    const right = `${rateStr}  ${S.gray(cacheStr)}  ${S.gray(turnStr)}  ${tailStr}`;
    lines.push(rowSplit(left, right, width));
  }

  return lines;
}

function renderQuotaHistoryBlock(snap, width, S, state, t) {
  const qh = snap?.quotaHistory;
  if (!qh) return [];
  const groupKind = state.qhGroup === '3p' ? '3p' : 'gemini';
  const winKind = state.qhWindow === '5h' ? '5h' : 'weekly';
  const series = qh[groupKind]?.[winKind];
  const cycles = Array.isArray(series?.cycles) ? series.cycles : [];
  const curr = series?.current || null;

  const tab = (activeVal, id, label) =>
    activeVal === id
      ? (S.enabled ? S.inverse(` ${label} `) : `[${label}]`)
      : S.gray(` ${label} `);
  const fmtRoundUsd = (v) => {
    if (v == null || !Number.isFinite(v)) return '—';
    return v >= 10 ? `$${Math.round(v)}` : fmtUsd(v);
  };

  const lines = [];
  const hdrLeft = `  ${S.bold(t('qhTitle'))} ${S.gray(`(${winKind === 'weekly' ? t('qhWeekly') : t('qh5h')} · Tok/1%)`)}`;
  const hdrRight = `${S.gray('[t]')} ${tab(groupKind, 'gemini', 'Gem')}${tab(groupKind, '3p', '3P')} ${S.gray('[w]')} ${tab(winKind, 'weekly', t('qhWin7d'))}${tab(winKind, '5h', '5h')}`;
  lines.push('', rowSplit(hdrLeft, hdrRight, width));

  if (!curr || cycles.length === 0) {
    lines.push(`    ${S.gray(t('qhEmpty'))}`);
    return lines;
  }

  const trendText = (trend, delta) => {
    if (trend === 'down') return S.red(`↓ ${fmtSignedPct(delta)} ${t('qhDown')}`);
    if (trend === 'up') return S.green(`↑ ${fmtSignedPct(delta)} ${t('qhUp')}`);
    if (trend === 'same') return S.gray(`≈ ${t('qhSame')} (${fmtSignedPct(delta)})`);
    return S.gray(t('qhGathering'));
  };

  const lowTag = curr.lowSample ? S.yellow(` [${t('qhLow')}]`) : '';
  const currTokRate = curr.tokensPerPct != null ? `${fmtTok(curr.tokensPerPct)}/1%` : '—';
  const baseTokRate = series.baselineAvgTokensPerPct != null ? `${fmtTok(series.baselineAvgTokensPerPct)}/1%` : '—';
  const currUsdFull = curr.estFullUsd != null ? fmtRoundUsd(curr.estFullUsd) : '—';
  const baseUsdFull = series.baselineAvgEstFullUsd != null ? fmtRoundUsd(series.baselineAvgEstFullUsd) : '—';

  lines.push(`    ${trendText(series.trend, series.vsBaselineTokensPct)}${lowTag}`);
  lines.push(
    rowSplit(
      `    ${S.gray(t('qhCurrCycle'))} ${S.bold(currTokRate)} ${S.gray(`(${t('qhAvg')} ${baseTokRate})`)}`,
      `${S.gray(t('qhEstFull'))} ${S.bold(currUsdFull)} ${S.gray(`(${t('qhAvg')} ${baseUsdFull})`)}`,
      width
    )
  );

  // Sparkline of tokensPerPct
  const pts = [...cycles].reverse().filter((c) => c.tokensPerPct != null && c.tokensPerPct > 0);
  if (pts.length >= 2) {
    const vals = pts.map((p) => p.tokensPerPct);
    const maxV = Math.max(...vals, series.baselineAvgTokensPerPct || 0);
    const minV = Math.min(...vals, series.baselineAvgTokensPerPct || maxV);
    const span = Math.max(1, maxV - minV);
    const spark = pts
      .slice(-Math.max(8, Math.min(32, width - 20)))
      .map((p) => {
        const idx = Math.min(SPARK_CHARS.length - 1, Math.max(0, Math.round(((p.tokensPerPct - minV) / span) * (SPARK_CHARS.length - 1))));
        return p.lowSample ? S.gray(SPARK_CHARS[idx]) : S.cyan(SPARK_CHARS[idx]);
      })
      .join('');
    lines.push(`    ${spark}  ${S.gray(`${pts.length} cycles`)}`);
  }

  // Recent cycles table (up to 6)
  for (const [idx, c] of cycles.slice(0, 6).entries()) {
    const dateStr = fmtCycleDate(c.cycleStartMs, c.cycleEndMs, winKind);
    const nowTag = idx === 0 ? S.green(` ${t('qhActive')}`) : '';
    const dStr = c.lowSample
      ? S.gray('low')
      : c.deltaTokensPct != null
        ? (c.deltaTokensPct <= -5 ? S.red(fmtSignedPct(c.deltaTokensPct)) : c.deltaTokensPct >= 5 ? S.green(fmtSignedPct(c.deltaTokensPct)) : S.gray(fmtSignedPct(c.deltaTokensPct)))
        : S.gray('—');
    const left = `    ${padRight(dateStr, 13)}${nowTag}`;
    const right = `${padLeft(`${c.usedPct.toFixed(1)}%`, 5)}  ${padLeft(fmtTok(c.totalTokens), 6)}  ${padLeft(c.tokensPerPct != null ? fmtTok(c.tokensPerPct) : '—', 6)}/1%  ${padLeft(fmtRoundUsd(c.estFullUsd), 5)}  ${padLeft(dStr, 6)}`;
    lines.push(rowSplit(left, right, width));
  }

  return lines;
}

function renderDrillDownSections(snap, width, S, state, t) {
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
    lines.push(sectionHeader('1', t('secModels'), badge, isOpen, width, S));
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

  // [2] Total cost (Quota plan vs API PAYG · Conv / Today / 7d / 30d / All · $ / % · Top Convs · Quota Efficiency)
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
    const plan = getActivePlan(snap, state.planMode, state.customWeeklyUsd);
    const sourceTc = isPayg ? paygTc : tc;
    const allTime = sourceTc?.allTime || sourceTc || sessionSum;
    const todaySum = sourceTc?.today || null;
    const last7 = sourceTc?.last7Days || null;
    const last30 = sourceTc?.last30Days || null;
    const activeRange =
      state.costRange === 'all'
        ? 'all'
        : state.costRange === '30d' && last30
          ? '30d'
          : state.costRange === '7d' && last7
            ? '7d'
            : state.costRange === 'today' && todaySum
              ? 'today'
              : 'session';
    const active =
      activeRange === 'all'
        ? allTime
        : activeRange === '30d'
          ? last30
          : activeRange === '7d'
            ? last7
            : activeRange === 'today'
              ? todaySum
              : sessionSum;

    const isQuotaUnit = !isPayg && state.costUnit === 'quota';
    const wkUnit = t('qhWin7d');
    const fmtCostOrQuota = (usd) => {
      if (!isQuotaUnit) return fmtUsd(usd);
      return activeRange === 'session' || activeRange === 'today'
        ? `~${fmtQuotaPct(usd, plan.fiveHourUsd, '5h')}`
        : `~${fmtQuotaPct(usd, plan.weeklyUsd, wkUnit)}`;
    };
    const fmtAltUnit = (usd) => {
      if (isQuotaUnit) return fmtUsd(usd);
      return activeRange === 'session' || activeRange === 'today'
        ? `~${fmtQuotaPct(usd, plan.fiveHourUsd, '5h')}`
        : `~${fmtQuotaPct(usd, plan.weeklyUsd, wkUnit)}`;
    };

    const modeTag = isPayg ? S.cyan('API') : S.gray(`${plan.label}·${isQuotaUnit ? '%' : '$'}`);
    const badge = last30
      ? `${modeTag} · ${t('periodSession')} ${S.green(fmtCostOrQuota(sessionSum.totalCostUsd))} · ${t('period30d')} ${S.green(fmtCostOrQuota(last30.totalCostUsd))}`
      : `${modeTag} · ${t('periodSession')} ${S.green(fmtCostOrQuota(sessionSum.totalCostUsd))} · ${t('periodAll')} ${S.green(fmtCostOrQuota(allTime.totalCostUsd))}`;
    lines.push(sectionHeader('2', t('secCost'), badge, isOpen, width, S));

    if (isOpen) {
      const tab = (activeVal, id, label) =>
        activeVal === id
          ? (S.enabled ? S.inverse(` ${label} `) : `[${label}]`)
          : S.gray(` ${label} `);
      const paygAllUsd = Number(paygTc?.totalCostUsd) || paygSessionSum.totalCostUsd || 0;
      const paygLbl = paygAllUsd > 0 ? `${t('paygApi')} ${fmtUsd(paygAllUsd)}` : t('paygApi');
      lines.push(`  [b] ${tab(activeBilling, 'quota', t('quotaPlan'))} ${tab(activeBilling, 'payg', paygLbl)}  ${S.gray(`[$] ${isQuotaUnit ? '%' : '$'} · [P] ${plan.label}`)}`);
      lines.push(
        `  [p] ${tab(activeRange, 'session', t('periodSession'))}` +
        `${todaySum ? tab(activeRange, 'today', t('periodToday')) : ''}` +
        `${last7 ? tab(activeRange, '7d', t('period7d')) : ''}` +
        `${last30 ? tab(activeRange, '30d', t('period30d')) : ''}` +
        `${tab(activeRange, 'all', t('periodAll'))}`
      );

      const periodPrompt = (active.inputTokens || 0) + (active.cachedTokens || 0);
      const cachePct = typeof active.cacheHitRatio === 'number'
        ? active.cacheHitRatio
        : periodPrompt > 0
          ? Number(((active.cachedTokens / periodPrompt) * 100).toFixed(1))
          : 0;
      const metaParts = [];
      if (activeRange !== 'session') metaParts.push(`${active.sessionCount}s`);
      metaParts.push(`${active.totalTurns}t`, `${cachePct}% cache`);
      if (activeRange === '30d' || activeRange === '7d') {
        const days = activeRange === '7d' ? 7 : 30;
        metaParts.push(`${fmtCostOrQuota((active.totalCostUsd || 0) / days)}/d`);
      }

      const heroPrimary = S.bold(S.green(fmtCostOrQuota(active.totalCostUsd)));
      const heroAlt = !isPayg ? S.gray(` (${fmtAltUnit(active.totalCostUsd)})`) : '';
      lines.push(rowSplit(`  ${heroPrimary}${heroAlt}`, S.gray(metaParts.join(' · ')), width));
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
      const hasCmSaved = (active.cavemanSavedUsd || 0) > 0 || (active.cavemanSavedTokens || 0) > 0;
      if (hasCmSaved) {
        const cmVal = fmtCostOrQuota(active.cavemanSavedUsd || 0);
        lines.push(
          rowSplit(
            `  ${S.gray(t('secCaveman'))} ${S.yellow(`~${fmtTok(active.cavemanSavedTokens || 0)} tok`)}`,
            S.yellow(cmVal.startsWith('~') ? cmVal : `~${cmVal}`),
            width
          )
        );
      }
      const hasHoSaved = (active.handoffSavedUsd || 0) > 0 || (active.handoffSavedTokens || 0) > 0;
      if (hasHoSaved || hasCmSaved || snap.handoff?.installed || snap.handoff?.exported) {
        if (hasHoSaved) {
          const hoVal = fmtCostOrQuota(active.handoffSavedUsd || 0);
          lines.push(
            rowSplit(
              `  ${S.gray(t('secHandoff'))} ${S.yellow(`~${fmtTok(active.handoffSavedTokens || 0)} tok`)}`,
              S.yellow(hoVal.startsWith('~') ? hoVal : `~${hoVal}`),
              width
            )
          );
        } else {
          const isTrCost = state.lang === 'tr';
          const idleRight =
            activeRange === 'session' && snap.handoff?.exported
              ? (isTrCost
                ? `devredildi (~${fmtTok(snap.handoff.avoidedCarryPerTurn || 0)}/tur)`
                : `exported (~${fmtTok(snap.handoff.avoidedCarryPerTurn || 0)}/turn)`)
              : (isTrCost ? 'hazır (/handoff)' : 'ready (/handoff)');
          lines.push(
            rowSplit(
              `  ${S.gray(t('secHandoff'))} ${S.gray('0 tok')}`,
              S.gray(idleRight),
              width
            )
          );
        }
      }
      if (active.byModel?.length) {
        const pLabel = activeRange === 'session' ? t('periodSession') : activeRange === 'today' ? t('periodToday') : activeRange === '7d' ? t('period7d') : activeRange === '30d' ? t('period30d') : t('periodAll');
        lines.push(`  ${S.dim(`${t('byModel')} (${pLabel}):`)}`);
        for (const m of active.byModel) {
          lines.push(
            rowSplit(
              `    ${m.label} ${S.gray(`(${m.turns}t)`)}`,
              `${fmtTok(m.totalTokens)}  ${S.green(fmtCostOrQuota(m.costUsd))}`,
              width
            )
          );
        }
      }
      const topConvs = activeRange !== 'session' && Array.isArray(active.topConversations) ? active.topConversations : [];
      if (topConvs.length > 0) {
        lines.push(`  ${S.dim(`${t('topConvs')}:`)}`);
        for (const c of topConvs.slice(0, 5)) {
          const dt = c.lastStepAt
            ? new Date(c.lastStepAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
            : '';
          const shortId = String(c.id || '').slice(0, 8);
          const lbl = c.primaryModel ? `${shortId} · ${c.primaryModel}` : shortId;
          lines.push(
            rowSplit(
              `    ${lbl}${dt ? S.gray(` [${dt}]`) : ''}`,
              `${S.gray(`${c.turns}t · ${fmtTok(c.totalTokens)}`)}  ${S.green(fmtCostOrQuota(c.costUsd))}`,
              width
            )
          );
        }
      }
      lines.push(...renderEfficiencyCompareBlock(snap, activeRange, isPayg, plan, width, S, state, t));
      if (!isPayg) {
        lines.push(...renderQuotaHistoryBlock(snap, width, S, state, t));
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
    lines.push(sectionHeader('3', t('secCaveman'), badge, isOpen, width, S));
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

  // [f] Handoff savings (right below Caveman savings)
  const ho = snap.handoff;
  if (ho && (ho.installed || ho.active || ho.exported)) {
    const isOpen = open.has('f');
    const usd = snap.handoffUsd || { grossSavedUsd: 0, overheadUsd: 0, netSavedUsd: 0, inRatePer1M: 0, cachedRatePer1M: 0 };
    const isTrHo = state.lang === 'tr';
    const badge = ho.active
      ? `~${fmtTok(ho.grossSavedTokens)} saved${usd.grossSavedUsd > 0 ? ` · ${S.green(`~${fmtUsd(usd.grossSavedUsd)}`)}` : ''}`
      : ho.exported
        ? S.yellow(isTrHo ? `devredildi · ~${fmtTok(ho.avoidedCarryPerTurn)}/tur` : `exported · ~${fmtTok(ho.avoidedCarryPerTurn)}/turn`)
        : S.gray(isTrHo ? 'hazır' : 'ready');
    lines.push(sectionHeader('f', t('secHandoff'), badge, isOpen, width, S));
    if (isOpen) {
      const netSign = (ho.netSavedTokens || 0) >= 0 ? '+' : '-';
      const netAbs = Math.abs(ho.netSavedTokens || 0);
      const hasRate = usd.inRatePer1M > 0;
      const rightTarget = ho.active
        ? `~${fmtTok(ho.avoidedCarryPerTurn)}/call avoided`
        : ho.exported
          ? `~${fmtTok(ho.avoidedCarryPerTurn)}/call next chat`
          : '80K–120K phase target';
      const callsDetail = ho.active
        ? `${ho.resumedTurns} (${ho.coldSavedTurns} cold · ${ho.warmSavedTurns} cached · prior ${fmtTok(ho.parentBaselineTokens)})`
        : ho.exported
          ? `exported at ${fmtTok(ho.parentBaselineTokens)} (${ho.handoffFile || 'handoff.md'})`
          : (isTrHo ? 'henüz /handoff ile devralınmadı' : 'not resumed from /handoff yet');
      lines.push(
        rowSplit(
          `  Status: ${S.bold(ho.mode)}${ho.parentMatched ? S.green(' (exact parent)') : ''}`,
          rightTarget,
          width
        )
      );
      lines.push(rowSplit(`  Resumed calls`, callsDetail, width));
      lines.push(
        rowSplit(
          `  Est. input saved (gross)`,
          `~${fmtTok(ho.grossSavedTokens)}${ho.active ? ` (${ho.effectiveReductionPct}%)` : ''}${usd.grossSavedUsd > 0 ? ` · ${S.green(`~${fmtUsd(usd.grossSavedUsd)}`)}` : ''}`,
          width
        )
      );
      lines.push(
        rowSplit(
          `  Handoff overhead (skill + doc)`,
          `${fmtTok(ho.overheadTokens)} (${fmtTok(ho.skillOverheadTokens)} + ${fmtTok(ho.handoffDocTokens)})${hasRate && usd.overheadUsd > 0 ? ` · ${fmtUsd(usd.overheadUsd)}` : ''}`,
          width
        )
      );
      lines.push(
        rowSplit(
          `  Est. net savings`,
          `${S.tone((ho.netSavedTokens || 0) >= 0 ? 'good' : 'warn', `${netSign}${fmtTok(netAbs)}`)}${hasRate ? ` · ${S.tone(usd.netSavedUsd >= 0 ? 'good' : 'warn', fmtUsdSigned(usd.netSavedUsd))}` : ''} ${S.gray(ho.active ? `vs ${fmtTok(ho.estimatedBaselineTokens)}` : '1-turn resume')}`,
          width
        )
      );
    }
  }

  // [4] Tool calls
  const toolsCount = d.totalToolCalls || d.heavyToolCalls?.length || 0;
  if (toolsCount > 0) {
    const isOpen = open.has('4');
    lines.push(sectionHeader('4', t('secTools'), `${toolsCount}`, isOpen, width, S));
    if (isOpen) {
      for (const t of (d.heavyToolCalls || []).slice(0, 15)) {
        lines.push(rowSplit(`  ${t.label} ${S.gray(`(step ${t.stepIndex})`)}`, S.bold(fmtTok(t.tokens)), width));
      }
    }
  }

  // [5] MCP tools
  if (d.mcpServers?.length > 0) {
    const isOpen = open.has('5');
    lines.push(sectionHeader('5', t('secMcp'), `${d.totalMcpTools} tools · ${d.mcpServers.length} srv`, isOpen, width, S));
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
    lines.push(sectionHeader('6', t('secRules'), `${d.rules.length}`, isOpen, width, S));
    if (isOpen) {
      for (const r of d.rules) {
        const active = r.loaded ? S.green(' [active]') : '';
        lines.push(rowSplit(`  ${r.label} ${S.gray(`[${r.scope}]`)}${active}`, fmtTok(r.tokens), width));
      }
    }
  }

  // [7] Skills (+ Quota-Saver Trio recommendations when missing)
  const skillsList = Array.isArray(d.skills) ? d.skills : [];
  const hasHandoff = skillsList.some((sk) => sk.name === 'handoff');
  const hasCaveman =
    Boolean(snap.caveman?.installed) ||
    skillsList.some((sk) => sk.name === 'caveman' || sk.scope === 'Plugin:caveman');
  const hasGrillMe = skillsList.some((sk) => sk.name === 'grill-me' || sk.name === 'grilling');
  const isTrSk = state.lang === 'tr';
  const missingRecs = [];
  if (!hasGrillMe) {
    missingRecs.push({
      name: '/grill-me',
      note: isTrSk
        ? '[önerilen · tasarım netleştirme — mattpocock/skills]'
        : '[recommended · upfront design clarity — mattpocock/skills]',
      cmd: 'npx skills add mattpocock/skills --skill grill-me --skill grilling -g',
    });
  }
  if (!hasCaveman) {
    missingRecs.push({
      name: '/caveman',
      note: isTrSk
        ? '[önerilen · ~%65 kısa çıktı — JuliusBrussee/caveman]'
        : '[recommended · ~65% leaner replies — JuliusBrussee/caveman]',
      cmd: 'agy plugin install https://github.com/JuliusBrussee/caveman',
    });
  }
  if (!hasHandoff) {
    missingRecs.push({
      name: '/handoff',
      note: isTrSk
        ? '[önerilen · 80K–120K faz devri — blx10/agy-handoff]'
        : '[recommended · 80K–120K phase resume — blx10/agy-handoff]',
      cmd: 'agy plugin install https://github.com/blx10/agy-handoff',
    });
  }
  if (skillsList.length > 0 || missingRecs.length > 0) {
    const isOpen = open.has('7');
    const hdrCount =
      missingRecs.length === 0
        ? `${skillsList.length}`
        : `${skillsList.length} · +${missingRecs.map((r) => r.name).join(' ')}`;
    lines.push(sectionHeader('7', t('secSkills'), hdrCount, isOpen, width, S));
    if (isOpen) {
      for (const rc of missingRecs) {
        lines.push(`  ${S.yellow(`★ ${rc.name}`)} ${S.gray(rc.note)}`);
        lines.push(`    ${S.cyan(rc.cmd)}`);
      }
      const isQs = (n) => n === 'handoff' || n === 'caveman' || n === 'grill-me' || n === 'grilling';
      const qsBadge = (n) => {
        if (n === 'handoff') return S.green(isTrSk ? ' [kota koruyucu · devir]' : ' [quota-saver · handoff]');
        if (n === 'caveman') return S.green(isTrSk ? ' [kota koruyucu · ~%65 çıktı]' : ' [quota-saver · ~65% output]');
        if (n === 'grill-me' || n === 'grilling') return S.green(isTrSk ? ' [kota koruyucu · net plan]' : ' [quota-saver · plan clarity]');
        return '';
      };
      const sorted = [...skillsList].sort(
        (a, b) =>
          Number(b.loaded) - Number(a.loaded) ||
          Number(isQs(b.name)) - Number(isQs(a.name)) ||
          b.bodyTokens - a.bodyTokens
      );
      for (const sk of sorted.slice(0, 20)) {
        const qs = qsBadge(sk.name);
        const ld = sk.loaded ? S.green(' [loaded]') : '';
        const tokLabel = sk.loaded
          ? `${fmtTok(sk.indexTokens)} idx · ${fmtTok(sk.bodyTokens)} read`
          : `${fmtTok(sk.indexTokens)} idx · ${fmtTok(sk.bodyTokens)} def`;
        lines.push(rowSplit(`  ${sk.name} ${S.gray(`[${sk.scope}]`)}${qs}${ld}`, S.gray(tokLabel), width));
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
    lines.push(sectionHeader('8', t('secAgents'), `${agentsTotal}`, isOpen, width, S));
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
    lines.push(sectionHeader('9', t('secArtifacts'), `${d.artifacts.length}`, isOpen, width, S));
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
    lines.push(sectionHeader('0', t('secGrowth'), `${turns.length} ${turns.length === 1 ? 'turn' : 'turns'}`, isOpen, width, S));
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
    costBilling: options.costBilling || 'auto',
    costUnit: options.costUnit === 'usd' ? 'usd' : 'quota',
    planMode: options.planMode || 'auto',
    customWeeklyUsd: Number(options.customWeeklyUsd) || 100,
    qhGroup: options.qhGroup === '3p' ? '3p' : 'gemini',
    qhWindow: options.qhWindow === '5h' ? '5h' : 'weekly',
    cmpView: options.cmpView === 'strategies' ? 'strategies' : 'models',
    cmpMetric: options.cmpMetric === 'billed' ? 'billed' : 'tok',
    lang: options.lang === 'tr' ? 'tr' : 'en',
    expandInline: Boolean(options.expandInline),
    showHistory: Boolean(options.showHistory),
    openSections: options.openSections instanceof Set ? options.openSections : new Set(['1']),
  };
  const t = makeT(state.lang);

  if (!snap || !snap.found) {
    return [
      hr(width, S, S.bold('AGY Context TUI')),
      '',
      `  ${S.yellow(t('noTurns'))}`,
      `  ${S.gray(t('noTurnsHint'))}`,
      '',
    ];
  }

  const lines = [];
  const srcBadge = snap.source === 'cli' ? S.cyan('[CLI]') : S.magenta('[APP]');
  const convShort = String(snap.conversationId || '').slice(0, 8);
  const modelName = snap.model?.label || snap.model?.id || 'Active model';
  const selAcct = snap.selectedAccount && snap.selectedAccount !== 'all' ? snap.selectedAccount : 'all';
  const acctLabel = selAcct === 'all'
    ? t('allAccounts')
    : (selAcct.includes('@') ? selAcct.split('@')[0] : selAcct);
  const acctBadge = (snap.accounts?.length > 0 || selAcct !== 'all')
    ? ` ${S.gray(`[A:${acctLabel}]`)}`
    : '';
  const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // Header
  lines.push(
    rowSplit(
      `${S.bold('AGY Context')} ${srcBadge} ${S.gray(convShort)} · ${S.white(modelName)}${acctBadge}`,
      S.gray(`${state.lang.toUpperCase()} · ${nowStr}`),
      width
    )
  );
  lines.push(hr(width, S));

  // Summary Hero
  const usedTok = Number(snap.usedTokens) || 0;
  const usedTone =
    usedTok >= 200000 || snap.usedPercent >= 80
      ? 'bad'
      : usedTok >= 80000 || snap.usedPercent >= 60
        ? 'warn'
        : 'good';
  const rawMax = Number(snap.modelMaxTokens || 0);
  const rawNote = rawMax > (snap.contextLimit || 0) ? S.gray(` (max ${fmtLimit(rawMax)})`) : '';
  const viewTag = S.gray(`[v] ${state.viewMode === 'grid' ? '10x10 Grid' : 'Bar'}`);
  const tokStr = usedTone === 'good' ? S.bold(fmtTok(snap.usedTokens)) : S.bold(S.tone(usedTone, fmtTok(snap.usedTokens)));
  lines.push(
    rowSplit(
      `${S.bold(S.tone(usedTone, `${snap.usedPercent}% used`))}  ${tokStr} ${S.gray('/')} ${fmtLimit(snap.contextLimit)}${rawNote}`,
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
  const lqLines = renderLiveQuotaSection(snap, width, S, state, t);
  if (lqLines.length > 0) {
    lines.push('', ...lqLines);
  }

  // 4 KPI Cards
  lines.push('', hr(width, S, S.bold(t('effCache'))), ...renderKpiSection(snap, width, S, t, state.lang));

  // Guidance + History
  const gLines = renderGuidanceSection(snap, width, S, state.showHistory, t, state.lang);
  if (gLines.length > 0) {
    lines.push('', ...gLines);
  }

  // Category Breakdown
  lines.push('', ...renderCategoriesSection(snap, width, S, state.expandInline, t));

  // Drill-down sections
  const ddLines = renderDrillDownSections(snap, width, S, state, t);
  if (ddLines.length > 0) {
    lines.push('', hr(width, S, `${S.bold(t('details'))} ${S.gray('[1-9,0,f] toggle · [a] all')}`), ...ddLines);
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
  const usedTok = Number(snap.usedTokens) || 0;
  const usedTone =
    usedTok >= 200000 || snap.usedPercent >= 80
      ? 'bad'
      : usedTok >= 80000 || snap.usedPercent >= 60
        ? 'warn'
        : 'good';
  const srcBadge = snap.source === 'cli' ? '[CLI]' : '[APP]';
  const modelName = snap.model?.label || snap.model?.id || 'Active model';
  const sessionCost =
    Number(snap.cost?.totalUsd) ||
    (snap.details?.modelUsage || []).reduce((acc, m) => acc + (Number(m.costUsd) || 0), 0);

  const compactTokStr = usedTone === 'good' ? fmtTok(snap.usedTokens) : S.tone(usedTone, fmtTok(snap.usedTokens));
  const lines = [
    rowSplit(
      `${S.bold('AGY Context')} ${S.cyan(srcBadge)} ${S.gray(String(snap.conversationId).slice(0, 8))} · ${modelName}`,
      S.green(`Session ${fmtUsd(sessionCost)}`),
      width
    ),
    rowSplit(
      `${S.bold(S.tone(usedTone, `${snap.usedPercent}% used`))} (${compactTokStr} / ${fmtLimit(snap.contextLimit)})`,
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
      const eta5 = computeBurnEta(b5h, '5h', options.lang || 'en');
      const etaW = computeBurnEta(bW, 'weekly', options.lang || 'en');
      const warn = eta5?.willDeplete ? S.yellow(` ~${eta5.label}`) : etaW?.willDeplete ? S.yellow(` ~${etaW.label}`) : '';
      return `${name} (${segs.join(' ')})${warn}`;
    });
    lines.push(`  ${S.green('●')} Live quota: ${qParts.join('  |  ')}`);
  }

  // 30d & All-time summary
  const tc = snap.totalCost;
  if (tc && tc.sessionCount > 0) {
    const d30 = tc.last30Days;
    const cm = snap.caveman?.active ? ` · Caveman ~${fmtTok(snap.caveman.grossSavedTokens)} saved` : '';
    const ho = snap.handoff?.active && snap.handoff.grossSavedTokens > 0
      ? ` · Handoff ~${fmtTok(snap.handoff.grossSavedTokens)} saved`
      : snap.handoff?.exported
        ? ` · Handoff exported (~${fmtTok(snap.handoff.avoidedCarryPerTurn)}/t)`
        : (tc.handoffSavedTokens || 0) > 0
          ? ` · Handoff all ~${fmtTok(tc.handoffSavedTokens)}`
          : snap.handoff?.installed
            ? ' · Handoff ready'
            : '';
    lines.push(
      `  History: 30d ${S.green(fmtUsd(d30?.totalCostUsd || 0))} (${d30?.sessionCount || 0}s) · All ${S.green(fmtUsd(tc.totalCostUsd))} (${tc.sessionCount}s)${cm}${ho}`
    );
  }

  // Primary guidance tip
  if (eff.tips?.[0]) {
    const tip = eff.tips[0];
    const isTr = options.lang === 'tr';
    const title = isTr && tip.titleTr ? tip.titleTr : tip.title;
    const detail = isTr && tip.detailTr ? tip.detailTr : tip.detail;
    lines.push(`  ${S.tone(tip.tone, `◆ ${title}`)} — ${S.gray(detail)}`);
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
  const usedTok = Number(snap.usedTokens) || 0;
  const usedTone =
    usedTok >= 200000 || snap.usedPercent >= 80
      ? 'bad'
      : usedTok >= 80000 || snap.usedPercent >= 60
        ? 'warn'
        : 'good';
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
  const statusTokStr = usedTone === 'good'
    ? S.gray(`${fmtTok(snap.usedTokens)}/${fmtLimit(snap.contextLimit)}`)
    : `${S.tone(usedTone, fmtTok(snap.usedTokens))}${S.gray(`/${fmtLimit(snap.contextLimit)}`)}`;

  const line1Parts = [
    `${S.tone(usedTone, `Ctx ${snap.usedPercent}%`)} ${miniBar} ${statusTokStr}`,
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
  if (snap.handoff?.active && snap.handoff.grossSavedTokens > 0) {
    line2Parts.push(S.cyan(`Handoff ~${fmtTok(snap.handoff.grossSavedTokens)}`));
  }

  const catShorts = [
    ['systemPrompt', 'Sys'],
    ['systemTools', 'Tools'],
    ['toolCalls', 'Calls'],
    ['skills', 'Skills'],
    ['messages', 'Msgs'],
    ['agentResponses', 'Agent'],
    ['mcpTools', 'MCP'],
    ['rulesFiles', 'Rules'],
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

/**
 * Render first-run Plan Setup picker overlay for interactive mode.
 */
export const PLAN_PICKER_OPTIONS = [
  { id: 'free', label: 'Free', desc: '$15/wk · $3/5h' },
  { id: 'pro', label: 'Pro', desc: '$100/wk · $20/5h' },
  { id: 'ultra', label: 'Ultra', desc: '$500/wk · $100/5h' },
  { id: 'auto', label: 'Auto', desc: 'Calibrate automatically from usage' },
];

export function renderPlanPicker(selectedIdx, width, S, lang = 'en') {
  const isTr = lang === 'tr';
  const title = isTr
    ? 'İlk Kurulum — Planınızı Seçin  [↑/↓] seç · [Enter] onayla · [1-4] hızlı seçim'
    : 'First-Run Setup — Select Your Plan  [↑/↓] select · [Enter] confirm · [1-4] quick pick';
  const subtitle = isTr
    ? 'Henüz yeterli kota verisi yok. Kota % hesaplaması için aktif planınızı seçin:'
    : 'Not enough quota data yet. Choose your active plan for Quota % estimates:';
  const lines = [
    hr(width, S, S.bold(title)),
    '',
    `  ${S.gray(subtitle)}`,
    '',
  ];
  PLAN_PICKER_OPTIONS.forEach((opt, idx) => {
    const isSel = idx === selectedIdx;
    const marker = isSel ? S.cyan('▸') : ' ';
    const left = `  ${marker} [${idx + 1}] ${S.bold(opt.label)}`;
    const right = S.gray(opt.desc);
    const row = rowSplit(left, right, width);
    lines.push(isSel ? S.inverse(stripAnsi(row)) : row);
  });
  return lines;
}
