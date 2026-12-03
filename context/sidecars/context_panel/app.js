/**
 * Native Context Panel frontend.
 * Polls /api/context with ETag caching, syncs live host CSS theme variables,
 * and opens files / subagent conversations via window.sidecar.ui.
 */
(() => {
  const POLL_MS = 1200;
  const $ = (id) => document.getElementById(id);

  const CATEGORIES = [
    { key: 'messages', label: 'Messages', color: 'var(--c-messages)', always: true },
    { key: 'agentResponses', label: 'Agent responses', color: 'var(--c-agent)', expandGroup: 'agent', always: true },
    { key: 'toolCalls', label: 'Tool calls', color: 'var(--c-tools)', expandGroup: 'tools', always: true },
    { key: 'mcpTools', label: 'MCP tools', color: 'var(--c-mcp)', targetSec: 'sec-mcp' },
    { key: 'systemTools', label: 'System tools', color: 'var(--c-sys-tools)', always: true },
    { key: 'systemPrompt', label: 'System prompt', color: 'var(--c-sys-prompt)', always: true },
    { key: 'rulesFiles', label: 'Rules & memory', color: 'var(--c-rules)', targetSec: 'sec-rules' },
    { key: 'skills', label: 'Skills', color: 'var(--c-skills)', targetSec: 'sec-skills' },
    { key: 'mcpInstructions', label: 'MCP server instructions', color: 'var(--c-mcp-inst)', targetSec: 'sec-mcp' },
    { key: 'customAgents', label: 'Custom agents', color: 'var(--c-agents)', targetSec: 'sec-agents' },
    { key: 'systemMessages', label: 'System messages', color: 'var(--c-sys-msg)' },
    { key: 'checkpointBuffer', label: 'Checkpoint buffer', color: 'var(--c-compact)', targetSec: 'sec-growth' },
  ];

  try {
    localStorage.removeItem('context_panel_limit');
  } catch {}

  const state = {
    etag: '',
    snap: null,
    workspaces: [],
    viewMode: localStorage.getItem('context_panel_view') === 'grid' ? 'grid' : 'bar',
    costRange: localStorage.getItem('context_panel_cost_range') === 'all' ? 'all' : '30d',
    lastConvId: '',
    expandedInline: new Set(), // 'agent' | 'tools'
    hoverKey: null,
    timer: null,
  };

  // ---------- Theme Sync ----------
  function syncScheme() {
    const probe = document.createElement('span');
    probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)';
    document.documentElement.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    const nums = (c.match(/[\d.]+/g) || []).map(Number);
    if (nums.length < 3) return;
    const scale = c.startsWith('color(') ? 1 : 255;
    const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const theme = lum < 0.5 ? 'dark' : 'light';
    if (document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
    }
  }
  syncScheme();
  new MutationObserver(syncScheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });

  // ---------- Helpers ----------
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[c]));

  function fmtTok(n) {
    const v = Number(n) || 0;
    if (v >= 1000000) {
      const m = v / 1000000;
      return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
    }
    if (v >= 1000) return `${(v / 1000).toFixed(1)}k`;
    return String(v);
  }

  function fmtLimit(n) {
    const v = Number(n) || 0;
    if (v === 1048576 || v === 1000000) return '1M';
    if (v === 2097152 || v === 2000000) return '2M';
    if (v === 512000 || v === 524288) return '512k';
    if (v === 256000 || v === 262144) return '256k';
    if (v === 200000) return '200k';
    if (v === 131072 || v === 128000) return '128k';
    if (v === 65536) return '64k';
    if (v === 32768) return '32k';
    if (v >= 1000000) return `${+(v / 1000000).toFixed(1)}M`;
    if (v >= 1000) return `${Math.round(v / 1000)}k`;
    return String(v);
  }

  function fmtPct(tokens, limit) {
    if (!limit) return '0.0%';
    return `${((tokens / limit) * 100).toFixed(1)}%`;
  }

  function fmtUsd(amount) {
    const v = Number(amount) || 0;
    if (v <= 0) return '$0.00';
    if (v < 0.0001) return '<$0.0001';
    if (v < 0.01) return `$${v.toFixed(4)}`;
    if (v < 1) return `$${v.toFixed(3)}`;
    return `$${v.toFixed(2)}`;
  }

  const OPEN_ICON =
    '<svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M6.5 3.5H4a1 1 0 0 0-1 1v7.5a1 1 0 0 0 1 1h7.5a1 1 0 0 0 1-1V9.5"/><path d="M9.5 3h3.5v3.5M13 3l-5.5 5.5"/></svg>';

  const INLINE_CHEV =
    '<svg class="row-chev" width="10" height="10" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.25 2.5 7.75 6l-3.5 3.5"/></svg>';

  function openFile(path) {
    const uri = state.snap?.allowedFiles?.[path];
    if (!uri) return;
    window.sidecar?.ui?.toggleAuxPane?.({ tabType: 'fileView', uri });
  }

  function openConversation(convId) {
    if (!convId) return;
    window.sidecar?.ui?.toggleConversation?.(convId);
  }

  function jumpToSection(secId) {
    const el = $(secId);
    if (!el || el.classList.contains('hidden')) return;
    el.open = true;
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function hasSectionItems(secId, details) {
    if (!details) return false;
    switch (secId) {
      case 'sec-tools':
        return (details.totalToolCalls || details.heavyToolCalls?.length || 0) > 0;
      case 'sec-mcp':
        return (details.mcpServers?.length || 0) > 0;
      case 'sec-rules':
        return (details.rules?.length || 0) > 0;
      case 'sec-skills':
        return (details.skills?.length || 0) > 0;
      case 'sec-agents':
        return (details.spawnedSubagents?.length || 0) + (details.customAgents?.length || 0) > 0;
      case 'sec-artifacts':
        return (details.artifacts?.length || 0) > 0;
      case 'sec-growth':
        return (details.turnsHistory?.length || 0) > 0;
      default:
        return false;
    }
  }

  // ---------- Two-Way Hover Highlight Sync ----------
  function applyHoverHighlight(key) {
    state.hoverKey = key;
    document.querySelectorAll('.bar-seg, .grid-cell[data-cat]').forEach((el) => {
      if (!key) {
        el.classList.remove('dim', 'hot');
      } else if (el.dataset.cat === key) {
        el.classList.remove('dim');
        el.classList.add('hot');
      } else {
        el.classList.remove('hot');
        el.classList.add('dim');
      }
    });
    document.querySelectorAll('.cat-row[data-cat]').forEach((el) => {
      el.classList.toggle('hot', Boolean(key && el.dataset.cat === key));
    });
  }

  // ---------- Renderers ----------
  function renderVisuals(snap) {
    const limit = snap.contextLimit || 1048576;
    const barDenom = Math.max(limit, snap.usedTokens, 1);
    const activeCats = CATEGORIES.filter((c) => (snap.categories[c.key] || 0) > 0);

    // Bar view
    const bar = $('bar-wrap');
    bar.innerHTML = activeCats
      .map((c) => {
        const val = snap.categories[c.key] || 0;
        const w = Math.max(0.4, (val / barDenom) * 100);
        return `<div class="bar-seg" data-cat="${c.key}" style="width:${w.toFixed(3)}%;background:${c.color}" title="${esc(c.label)}: ${fmtTok(val)} (${fmtPct(val, limit)})"></div>`;
      })
      .join('');

    // Grid view (100 proportional cells = 1% each)
    const grid = $('grid-wrap');
    const totalCells = 100;
    const cells = [];
    for (const c of activeCats) {
      const val = snap.categories[c.key] || 0;
      const count = Math.round((val / barDenom) * totalCells);
      for (let i = 0; i < count && cells.length < totalCells; i++) {
        cells.push(`<span class="grid-cell" data-cat="${c.key}" style="background:${c.color}" title="${esc(c.label)}: ${fmtTok(val)} (${fmtPct(val, limit)})"></span>`);
      }
    }
    while (cells.length < totalCells) {
      cells.push(`<span class="grid-cell free" title="Free space: ${fmtTok(snap.freeTokens)}"></span>`);
    }
    grid.innerHTML = cells.join('');

    const isGrid = state.viewMode === 'grid';
    bar.classList.toggle('hidden', isGrid);
    grid.classList.toggle('hidden', !isGrid);
    $('view-bar-btn').classList.toggle('on', !isGrid);
    $('view-bar-btn').setAttribute('aria-pressed', String(!isGrid));
    $('view-grid-btn').classList.toggle('on', isGrid);
    $('view-grid-btn').setAttribute('aria-pressed', String(isGrid));
  }

  function computeEfficiencyAndGuidance(snap) {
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

    // Estimated USD saved by prompt caching across models used in this session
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

    // 0-100 efficiency score blending cache reuse, remaining headroom, tool footprint, and static overhead
    let score = 100;
    if (turns >= 2) {
      score -= Math.max(0, 90 - effHit) * 0.45;
    }
    if (usedPct > 65) {
      score -= (usedPct - 65) * 1.1;
    }
    if (toolShare > 0.35 && used > 20000) {
      score -= (toolShare - 0.35) * 35;
    }
    if (staticOverhead > 20000) {
      score -= Math.min(18, ((staticOverhead - 20000) / 10000) * 4);
    }
    score = Math.max(5, Math.min(100, Math.round(score)));

    const scoreTone = score >= 60 ? 'good' : score >= 40 ? 'warn' : 'bad';
    const scoreLabel =
      score >= 80 ? 'Optimal' : score >= 60 ? 'Good' : score >= 40 ? 'Watch' : 'High burn';

    const tips = [];

    if (usedPct >= 85) {
      tips.push({
        tone: 'bad',
        title: `Context at ${usedPct}% (${fmtTok(snap.freeTokens)} left)`,
        detail: 'Run /compact or start a new session soon to avoid heavy truncation and cache misses.',
      });
    } else if (usedPct >= 70) {
      tips.push({
        tone: 'warn',
        title: `Context at ${usedPct}% (${fmtTok(snap.freeTokens)} left)`,
        detail: 'Good checkpoint to /compact before starting a large new subtask.',
      });
    }

    if (turns >= 3 && effHit < 60) {
      tips.push({
        tone: 'warn',
        title: `Low session cache hit (${effHit}%)`,
        detail: 'Avoid switching models or editing always-on rules/MCP servers mid-thread so prefixes stay cached.',
      });
    }

    if (sinceLastCache >= 15000) {
      tips.push({
        tone: 'warn',
        title: `Heavy uncached spike (+${fmtTok(sinceLastCache)} last turn)`,
        detail: 'Keep file reads and command outputs targeted to preserve prompt cache reuse.',
        targetSec: hasSectionItems('sec-tools', details) ? 'sec-tools' : '',
      });
    }

    if (toolShare >= 0.45 && used >= 30000) {
      tips.push({
        tone: 'warn',
        title: `Tool outputs use ${Math.round(toolShare * 100)}% of context`,
        detail: 'Large command logs or full-file reads dominate history; inspect heaviest calls below.',
        targetSec: hasSectionItems('sec-tools', details) ? 'sec-tools' : '',
      });
    }

    if (staticOverhead >= 25000) {
      const heavyRules = (cats.rulesFiles || 0) >= (cats.mcpTools || 0) + (cats.mcpInstructions || 0);
      const target = heavyRules
        ? (hasSectionItems('sec-rules', details) ? 'sec-rules' : '')
        : (hasSectionItems('sec-mcp', details) ? 'sec-mcp' : '');
      tips.push({
        tone: 'warn',
        title: `Always-on overhead: ${fmtTok(staticOverhead)} (${fmtPct(staticOverhead, limit)})`,
        detail: 'Disable unused MCP servers or move rare rules to on-demand triggers to reclaim quota.',
        targetSec: target,
      });
    }

    if (tips.length === 0) {
      tips.push({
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

  function renderTopEfficiency(snap) {
    const kpiGrid = $('kpi-grid');
    const guidanceBox = $('guidance-box');
    if (!kpiGrid || !guidanceBox) return;

    const cache = snap.cache || {};
    const usedPct = Number(snap.usedPercent) || 0;
    const eff = computeEfficiencyAndGuidance(snap);

    const cacheTone = eff.effHit >= 75 ? 'good' : eff.effHit >= 50 ? 'warn' : 'bad';
    const headroomTone = usedPct >= 85 ? 'bad' : usedPct >= 70 ? 'warn' : 'good';
    const cacheSub = eff.hasSessionCache
      ? `${eff.effHit}% sess · ${fmtTok(cache.cachedTokens || 0)}`
      : cache.lastPromptTokens > 0
        ? `${fmtTok(cache.cachedTokens || 0)} cached`
        : 'turn 1 pending';

    const limitLabel = fmtLimit(snap.contextLimit || 1048576);
    const estTurnsLeft = snap.plannerTurnCount > 0 && (snap.categories?.sinceLastCache || 0) > 0
      ? Math.max(0, Math.floor((snap.freeTokens || 0) / Math.max(1500, snap.categories.sinceLastCache)))
      : null;
    const headroomSub = estTurnsLeft !== null && estTurnsLeft < 99
      ? `of ${limitLabel} · ~${estTurnsLeft}t`
      : `of ${limitLabel} limit`;

    const savedSub = snap.cost?.totalUsd > 0
      ? `vs ${fmtUsd(snap.cost.totalUsd)} spent`
      : 'prompt cache';

    kpiGrid.innerHTML = `
      <div class="kpi-card" title="Last turn: ${eff.lastHit}% (${fmtTok(cache.cachedTokens || 0)} / ${fmtTok(cache.lastPromptTokens || 0)})${eff.hasSessionCache ? ` · Session: ${eff.effHit}%` : ''}">
        <span class="kpi-label">Cache hit</span>
        <span class="kpi-val num tone-${cacheTone}">${eff.lastHit}%</span>
        <span class="kpi-sub num">${esc(cacheSub)}</span>
      </div>
      <div class="kpi-card" title="Remaining context budget before hitting ${limitLabel}">
        <span class="kpi-label">Quota left</span>
        <span class="kpi-val num tone-${headroomTone}">${fmtTok(snap.freeTokens)}</span>
        <span class="kpi-sub num">${esc(headroomSub)}</span>
      </div>
      <div class="kpi-card" title="Weighted score from cache hit rate, remaining headroom, tool footprint, and static overhead (${fmtTok(eff.staticOverhead)})">
        <span class="kpi-label">Efficiency</span>
        <span class="kpi-val num tone-${eff.scoreTone}">${eff.score}/100</span>
        <span class="kpi-sub">${esc(eff.scoreLabel)}</span>
      </div>
      <div class="kpi-card" title="Estimated API cost avoided in this session via prompt caching">
        <span class="kpi-label">Cache saved</span>
        <span class="kpi-val num tone-good">${esc(fmtUsd(eff.cacheSavedUsd))}</span>
        <span class="kpi-sub num">${esc(savedSub)}</span>
      </div>
    `;

    guidanceBox.classList.toggle('hidden', eff.tips.length === 0);
    guidanceBox.innerHTML = eff.tips
      .map((tip) => {
        const clickable = Boolean(tip.targetSec);
        return `
          <div class="guidance-item tone-${tip.tone}${clickable ? ' clickable' : ''}"${clickable ? ` data-target="${esc(tip.targetSec)}" role="button" tabindex="0"` : ''}>
            <span class="guidance-title">${esc(tip.title)}</span>
            <span class="guidance-detail">${esc(tip.detail)}</span>
          </div>
        `;
      })
      .join('');
  }

  function renderCategoryRows(snap) {
    const limit = snap.contextLimit || 1048576;
    const cats = snap.categories;
    const details = snap.details;

    const activeHtml = [];
    for (const c of CATEGORIES) {
      const val = cats[c.key] || 0;
      if (val === 0 && !c.always) continue;

      const isExpand = Boolean(c.expandGroup);
      const isExpanded = isExpand && state.expandedInline.has(c.expandGroup);
      const validTarget = c.targetSec && hasSectionItems(c.targetSec, details) ? c.targetSec : '';
      const clickable = isExpand || Boolean(validTarget);

      const a11yAttrs = clickable
        ? isExpand
          ? ` role="button" tabindex="0" aria-expanded="${isExpanded}"`
          : ` role="button" tabindex="0"`
        : '';

      activeHtml.push(`
        <div class="cat-row${clickable ? ' clickable' : ''}${isExpanded ? ' expanded' : ''}" data-cat="${c.key}"${isExpand ? ` data-expand="${c.expandGroup}"` : ''}${validTarget ? ` data-target="${validTarget}"` : ''}${a11yAttrs}>
          <span class="swatch" style="background:${c.color}"></span>
          <span class="cat-label-wrap">
            <span class="cat-label">${esc(c.label)}</span>
            ${isExpand ? INLINE_CHEV : ''}
          </span>
          <span class="cat-tok num">${fmtTok(val)}</span>
          <span class="cat-pct num">${fmtPct(val, limit)}</span>
        </div>
      `);

      if (c.key === 'agentResponses' && isExpanded) {
        activeHtml.push(`
          <div class="cat-row sub sub-span">
            <span class="swatch" style="background:${c.color}"></span>
            <span class="cat-label-wrap"><span class="cat-label">Replies</span></span>
            <span class="cat-tok num">${fmtTok(cats.agentReplies)}</span>
            <span class="cat-pct num">${fmtPct(cats.agentReplies, limit)}</span>
          </div>
          <div class="cat-row sub sub-span">
            <span class="swatch" style="background:${c.color}"></span>
            <span class="cat-label-wrap"><span class="cat-label">Thinking / reasoning</span></span>
            <span class="cat-tok num">${fmtTok(cats.agentThinking)}</span>
            <span class="cat-pct num">${fmtPct(cats.agentThinking, limit)}</span>
          </div>
        `);
      }
      if (c.key === 'toolCalls' && isExpanded) {
        activeHtml.push(`
          <div class="cat-row sub sub-span">
            <span class="swatch" style="background:${c.color}"></span>
            <span class="cat-label-wrap"><span class="cat-label">Tool outputs</span></span>
            <span class="cat-tok num">${fmtTok(cats.toolCallOutputs)}</span>
            <span class="cat-pct num">${fmtPct(cats.toolCallOutputs, limit)}</span>
          </div>
          <div class="cat-row sub sub-span">
            <span class="swatch" style="background:${c.color}"></span>
            <span class="cat-label-wrap"><span class="cat-label">Tool arguments</span></span>
            <span class="cat-tok num">${fmtTok(cats.toolCallArgs)}</span>
            <span class="cat-pct num">${fmtPct(cats.toolCallArgs, limit)}</span>
          </div>
        `);
      }
    }
    $('rows-active').innerHTML = activeHtml.join('');

    const chips = [
      `<span class="cat-chip" title="Uncached tokens sent on the latest planner turn"><span class="cat-chip-dot" style="background:var(--c-cache-delta)"></span>Uncached <span class="cat-chip-val num">${fmtTok(cats.sinceLastCache)}</span></span>`,
      `<span class="cat-chip" title="Remaining context window capacity"><span class="cat-chip-dot" style="background:var(--c-free)"></span>Free <span class="cat-chip-val num">${fmtTok(snap.freeTokens)}</span> (${fmtPct(snap.freeTokens, limit)})</span>`,
    ];

    if (cats.mcpDeferred > 0) {
      const target = hasSectionItems('sec-mcp', details);
      chips.push(
        `<span class="cat-chip${target ? ' clickable' : ''}"${target ? ' data-target="sec-mcp" role="button" tabindex="0"' : ''} title="Lazy MCP tool schemas on disk (0 active tokens until read)"><span class="cat-chip-dot" style="background:var(--c-mcp);opacity:0.55"></span>MCP def <span class="cat-chip-val num">${fmtTok(cats.mcpDeferred)}</span></span>`
      );
    }
    if (cats.skillsDeferred > 0) {
      const target = hasSectionItems('sec-skills', details);
      chips.push(
        `<span class="cat-chip${target ? ' clickable' : ''}"${target ? ' data-target="sec-skills" role="button" tabindex="0"' : ''} title="Unread SKILL.md bodies held on disk via progressive disclosure"><span class="cat-chip-dot" style="background:var(--c-skills);opacity:0.55"></span>Skills def <span class="cat-chip-val num">${fmtTok(cats.skillsDeferred)}</span></span>`
      );
    }
    if (cats.rulesDeferred > 0) {
      const target = hasSectionItems('sec-rules', details);
      chips.push(
        `<span class="cat-chip${target ? ' clickable' : ''}"${target ? ' data-target="sec-rules" role="button" tabindex="0"' : ''} title="On-demand rule files not yet triggered"><span class="cat-chip-dot" style="background:var(--c-rules);opacity:0.55"></span>Rules def <span class="cat-chip-val num">${fmtTok(cats.rulesDeferred)}</span></span>`
      );
    }

    $('rows-footer').innerHTML = chips.join('');
  }

  function renderTotalCost(snap) {
    const tc = snap?.totalCost;
    const showTotalCost = Boolean(tc && (tc.sessionCount > 0 || tc.totalTokens > 0));
    $('sec-total-cost').classList.toggle('hidden', !showTotalCost);
    if (!showTotalCost) return false;

    const allTime = tc.allTime || tc;
    const last30 = tc.last30Days || null;
    const activeRange = last30 && state.costRange === '30d' ? '30d' : 'all';
    const active = activeRange === '30d' && last30 ? last30 : allTime;

    $('count-total-cost').innerHTML = last30
      ? `30d <span class="cost-val">${esc(fmtUsd(last30.totalCostUsd))}</span> · All <span class="cost-val">${esc(fmtUsd(allTime.totalCostUsd))}</span>`
      : `${allTime.sessionCount} ${allTime.sessionCount === 1 ? 'session' : 'sessions'} · ${fmtTok(allTime.totalTokens)} · <span class="cost-val">${esc(fmtUsd(allTime.totalCostUsd))}</span>`;

    const periodPrompt = (p) => (p.inputTokens || 0) + (p.cachedTokens || 0);
    const periodCachePct = (p) => {
      if (typeof p.cacheHitRatio === 'number') return p.cacheHitRatio;
      const tot = periodPrompt(p);
      return tot > 0 ? Number(((p.cachedTokens / tot) * 100).toFixed(1)) : 0;
    };

    const compareCards = last30
      ? `
        <div class="cost-compare" role="group" aria-label="Cost period selection">
          <button type="button" class="cost-card${activeRange === '30d' ? ' active' : ''}" data-cost-range="30d" aria-pressed="${activeRange === '30d'}">
            <span class="cost-card-head">
              <span>Last 30 days</span>
              <span class="num">${last30.sessionCount}s</span>
            </span>
            <span class="cost-card-val num">${esc(fmtUsd(last30.totalCostUsd))}</span>
            <span class="cost-card-sub num">${fmtTok(last30.totalTokens)} · ${periodCachePct(last30)}% cache · ${fmtUsd((last30.totalCostUsd || 0) / 30)}/d</span>
            ${(last30.cavemanSavedUsd || 0) > 0 ? `<span class="caveman-cost-pill num">Caveman ~${esc(fmtUsd(last30.cavemanSavedUsd))} saved</span>` : ''}
          </button>
          <button type="button" class="cost-card${activeRange === 'all' ? ' active' : ''}" data-cost-range="all" aria-pressed="${activeRange === 'all'}">
            <span class="cost-card-head">
              <span>All time</span>
              <span class="num">${allTime.sessionCount}s</span>
            </span>
            <span class="cost-card-val num">${esc(fmtUsd(allTime.totalCostUsd))}</span>
            <span class="cost-card-sub num">${fmtTok(allTime.totalTokens)} · ${periodCachePct(allTime)}% cache · ${allTime.totalTurns}t</span>
            ${(allTime.cavemanSavedUsd || 0) > 0 ? `<span class="caveman-cost-pill num">Caveman ~${esc(fmtUsd(allTime.cavemanSavedUsd))} saved</span>` : ''}
          </button>
        </div>
      `
      : '';

    const periodLabel = activeRange === '30d' ? 'last 30 days' : 'all time';
    const modelRows = (active.byModel || [])
      .map((m) => `
        <div class="item-row" title="in ${fmtTok(m.inputTokens)} · cache ${fmtTok(m.cachedTokens)} · out ${fmtTok(m.outputTokens)} · ${m.sessions} ${m.sessions === 1 ? 'session' : 'sessions'}">
          <div class="item-main">
            <span class="item-name">${esc(m.label)}</span>
            <span class="badge">${m.turns} ${m.turns === 1 ? 'turn' : 'turns'}</span>
          </div>
          <div class="item-right">
            <span class="item-tok num">${fmtTok(m.totalTokens)}</span>
            <span class="item-cost num">${esc(fmtUsd(m.costUsd))}</span>
          </div>
        </div>
      `)
      .join('');

    $('body-total-cost').innerHTML = `
      ${compareCards}
      <div class="item-row">
        <div class="item-main"><span class="item-name">Sessions (${periodLabel})</span></div>
        <div class="item-right"><span class="item-tok num">${active.sessionCount} ${active.sessionCount === 1 ? 'session' : 'sessions'} · ${active.totalTurns} ${active.totalTurns === 1 ? 'turn' : 'turns'}</span></div>
      </div>
      <div class="item-row" title="Uncached input ${fmtTok(active.inputTokens)} · Cache read ${fmtTok(active.cachedTokens)} · Output ${fmtTok(active.outputTokens)}">
        <div class="item-main"><span class="item-name">Total tokens</span></div>
        <div class="item-right"><span class="item-tok num">${fmtTok(active.totalTokens)} (in ${fmtTok(active.inputTokens)} · cache ${fmtTok(active.cachedTokens)} · out ${fmtTok(active.outputTokens)})</span></div>
      </div>
      <div class="item-row" title="Input ${fmtUsd(active.inputCostUsd)} · Cache ${fmtUsd(active.cachedCostUsd)} · Output ${fmtUsd(active.outputCostUsd)}">
        <div class="item-main"><span class="item-name">Est. API cost</span></div>
        <div class="item-right"><span class="item-cost num">${esc(fmtUsd(active.totalCostUsd))}</span></div>
      </div>
      ${(active.cavemanSavedUsd || 0) > 0 || (active.cavemanSavedTokens || 0) > 0 ? `
      <div class="item-row" title="Estimated output API cost avoided by Caveman across ${periodLabel}">
        <div class="item-main">
          <span class="item-name">Caveman savings</span>
          <span class="badge warn">~${fmtTok(active.cavemanSavedTokens || 0)} tok</span>
        </div>
        <div class="item-right"><span class="caveman-cost-val num">~${esc(fmtUsd(active.cavemanSavedUsd || 0))}</span></div>
      </div>` : ''}
      ${modelRows ? `<div class="total-cost-subhead">By model (${periodLabel})</div>${modelRows}` : ''}
      <div class="caveman-note">Google API rates (pricing.json) · Stored locally in SQLite</div>
    `;
    return true;
  }

  function computeCavemanUsdSavings(snap) {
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

  function renderDetails(snap) {
    const d = snap.details;
    const allowed = snap.allowedFiles || {};
    let visibleSections = 0;

    // 0. Agent & model usage
    const modelUsage = d.modelUsage || [];
    $('sec-models').classList.toggle('hidden', modelUsage.length === 0);
    if (modelUsage.length > 0) {
      visibleSections++;
      const totalTurns = modelUsage.reduce((acc, m) => acc + (m.turns || 0), 0);
      const sessionCost = Number(snap.cost?.totalUsd) || modelUsage.reduce((acc, m) => acc + (m.costUsd || 0), 0);
      $('count-models').innerHTML = `${modelUsage.length} ${modelUsage.length === 1 ? 'model' : 'models'} · ${totalTurns} ${totalTurns === 1 ? 'turn' : 'turns'} · <span class="cost-val">${esc(fmtUsd(sessionCost))}</span>`;
      $('body-models').innerHTML = modelUsage
        .map((m) => {
          const pct = Math.min(100, Math.max(0, Number(m.tokenPercent) || 0));
          const subBadge = m.subagentTurns > 0
            ? `<span class="badge">${m.subagentTurns} sub</span>`
            : '';
          const r = m.rates || {};
          const rateNote = r.input != null
            ? ` · Rates/1M: $${r.input} in / $${r.cachedInput} cache / $${r.output} out`
            : '';
          const tip = `${m.label} (${m.id}) · ${m.turns} turns (${m.turnPercent}%) · Uncached in: ${fmtTok(m.inputTokens)}, Cache read: ${fmtTok(m.cachedTokens)}, Out: ${fmtTok(m.outputTokens)} · Est. API cost: ${fmtUsd(m.costUsd)} (in ${fmtUsd(m.inputCostUsd)}, cache ${fmtUsd(m.cachedCostUsd)}, out ${fmtUsd(m.outputCostUsd)})${rateNote}`;
          return `
            <div class="model-usage-item" title="${esc(tip)}">
              <div class="item-row">
                <div class="item-main">
                  <span class="item-name">${esc(m.label)}</span>
                  <span class="badge loaded">${m.turns} ${m.turns === 1 ? 'turn' : 'turns'}</span>
                  ${subBadge}
                </div>
                <div class="item-right">
                  <span class="item-tok num">${fmtTok(m.totalTokens)} · ${m.tokenPercent}%</span>
                </div>
              </div>
              <div class="model-usage-bar-wrap">
                <span class="turn-bar-bg"><span class="model-bar-fill" style="width:${pct.toFixed(1)}%"></span></span>
                <div class="model-usage-sub-row">
                  <span class="model-usage-sub num">in ${fmtTok(m.inputTokens)} · cache ${fmtTok(m.cachedTokens)} · out ${fmtTok(m.outputTokens)}</span>
                  <span class="item-cost num">${esc(fmtUsd(m.costUsd))}</span>
                </div>
              </div>
            </div>
          `;
        })
        .join('');
    }

    // 0a. Total cost (last 30 days + all-time local SQLite history)
    if (renderTotalCost(snap)) {
      visibleSections++;
    }

    // 0b. Caveman savings
    const cm = snap.caveman;
    const showCaveman = Boolean(cm && (cm.installed || cm.active));
    $('sec-caveman').classList.toggle('hidden', !showCaveman);
    if (showCaveman) {
      visibleSections++;
      const usd = computeCavemanUsdSavings(snap);
      const netSign = cm.netSavedTokens >= 0 ? '+' : '-';
      const netAbs = Math.abs(cm.netSavedTokens || 0);
      const netUsdSign = usd.netSavedUsd >= 0 ? '+' : '-';
      const hasRate = usd.outRatePer1M > 0;
      $('count-caveman').innerHTML = cm.active
        ? `~${fmtTok(cm.grossSavedTokens)} saved${usd.grossSavedUsd > 0 ? ` · <span class="cost-val">~${esc(fmtUsd(usd.grossSavedUsd))}</span>` : ''}`
        : 'off';
      const netClass = cm.netSavedTokens >= 0 ? 'loaded' : 'warn';
      $('body-caveman').innerHTML = `
        <div class="item-row">
          <div class="item-main">
            <span class="item-name">Mode</span>
            <span class="badge ${cm.active ? 'loaded' : ''}">${esc(cm.mode)}</span>
            ${cm.globalRuleActive ? '<span class="badge">always-on</span>' : ''}
          </div>
          <div class="item-right">
            <span class="item-tok num">${cm.ratePct}% prose target</span>
          </div>
        </div>
        <div class="item-row">
          <div class="item-main"><span class="item-name">Active replies</span></div>
          <div class="item-right"><span class="item-tok num">${cm.activeReplies} (${fmtTok(cm.activeProseTokens)} prose · ${fmtTok(cm.activeCodeTokens)} code)</span></div>
        </div>
        <div class="item-row">
          <div class="item-main"><span class="item-name">Est. output saved (gross)</span></div>
          <div class="item-right"><span class="item-tok num">~${fmtTok(cm.grossSavedTokens)} (${cm.effectiveReductionPct}%)${usd.grossSavedUsd > 0 ? ` · <span class="cost-val">~${esc(fmtUsd(usd.grossSavedUsd))}</span>` : ''}</span></div>
        </div>
        <div class="item-row">
          <div class="item-main"><span class="item-name">Caveman overhead (rule + skills)</span></div>
          <div class="item-right"><span class="item-tok num">${fmtTok(cm.overheadTokens)} (${fmtTok(cm.ruleTokens)} + ${fmtTok(cm.skillsIndexTokens)})${hasRate && usd.overheadUsd > 0 ? ` · ${esc(fmtUsd(usd.overheadUsd))}` : ''}</span></div>
        </div>
        <div class="item-row">
          <div class="item-main">
            <span class="item-name">Est. net savings</span>
            <span class="badge ${netClass}">${netSign}${fmtTok(netAbs)}</span>
            ${hasRate ? `<span class="badge ${usd.netSavedUsd >= 0 ? 'loaded' : 'warn'}">${netUsdSign}${esc(fmtUsd(Math.abs(usd.netSavedUsd)))}</span>` : ''}
          </div>
          <div class="item-right"><span class="item-tok num">vs ${fmtTok(cm.estimatedBaselineTokens)} baseline</span></div>
        </div>
        <div class="caveman-note">Estimated from prose tokens outside fenced code blocks at mode target rate${hasRate ? ` ($${usd.outRatePer1M.toFixed(2)}/1M eff. output rate)` : ''}, minus active rule &amp; skill index overhead.</div>
      `;
    }

    // 1. Tool calls (heaviest)
    const toolsCount = d.totalToolCalls || d.heavyToolCalls.length;
    $('sec-tools').classList.toggle('hidden', toolsCount === 0);
    if (toolsCount > 0) visibleSections++;
    $('count-tools').textContent = String(toolsCount);
    $('body-tools').innerHTML = d.heavyToolCalls
      .map((t) => {
        const canOpen = t.path && allowed[t.path];
        return `
          <div class="item-row">
            <div class="item-main">
              <span class="item-name" title="${esc(t.label)}">${esc(t.label)}</span>
              <span class="badge">step ${t.stepIndex}</span>
            </div>
            <div class="item-right">
              <span class="item-tok num">${fmtTok(t.tokens)}</span>
              ${canOpen ? `<button type="button" class="open-btn" data-open-file="${esc(t.path)}" title="Open file">${OPEN_ICON}</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');

    // 2. MCP tools (preserve inner server <details> open states)
    const openServers = new Set(
      [...$('body-mcp').querySelectorAll('details[open]')].map((el) => el.dataset.server)
    );
    $('sec-mcp').classList.toggle('hidden', d.mcpServers.length === 0);
    if (d.mcpServers.length > 0) visibleSections++;
    $('count-mcp').textContent = String(d.totalMcpTools);
    $('body-mcp').innerHTML = d.mcpServers
      .map((srv) => {
        const isOpen = openServers.has(srv.name) ? ' open' : '';
        const statusBadge = srv.disabled
          ? '<span class="badge warn">disabled</span>'
          : `<span class="badge">${srv.toolCount} tools</span>`;
        const toolsHtml = srv.tools
          .map((t) => {
            const canOpen = t.path && allowed[t.path];
            return `
              <div class="item-row">
                <div class="item-main">
                  <span class="item-name">${esc(t.name)}</span>
                  ${t.loaded ? '<span class="badge loaded">loaded</span>' : ''}
                </div>
                <div class="item-right">
                  <span class="item-tok num">${fmtTok(t.tokens)}</span>
                  ${canOpen ? `<button type="button" class="open-btn" data-open-file="${esc(t.path)}" title="Open schema">${OPEN_ICON}</button>` : ''}
                </div>
              </div>
            `;
          })
          .join('');
        return `
          <details class="mcp-server" data-server="${esc(srv.name)}"${isOpen}>
            <summary>
              <span class="item-main">
                <span class="item-name">${esc(srv.name)}</span>
                ${statusBadge}
              </span>
              <span class="item-tok num">${fmtTok(srv.deferredTokens + srv.loadedTokens)} def</span>
            </summary>
            <div class="mcp-tools-list">${toolsHtml || '<div class="acc-empty">No cached tool schemas.</div>'}</div>
          </details>
        `;
      })
      .join('');

    // 3. Rules & memory
    $('sec-rules').classList.toggle('hidden', d.rules.length === 0);
    if (d.rules.length > 0) visibleSections++;
    $('count-rules').textContent = String(d.rules.length);
    $('body-rules').innerHTML = d.rules
      .map((r) => {
        const canOpen = r.path && allowed[r.path];
        return `
          <div class="item-row">
            <div class="item-main">
              <span class="item-name" title="${esc(r.path)}">${esc(r.label)}</span>
              <span class="badge">${esc(r.scope)}</span>
              ${r.loaded ? '<span class="badge loaded">active</span>' : ''}
            </div>
            <div class="item-right">
              <span class="item-tok num">${fmtTok(r.tokens)}</span>
              ${canOpen ? `<button type="button" class="open-btn" data-open-file="${esc(r.path)}" title="Open rule">${OPEN_ICON}</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');

    // 4. Skills (loaded first, then sorted by bodyTokens)
    const sortedSkills = [...d.skills].sort(
      (a, b) => Number(b.loaded) - Number(a.loaded) || b.bodyTokens - a.bodyTokens
    );
    $('sec-skills').classList.toggle('hidden', sortedSkills.length === 0);
    if (sortedSkills.length > 0) visibleSections++;
    $('count-skills').textContent = String(sortedSkills.length);
    $('body-skills').innerHTML = sortedSkills
      .map((sk) => {
        const canOpen = sk.path && allowed[sk.path];
        const tokLabel = sk.loaded
          ? `${fmtTok(sk.indexTokens)} idx · ${fmtTok(sk.bodyTokens)} read`
          : `${fmtTok(sk.indexTokens)} idx · ${fmtTok(sk.bodyTokens)} def`;
        return `
          <div class="item-row">
            <div class="item-main">
              <span class="item-name">${esc(sk.name)}</span>
              <span class="badge">${esc(sk.scope)}</span>
              ${sk.loaded ? '<span class="badge loaded">loaded</span>' : ''}
            </div>
            <div class="item-right">
              <span class="item-tok num">${tokLabel}</span>
              ${canOpen ? `<button type="button" class="open-btn" data-open-file="${esc(sk.path)}" title="Open SKILL.md">${OPEN_ICON}</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');

    // 5. Agents & subagents
    const agentRows = [];
    for (const sub of d.spawnedSubagents) {
      const stats = sub.stats
        ? `${sub.stats.steps} steps · ${fmtTok(sub.stats.promptTokens)}`
        : 'spawned';
      const subModelLabel = sub.stats?.modelLabel || (sub.model && sub.model !== 'inherit' ? sub.model : '');
      agentRows.push(`
        <div class="item-row">
          <div class="item-main">
            <span class="item-name">${esc(sub.role || sub.typeName)}</span>
            <span class="badge loaded">${esc(sub.typeName)}</span>
            ${subModelLabel ? `<span class="badge">${esc(subModelLabel)}</span>` : ''}
          </div>
          <div class="item-right">
            <span class="item-tok num">${stats}</span>
            ${sub.conversationId ? `<button type="button" class="open-btn" data-open-conv="${esc(sub.conversationId)}" title="Open subagent conversation">${OPEN_ICON}</button>` : ''}
          </div>
        </div>
      `);
    }
    for (const ag of d.customAgents) {
      const canOpen = ag.path && allowed[ag.path];
      agentRows.push(`
        <div class="item-row">
          <div class="item-main">
            <span class="item-name">${esc(ag.name)}</span>
            <span class="badge">${esc(ag.scope)}</span>
          </div>
          <div class="item-right">
            <span class="item-tok num">${fmtTok(ag.tokens)}</span>
            ${canOpen ? `<button type="button" class="open-btn" data-open-file="${esc(ag.path)}" title="Open agent definition">${OPEN_ICON}</button>` : ''}
          </div>
        </div>
      `);
    }
    const agentsTotal = d.spawnedSubagents.length + d.customAgents.length;
    $('sec-agents').classList.toggle('hidden', agentsTotal === 0);
    if (agentsTotal > 0) visibleSections++;
    $('count-agents').textContent = String(agentsTotal);
    $('body-agents').innerHTML = agentRows.join('');

    // 6. Artifacts
    $('sec-artifacts').classList.toggle('hidden', d.artifacts.length === 0);
    if (d.artifacts.length > 0) visibleSections++;
    $('count-artifacts').textContent = String(d.artifacts.length);
    $('body-artifacts').innerHTML = d.artifacts
      .map((a) => {
        const canOpen = a.path && allowed[a.path];
        return `
          <div class="item-row">
            <div class="item-main">
              <span class="item-name">${esc(a.name)}</span>
            </div>
            <div class="item-right">
              <span class="item-tok num">${fmtTok(a.tokens)}</span>
              ${canOpen ? `<button type="button" class="open-btn" data-open-file="${esc(a.path)}" title="Open artifact">${OPEN_ICON}</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');

    // 7. Context growth sparkline & turns
    const turns = d.turnsHistory || [];
    $('sec-growth').classList.toggle('hidden', turns.length === 0);
    if (turns.length > 0) {
      visibleSections++;
      $('count-growth').textContent = `${turns.length} ${turns.length === 1 ? 'turn' : 'turns'}`;
      const maxPrompt = Math.max(1, ...turns.map((t) => t.promptTokens));
      const w = 320;
      const h = 68;
      const pts = turns
        .map((t, i) => {
          const x = turns.length === 1 ? w / 2 : (i / (turns.length - 1)) * (w - 8) + 4;
          const y = h - 6 - (t.promptTokens / maxPrompt) * (h - 14);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');
      const areaPts = turns.length > 1
        ? `4,${h - 4} ${pts} ${(w - 4).toFixed(1)},${h - 4}`
        : '';
      const dots = turns
        .filter((t) => t.compacted)
        .map((t) => {
          const idx = turns.indexOf(t);
          const x = turns.length === 1 ? w / 2 : (idx / (turns.length - 1)) * (w - 8) + 4;
          const y = h - 6 - (t.promptTokens / maxPrompt) * (h - 14);
          return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="var(--c-mcp)"/>`;
        })
        .join('');

      const chartSvg = `
        <svg class="growth-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
          ${areaPts ? `<polygon points="${areaPts}" fill="color-mix(in srgb, var(--c-messages) 14%, transparent)"/>` : ''}
          ${turns.length > 1 ? `<polyline points="${pts}" fill="none" stroke="var(--c-messages)" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round"/>` : ''}
          ${dots}
        </svg>
      `;

      const listHtml = [...turns]
        .reverse()
        .slice(0, 20)
        .map((t) => {
          const pct = Math.min(100, (t.promptTokens / maxPrompt) * 100);
          return `
            <div class="turn-row">
              <span>step ${t.stepIndex}</span>
              <span class="turn-bar-bg"><span class="turn-bar-fill${t.compacted ? ' compacted' : ''}" style="width:${pct.toFixed(1)}%"></span></span>
              <span>${fmtTok(t.promptTokens)}${t.compacted ? ' · compacted' : ''}</span>
            </div>
          `;
        })
        .join('');

      $('body-growth').innerHTML = `${chartSvg}<div class="growth-turns">${listHtml}</div>`;
    }

    $('accordions').classList.toggle('hidden', visibleSections === 0);
  }

  function render(snap) {
    state.snap = snap;
    $('loading').classList.add('hidden');

    if (!snap || !snap.found) {
      $('panel').classList.add('hidden');
      $('empty').classList.remove('hidden');
      return;
    }

    $('empty').classList.add('hidden');
    $('panel').classList.remove('hidden');

    $('used-pct').textContent = `${snap.usedPercent}% used`;
    $('used-tok').textContent = fmtTok(snap.usedTokens);

    const cpCount = snap.compaction?.count || 0;
    const cpSaved = snap.compaction?.totalSavedTokens || 0;
    const cpPill = $('checkpoint-pill');
    const hasCp = cpCount > 0;
    if (hasCp) {
      cpPill.textContent = `${cpCount} ${cpCount === 1 ? 'compaction' : 'compactions'} · ${fmtTok(cpSaved)} saved`;
      cpPill.classList.remove('hidden');
    } else {
      cpPill.textContent = '';
      cpPill.classList.add('hidden');
    }

    const cm = snap.caveman;
    const cmPill = $('caveman-pill');
    const hasCm = Boolean(cm && (cm.installed || cm.active));
    if (cmPill) {
      if (hasCm) {
        cmPill.classList.remove('hidden');
        cmPill.classList.toggle('off', !cm.active);
        if (cm.active) {
          const usd = computeCavemanUsdSavings(snap);
          const usdTag = usd.grossSavedUsd > 0 ? ` (~${fmtUsd(usd.grossSavedUsd)})` : '';
          const usdTip = usd.outRatePer1M > 0
            ? ` · Est. USD saved: ~${fmtUsd(usd.grossSavedUsd)} (net ${usd.netSavedUsd >= 0 ? '+' : '-'}${fmtUsd(Math.abs(usd.netSavedUsd))})`
            : '';
          cmPill.textContent = `Caveman · ~${fmtTok(cm.grossSavedTokens)} saved${usdTag}`;
          cmPill.title = `Mode: ${cm.mode} (${cm.ratePct}% prose target) · Gross saved: ~${fmtTok(cm.grossSavedTokens)} · Overhead: ${fmtTok(cm.overheadTokens)} · Net: ${cm.netSavedTokens >= 0 ? '+' : '-'}${fmtTok(Math.abs(cm.netSavedTokens))}${usdTip}`;
        } else {
          cmPill.textContent = 'Caveman · off';
          cmPill.title = `Caveman installed (mode: off) · Skill index overhead: ${fmtTok(cm.overheadTokens)}`;
        }
      } else {
        cmPill.textContent = '';
        cmPill.classList.add('hidden');
      }
    }

    const metaStrip = $('meta-strip');
    if (metaStrip) {
      metaStrip.classList.toggle('hidden', !hasCp && !hasCm);
    }

    $('limit-tok').textContent = fmtLimit(snap.contextLimit);
    const ratioGroup = $('ratio-group');
    if (ratioGroup) {
      const modelName = snap.model?.label || snap.model?.id || 'Active model';
      const maxExact = Number(snap.contextLimit || 256000).toLocaleString('en-US');
      const rawMax = Number(snap.modelMaxTokens || 0);
      const rawNote = rawMax > (snap.contextLimit || 0) ? ` (model max ${fmtLimit(rawMax)})` : '';
      ratioGroup.title = `${modelName} · ${maxExact} Antigravity limit${rawNote}`;
    }

    renderVisuals(snap);
    renderTopEfficiency(snap);
    renderCategoryRows(snap);
    renderDetails(snap);
  }

  // ---------- Polling ----------
  async function poll(force = false) {
    const isHosted = window.parent !== window;
    const conv = (
      window.sidecar?.conversationId ||
      new URLSearchParams(location.search).get('conversationId') ||
      ''
    ).trim();

    if (conv !== state.lastConvId) {
      state.lastConvId = conv;
      state.etag = '';
      state.expandedInline.clear();
    }

    if (isHosted && !conv) {
      state.etag = '';
      render({ conversationId: null, found: false });
      return;
    }

    const qs = new URLSearchParams();
    if (conv) qs.set('conversationId', conv);
    if (isHosted) qs.set('hosted', '1');
    if (state.workspaces.length) qs.set('workspaces', state.workspaces.join('|'));
    if (!force && state.etag) qs.set('etag', state.etag);

    try {
      const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
      const res = await f(`/api/context?${qs.toString()}`, { method: 'GET' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (data.unchanged) return;
      state.etag = data.etag || '';
      render(data);
    } catch {
      // keep current UI state on transient sidecar reconnect
    }
  }

  function schedulePoll() {
    clearTimeout(state.timer);
    const delay = document.hidden ? 6000 : POLL_MS;
    state.timer = setTimeout(async () => {
      await poll(false);
      schedulePoll();
    }, delay);
  }

  // ---------- Event Wiring ----------
  function activateClickableRow(row) {
    if (row.dataset.expand) {
      const grp = row.dataset.expand;
      if (state.expandedInline.has(grp)) state.expandedInline.delete(grp);
      else state.expandedInline.add(grp);
      if (state.snap) renderCategoryRows(state.snap);
    }
    if (row.dataset.target) {
      jumpToSection(row.dataset.target);
    }
  }

  $('view-bar-btn').addEventListener('click', () => {
    state.viewMode = 'bar';
    localStorage.setItem('context_panel_view', 'bar');
    if (state.snap) renderVisuals(state.snap);
  });

  $('view-grid-btn').addEventListener('click', () => {
    state.viewMode = 'grid';
    localStorage.setItem('context_panel_view', 'grid');
    if (state.snap) renderVisuals(state.snap);
  });

  document.addEventListener('click', (e) => {
    const fileBtn = e.target.closest('[data-open-file]');
    if (fileBtn) {
      e.stopPropagation();
      openFile(fileBtn.dataset.openFile);
      return;
    }
    const convBtn = e.target.closest('[data-open-conv]');
    if (convBtn) {
      e.stopPropagation();
      openConversation(convBtn.dataset.openConv);
      return;
    }
    const costBtn = e.target.closest('[data-cost-range]');
    if (costBtn) {
      state.costRange = costBtn.dataset.costRange === 'all' ? 'all' : '30d';
      try {
        localStorage.setItem('context_panel_cost_range', state.costRange);
      } catch {}
      if (state.snap) renderTotalCost(state.snap);
      return;
    }
    const row = e.target.closest('.cat-row.clickable, [data-target]');
    if (row) activateClickableRow(row);
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest?.('.cat-row.clickable');
    if (row) {
      e.preventDefault();
      activateClickableRow(row);
    }
  });

  document.addEventListener('mouseover', (e) => {
    const el = e.target.closest('[data-cat]');
    const next = el ? el.dataset.cat : null;
    if (next !== state.hoverKey) applyHoverHighlight(next);
  });
  document.addEventListener('mouseleave', () => applyHoverHighlight(null));

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      poll(false);
    }
    schedulePoll();
  });

  if (window.sidecar?.onWorkspaceChange) {
    window.sidecar.onWorkspaceChange((uris) => {
      state.workspaces = Array.isArray(uris) ? uris : [];
      state.etag = '';
      poll(true);
    });
  }

  // Initial boot
  (async () => {
    if (window.sidecar?.getWorkspaceUris) {
      try {
        state.workspaces = await window.sidecar.getWorkspaceUris();
      } catch {}
    }
    await poll(true);
    schedulePoll();
  })();
})();
