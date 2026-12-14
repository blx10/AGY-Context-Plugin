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

  const PLAN_PRESETS = {
    free: { label: 'Free', weeklyUsd: 15, fiveHourUsd: 3 },
    pro: { label: 'Pro', weeklyUsd: 100, fiveHourUsd: 20 },
    ultra: { label: 'Ultra', weeklyUsd: 500, fiveHourUsd: 100 },
  };

  const savedCostRange = localStorage.getItem('context_panel_cost_range');
  const savedCostUnit = localStorage.getItem('context_panel_cost_unit');
  const savedCostBilling = localStorage.getItem('context_panel_cost_billing');
  const savedAccountFilter = localStorage.getItem('context_panel_account_filter') || 'all';
  const savedMainTab = localStorage.getItem('context_panel_main_tab');
  const savedPlanMode = localStorage.getItem('context_panel_plan_mode');
  const savedCustomWeekly = Number(localStorage.getItem('context_panel_custom_weekly')) || 100;
  const savedQhGroup = localStorage.getItem('context_panel_qh_group');
  const savedQhWindow = localStorage.getItem('context_panel_qh_window');
  const savedCmpView = localStorage.getItem('context_panel_cmp_view');
  const savedCmpMetric = localStorage.getItem('context_panel_cmp_metric');
  const savedLang = localStorage.getItem('context_panel_lang');
  const rawSavedFontScale = Number(localStorage.getItem('context_panel_font_scale'));
  const MAX_FONT_SCALE = 4;
  const initialFontScale =
    Number.isFinite(rawSavedFontScale) && rawSavedFontScale >= 1
      ? Math.min(MAX_FONT_SCALE, rawSavedFontScale)
      : 1;

  const I18N = {
    tr: {
      tabBreakdown: 'Dağılım',
      tabCost: 'Maliyet',
      tabTools: 'Araçlar',
      tabInspections: 'Detaylar',
      allAccounts: 'Tüm hesaplar',
      allShort: 'Tümü',
      acctFilter: 'Hesap filtresi',
      noAccounts: 'Henüz kayıtlı hesap yok',
      settings: 'Ayarlar',
      unit: 'Birim',
      lang: 'Dil',
      font: 'Punto',
      plan: 'Plan',
      refresh: 'Yenile',
      quota: 'Kota',
      payg: 'PAYG',
      periodSession: 'Bu konuşma',
      periodSessionShort: 'Konuşma',
      periodToday: 'Bugün',
      periodTodayShort: 'Bugün',
      period7d: 'Son 7 gün',
      period7dShort: '7g',
      period30d: 'Son 30 gün',
      period30dShort: '30g',
      periodAll: 'Tüm zamanlar',
      periodAllShort: 'Tümü',
      noCostData: 'Henüz maliyet verisi yok.',
      noPaygPeriod: 'Bu dönem için PAYG API kullanımı yok.',
      noQuotaPeriod: 'Bu dönem için kotalı plan kullanımı yok.',
      topConvs: 'En maliyetli konuşmalar',
      volume: 'Hacim',
      turns: 'tur',
      turn: 'tur',
      apiEquiv: 'API karşılığı',
      quotaEquiv: 'Kota karşılığı',
      kpiCache: 'Önbellek',
      kpiSession: 'Oturum',
      kpiEfficiency: 'Verim',
      kpiHeadroom: 'Boş alan',
      qhTitle: 'Kota Verimi',
      qhWeekly: 'Haftalık',
      qh5h: '5 saatlik',
      qhWin7d: '7g',
      qhEmpty: 'Henüz kayıtlı döngü yok. Canlı kota geldikçe kaydedilir.',
      qhGathering: 'Referans toplanıyor',
      qhDown: 'Azaldı',
      qhUp: 'Arttı',
      qhSame: 'Aynı',
      qhLow: 'düşük (<5%)',
      qhCurrCycle: 'Bu döngü (Tok / 1%)',
      qhEstFull: 'Tahmini %100 Bütçe',
      qhAvg: 'Ort',
      qhSampleAbbr: 'ö.',
      qhColCycle: 'Döngü',
      qhColQuota: 'Kota',
      qhColTok: 'Tok',
      qhColRate: 'Tok/1%',
      qhColFull: '100%$',
      qhColDelta: 'Fark',
      qhActive: 'aktif',
      qhFoot: '±%5 stabil · <%5 ortalamaya katılmaz',
      burnEtaPrefix: '⚡ ~',
      burnEtaTip: 'Mevcut hızla kota tükenme tahmini',
      expandAll: 'Tümünü aç',
      collapseAll: 'Tümünü kapat',
      allDrilldowns: 'Tüm detaylar',
      planSetupTitle: 'Planınızı seçin',
      planSetupDesc: 'Henüz yeterli kota verisi yok. Kota % hesaplaması için planınızı seçin:',
      cmpTitle: 'Verim Kıyaslama',
      cmpModels: 'Model',
      cmpModes: 'Mod',
      cmpRaw: 'Tok/1%',
      cmpBilled: 'Ağır./1%',
      cmpRawPayg: 'Tok/$',
      cmpBilledPayg: 'Ağır./$',
      cmpColName: 'Model / Mod',
      cmpColRate: 'Verim',
      cmpColCache: 'Önbel.',
      cmpColTurn: '$/tur',
      cmpColQuota: 'Kota',
      cmpColTurns: 'Tur',
      cmpSingle: 'Tek Model',
      cmpOrch: 'Orchestrator',
      cmpMulti: 'Çoklu Model',
      cmpExact: 'gerçek',
      cmpEst: 'tahmin',
      cmpEmpty: 'Bu dönem için kıyaslanacak model verisi yok.',
      cmpFootExact: 'gerçek = saf kota düşüşünden ölçüldü · ~ = havuz $/1% tahmini',
      cmpFootEst: '~ = havuz $/1% tahmini · canlı kota düştükçe gerçek ölçüm eklenir',
    },
    en: {
      tabBreakdown: 'Breakdown',
      tabCost: 'Cost',
      tabTools: 'Tools',
      tabInspections: 'Inspections',
      allAccounts: 'All accounts',
      allShort: 'All',
      acctFilter: 'Account filter',
      noAccounts: 'No accounts recorded yet',
      settings: 'Settings',
      unit: 'Unit',
      lang: 'Lang',
      font: 'Font',
      plan: 'Plan',
      refresh: 'Refresh',
      quota: 'Quota',
      payg: 'PAYG',
      periodSession: 'This conv',
      periodSessionShort: 'Conv',
      periodToday: 'Today',
      periodTodayShort: 'Today',
      period7d: 'Last 7 days',
      period7dShort: '7d',
      period30d: 'Last 30 days',
      period30dShort: '30d',
      periodAll: 'All time',
      periodAllShort: 'All',
      noCostData: 'No cost data recorded yet.',
      noPaygPeriod: 'No Pay-as-you-go API usage in this period.',
      noQuotaPeriod: 'No quota plan usage in this period.',
      topConvs: 'Top conversations',
      volume: 'Volume',
      turns: 'turns',
      turn: 'turn',
      apiEquiv: 'API-equivalent',
      quotaEquiv: 'Quota equiv.',
      kpiCache: 'Cache hit',
      kpiSession: 'Session',
      kpiEfficiency: 'Efficiency',
      kpiHeadroom: 'Headroom',
      qhTitle: 'Quota Efficiency',
      qhWeekly: 'Weekly',
      qh5h: '5-hour',
      qhWin7d: '7d',
      qhEmpty: 'No quota cycles recorded yet. Captured automatically from live quota.',
      qhGathering: 'Gathering baseline',
      qhDown: 'Down',
      qhUp: 'Up',
      qhSame: 'Flat',
      qhLow: 'low (<5%)',
      qhCurrCycle: 'Current (Tok / 1%)',
      qhEstFull: 'Est. 100% Budget',
      qhAvg: 'Avg',
      qhSampleAbbr: 'cy.',
      qhColCycle: 'Cycle',
      qhColQuota: 'Quota',
      qhColTok: 'Tok',
      qhColRate: 'Tok/1%',
      qhColFull: '100%$',
      qhColDelta: 'Δ',
      qhActive: 'live',
      qhFoot: '±5% stable · <5% excluded from baseline',
      burnEtaPrefix: '⚡ ~',
      burnEtaTip: 'Estimated depletion at current pace',
      expandAll: 'Expand all',
      collapseAll: 'Collapse all',
      allDrilldowns: 'All drill-downs',
      planSetupTitle: 'Select your plan',
      planSetupDesc: 'Not enough quota data yet. Pick your plan for Quota % estimates:',
      cmpTitle: 'Efficiency Compare',
      cmpModels: 'Models',
      cmpModes: 'Modes',
      cmpRaw: 'Tok/1%',
      cmpBilled: 'Billed/1%',
      cmpRawPayg: 'Tok/$',
      cmpBilledPayg: 'Billed/$',
      cmpColName: 'Model / Mode',
      cmpColRate: 'Rate',
      cmpColCache: 'Cache',
      cmpColTurn: '$/turn',
      cmpColQuota: 'Quota',
      cmpColTurns: 'Turns',
      cmpSingle: 'Single Model',
      cmpOrch: 'Orchestrator',
      cmpMulti: 'Multi-Model',
      cmpExact: 'exact',
      cmpEst: 'est',
      cmpEmpty: 'No model data to compare for this period.',
      cmpFootExact: 'exact = measured from pure quota ticks · ~ = pool $/1% estimate',
      cmpFootEst: '~ = pool $/1% estimate · exact samples auto-record as live quota ticks',
    },
  };

  const state = {
    etag: '',
    snap: null,
    workspaces: [],
    lang: savedLang === 'en' ? 'en' : 'tr',
    fontScale: initialFontScale,
    viewMode: localStorage.getItem('context_panel_view') === 'grid' ? 'grid' : 'bar',
    mainTab: ['breakdown', 'cost', 'tools', 'inspections'].includes(savedMainTab) ? savedMainTab : 'breakdown',
    costRange: ['session', 'today', '7d', '30d', 'all'].includes(savedCostRange) ? savedCostRange : 'session',
    costUnit: savedCostUnit === 'usd' ? 'usd' : 'quota',
    costBilling: ['auto', 'quota', 'payg'].includes(savedCostBilling) ? savedCostBilling : 'auto',
    quotaHistGroup: savedQhGroup === '3p' ? '3p' : 'gemini',
    quotaHistWindow: savedQhWindow === '5h' ? '5h' : 'weekly',
    cmpView: savedCmpView === 'strategies' ? 'strategies' : 'models',
    cmpMetric: savedCmpMetric === 'billed' ? 'billed' : 'tok',
    planMode: ['auto', 'free', 'pro', 'ultra', 'custom'].includes(savedPlanMode) ? savedPlanMode : 'auto',
    planConfigured: Boolean(savedPlanMode),
    customWeeklyUsd: Math.max(5, savedCustomWeekly),
    settingsOpen: false,
    periodPickerOpen: false,
    accountFilter: savedAccountFilter || 'all',
    accountPickerOpen: false,
    lastConvId: '',
    guidanceHistory: [],
    guidanceHistoryConvId: '',
    guidanceHistoryOpen: false,
    expandedInline: new Set(), // 'agent' | 'tools'
    hoverKey: null,
    timer: null,
    updateState: null,
    updateDismissed: false,
    updateRestarting: false,
  };

  function t(key) {
    return (I18N[state.lang] && I18N[state.lang][key]) || I18N.en[key] || key;
  }

  function applyStaticI18n() {
    const map = {
      breakdown: t('tabBreakdown'),
      cost: t('tabCost'),
      tools: t('tabTools'),
      inspections: t('tabInspections'),
    };
    document.querySelectorAll('[data-main-tab]').forEach((btn) => {
      const k = btn.dataset.mainTab;
      if (map[k]) btn.textContent = map[k];
    });
    const drillLabel = document.querySelector('#pane-inspections .acc-toolbar > span');
    if (drillLabel) drillLabel.textContent = t('allDrilldowns');
    const toggleAll = $('toggle-all-acc');
    if (toggleAll) {
      const expanded = toggleAll.getAttribute('aria-expanded') === 'true';
      toggleAll.textContent = expanded ? t('collapseAll') : t('expandAll');
    }
  }

  function applyFontScale(nextScale, persist = true) {
    const raw = Number.isFinite(nextScale) && nextScale >= 1
      ? Math.min(MAX_FONT_SCALE, nextScale)
      : 1;
    const scale = Math.round(raw * 100) / 100;
    state.fontScale = scale;
    document.documentElement.style.setProperty('--font-scale', String(scale));
    document.documentElement.style.fontSize = `${16 * scale}px`;
    const upBtn = $('font-scale-up-btn');
    if (upBtn) upBtn.disabled = scale >= MAX_FONT_SCALE;
    const downBtn = $('font-scale-down-btn');
    if (downBtn) downBtn.disabled = scale <= 1;
    const resetBtn = $('font-scale-reset-btn');
    if (resetBtn) {
      resetBtn.disabled = scale <= 1;
      resetBtn.textContent = `${scale.toFixed(scale % 1 === 0 ? 0 : 2)}×`;
    }
    if (persist) {
      try {
        localStorage.setItem('context_panel_font_scale', String(scale));
      } catch {}
    }
  }

  applyFontScale(state.fontScale, false);
  applyStaticI18n();

  function getActivePlan(snap) {
    const cal = snap?.quotaCalibration || {
      detectedPlan: 'Pro',
      weeklyBudgetUsd: 100,
      fiveHourBudgetUsd: 20,
      confidence: 'default',
      sampleNote: 'Default Pro estimate ($100/wk)',
    };
    if (state.planMode === 'auto') {
      return {
        mode: 'auto',
        label: cal.detectedPlan || 'Pro',
        tag: cal.confidence === 'calibrated' ? 'auto' : 'est.',
        weeklyUsd: Math.max(5, Number(cal.weeklyBudgetUsd) || 100),
        fiveHourUsd: Math.max(1, Number(cal.fiveHourBudgetUsd) || 20),
        note: cal.sampleNote || '',
      };
    }
    if (state.planMode === 'custom') {
      const w = Math.max(5, Number(state.customWeeklyUsd) || 100);
      return {
        mode: 'custom',
        label: `Custom $${Math.round(w)}/wk`,
        tag: 'manual',
        weeklyUsd: w,
        fiveHourUsd: w / 5,
        note: `Manual weekly budget: $${w.toFixed(0)}/wk · $${(w / 5).toFixed(0)}/5h`,
      };
    }
    const preset = PLAN_PRESETS[state.planMode] || PLAN_PRESETS.pro;
    return {
      mode: state.planMode,
      label: preset.label,
      tag: 'manual',
      weeklyUsd: preset.weeklyUsd,
      fiveHourUsd: preset.fiveHourUsd,
      note: `${preset.label} preset: $${preset.weeklyUsd}/wk · $${preset.fiveHourUsd}/5h`,
    };
  }

  function fmtQuotaPct(usd, budget, suffix = '') {
    const val = Number(usd) || 0;
    const b = Math.max(0.01, Number(budget) || 1);
    const pct = (val / b) * 100;
    const str = pct < 0.1 && pct > 0 ? '<0.1%' : pct >= 100 ? `${pct.toFixed(0)}%` : `${pct.toFixed(1)}%`;
    return suffix ? `${str} ${suffix}` : str;
  }

  function fmtResetCountdown(iso) {
    if (!iso) return 'full';
    const ms = Date.parse(iso) - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return 'soon';
    const totalMin = Math.round(ms / 60000);
    if (totalMin >= 1410) return `${Math.round(totalMin / 1440)}d`;
    if (totalMin >= 60) return `${Math.round(totalMin / 60)}h`;
    return `${totalMin}m`;
  }

  function setMainTab(tab) {
    state.mainTab = ['breakdown', 'cost', 'tools', 'inspections'].includes(tab) ? tab : 'breakdown';
    try {
      localStorage.setItem('context_panel_main_tab', state.mainTab);
    } catch {}
    document.querySelectorAll('[data-main-tab]').forEach((btn) => {
      const on = btn.dataset.mainTab === state.mainTab;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', String(on));
    });
    ['breakdown', 'cost', 'tools', 'inspections'].forEach((id) => {
      const pane = $(`pane-${id}`);
      if (pane) pane.classList.toggle('hidden', id !== state.mainTab);
    });
  }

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

  function trPctAccSuffix(pct) {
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

  function fmtUsd(amount) {
    const v = Number(amount) || 0;
    if (v <= 0) return '$0.00';
    if (v < 0.0001) return '<$0.0001';
    if (v < 0.01) return `$${v.toFixed(4)}`;
    if (v < 1) return `$${v.toFixed(3)}`;
    return `$${v.toFixed(2)}`;
  }

  function fmtUsdSigned(amount) {
    const val = Number(amount) || 0;
    return `${val >= 0 ? '+' : '-'}${fmtUsd(Math.abs(val))}`;
  }

  function recordGuidanceHistory(snap, tips) {
    const convId = snap?.conversationId || '';
    if (!convId) return [];
    const storageKey = `context_panel_guidance_history:${convId}`;

    if (state.guidanceHistoryConvId !== convId) {
      state.guidanceHistoryConvId = convId;
      let loaded = [];
      try {
        const raw = localStorage.getItem(storageKey);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) loaded = parsed;
        }
      } catch {}
      if (loaded.length === 0) {
        const turns = snap.details?.turnsHistory || [];
        for (const t of turns) {
          if (t.compacted) {
            loaded.push({
              kind: 'compaction',
              tone: 'good',
              title: `Compacted at step ${t.stepIndex}`,
              detail: `${fmtTok(t.promptTokens)} prompt after compaction`,
              step: t.stepIndex || 0,
              at: Date.now(),
            });
          }
        }
      }
      state.guidanceHistory = loaded.slice(-25);
    }

    let changed = false;
    const hasActiveToolHeavy = Array.isArray(tips) && tips.some((t) => t.kind === 'tool-heavy');
    if (!hasActiveToolHeavy && state.guidanceHistory.length > 0) {
      const filtered = state.guidanceHistory.filter(
        (h) =>
          !(
            h?.kind === 'tool-heavy' &&
            /^(Tool outputs use |Araç çıktıları bağlamın %)/.test(String(h.title || ''))
          )
      );
      if (filtered.length !== state.guidanceHistory.length) {
        state.guidanceHistory = filtered;
        changed = true;
      }
    }
    const step = Number(snap.stepCount) || 0;
    for (const tip of tips || []) {
      const kind = tip.kind || tip.title;
      const prevSame = [...state.guidanceHistory].reverse().find((h) => h.kind === kind);
      if (!prevSame || prevSame.title !== tip.title) {
        state.guidanceHistory.push({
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

    if (state.guidanceHistory.length > 25) {
      state.guidanceHistory = state.guidanceHistory.slice(-25);
      changed = true;
    }

    if (changed) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(state.guidanceHistory));
      } catch {}
    }

    return state.guidanceHistory;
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
    setMainTab('inspections');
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
    const isTr = state.lang === 'tr';
    const skillsArr = Array.isArray(details.skills) ? details.skills : [];
    const hasHandoffSkill = skillsArr.some((s) => s.name === 'handoff');
    const hasCavemanSkill =
      Boolean(snap.caveman?.installed) ||
      skillsArr.some((s) => s.name === 'caveman' || s.scope === 'Plugin:caveman');
    const cavemanActive = Boolean(snap.caveman?.active);
    const hasGrillMeSkill = skillsArr.some((s) => s.name === 'grill-me' || s.name === 'grilling');
    const grillMeUsed = skillsArr.some((s) => (s.name === 'grill-me' || s.name === 'grilling') && s.loaded);

    const HANDOFF_INSTALL_CMD =
      'curl --create-dirs -fsSL https://raw.githubusercontent.com/blx10/agy-handoff/main/skills/handoff/SKILL.md -o ~/.gemini/config/skills/handoff/SKILL.md';
    const CAVEMAN_INSTALL_CMD = 'agy plugin install https://github.com/JuliusBrussee/caveman';
    const GRILLME_INSTALL_CMD = 'npx skills add mattpocock/skills --skill grill-me --skill grilling -g';

    const handoffAction = hasHandoffSkill
      ? { cmd: '/handoff', label: isTr ? '/handoff kopyala' : 'Copy /handoff' }
      : { cmd: HANDOFF_INSTALL_CMD, label: isTr ? '/handoff kur' : 'Install /handoff' };
    const cavemanAction = hasCavemanSkill
      ? { cmd: '/caveman', label: isTr ? '/caveman kopyala' : 'Copy /caveman' }
      : { cmd: CAVEMAN_INSTALL_CMD, label: isTr ? 'Caveman kur' : 'Install Caveman' };
    const grillMeAction = hasGrillMeSkill
      ? { cmd: '/grill-me', label: isTr ? '/grill-me kopyala' : 'Copy /grill-me' }
      : { cmd: GRILLME_INSTALL_CMD, label: isTr ? 'grill-me kur' : 'Install grill-me' };

    // 0-100 efficiency score blending cache reuse, context token/pct pressure, tool footprint, and static overhead
    let score = 100;
    if (turns >= 2) {
      score -= Math.max(0, 90 - effHit) * 0.45;
    }
    const pctPenalty = usedPct > 60 ? (usedPct - 60) * 1.0 : 0;
    const tokPenalty = used > 80000 ? Math.min(38, ((used - 80000) / 10000) * 2.2) : 0;
    score -= Math.max(pctPenalty, tokPenalty);
    if (toolOutTokens >= 30000 && bulkyToolTokens > 0) {
      score -= Math.min(12, (bulkyToolTokens / 10000) * 2.5);
    }
    if (toolOutTokens > 60000 && toolOutShare > 0.60 && (avgToolOut >= 1800 || totalToolCalls === 0)) {
      score -= Math.min(10, (toolOutShare - 0.60) * 30);
    }
    if (staticOverhead > 20000) {
      score -= Math.min(18, ((staticOverhead - 20000) / 10000) * 4);
    }
    score = Math.max(5, Math.min(100, Math.round(score)));

    const scoreTone = score >= 60 ? 'good' : score >= 40 ? 'warn' : 'bad';
    const scoreLabel = isTr
      ? (score >= 80 ? 'Optimal' : score >= 60 ? 'İyi' : score >= 40 ? 'Dikkat' : 'Yüksek yakım')
      : (score >= 80 ? 'Optimal' : score >= 60 ? 'Good' : score >= 40 ? 'Watch' : 'High burn');

    const tips = [];
    let suggestedSkillInstall = false;
    let suggestedCaveman = false;

    if (used >= 200000 || usedPct >= 80) {
      const capTag = used >= 200000 ? '200K+' : `${usedPct}%`;
      if (!hasHandoffSkill) suggestedSkillInstall = true;
      const actions = [handoffAction];
      if (!cavemanActive) actions.push(cavemanAction);
      actions.push(grillMeAction);
      tips.push({
        kind: 'context-bad',
        tone: 'bad',
        title: isTr
          ? `Yüksek kota yakımı ve bağlam çürümesi (${capTag})`
          : `High quota burn & context rot (${capTag})`,
        detail: hasHandoffSkill
          ? (isTr
            ? `Bağlam ${fmtTok(used)} (%${usedPct}) oldu; her çok adımlı tur 4–5× kota yakar (%70'i beklemeyin). Hemen /handoff ile taze oturuma geçin${!cavemanActive ? ', çıktıyı ~%65 kısmak için /caveman açın' : ''} ve yeni fazda belirsizlik varsa /grill-me ile başlayın.`
            : `Context is ${fmtTok(used)} (${usedPct}%); multi-step turns burn 4–5× quota (don't wait for 70%). Run /handoff now${!cavemanActive ? ', enable /caveman (~65% leaner replies),' : ''} and start ambiguous next phases with /grill-me.`)
          : (isTr
            ? `Bağlam ${fmtTok(used)} (%${usedPct}) oldu; her tur 4–5× kota yakar (%70'i beklemeyin). Kayıpsız devir için /handoff (blx10/agy-handoff) kurun, yeni oturumda /grill-me ve /caveman kullanın.`
            : `Context is ${fmtTok(used)} (${usedPct}%); turns burn 4–5× quota (don't wait for 70%). Install /handoff (blx10/agy-handoff) for 1-turn resume, and pair new sessions with /grill-me + /caveman.`),
        actions: actions.slice(0, 3),
      });
    } else if (used >= 120000 || usedPct >= 60) {
      const bandTag = used >= 120000 ? '120K–200K' : `${usedPct}%`;
      if (!hasHandoffSkill) suggestedSkillInstall = true;
      const actions = [handoffAction];
      if (!cavemanActive) actions.push(cavemanAction);
      tips.push({
        kind: 'handoff-heavy',
        tone: 'warn',
        title: isTr
          ? `Bağlam ${bandTag} · Aktif adımı bitirip /handoff yapın`
          : `Context ${bandTag} · Finish active step, then /handoff`,
        detail: hasHandoffSkill
          ? (isTr
            ? `Bağlam ${fmtTok(used)} (%${usedPct}). Hata ayıklamanın ortasındaysanız bölmeyin; adımı 200K öncesi bitirip /handoff yapın.${!cavemanActive ? ' 200K öncesi şişmeyi yavaşlatmak için /caveman açın.' : ' Yeni faz tasarımına /grill-me ile başlayın.'}`
            : `Context at ${fmtTok(used)} (${usedPct}%). Don't split mid-debug—finish before 200K, then run /handoff.${!cavemanActive ? ' Turn on /caveman now to slow growth before 200K.' : ' Open new design phases with /grill-me.'}`)
          : (isTr
            ? `Bağlam ${fmtTok(used)} (%${usedPct}). Aktif adımı 200K öncesi bitirip yeni oturuma geçin; /handoff (blx10/agy-handoff)${!hasCavemanSkill ? ' ve Caveman' : ''} kurmanız önerilir.`
            : `Context at ${fmtTok(used)} (${usedPct}%). Finish before 200K and switch sessions; install /handoff (blx10/agy-handoff)${!hasCavemanSkill ? ' and Caveman' : ''} to save quota.`),
        actions,
      });
    } else if (used >= 80000) {
      if (!hasHandoffSkill) suggestedSkillInstall = true;
      const actions = [handoffAction, !cavemanActive ? cavemanAction : grillMeAction];
      tips.push({
        kind: 'handoff-sweet',
        tone: 'warn',
        title: isTr
          ? 'Bağlam 80K–120K (tatlı nokta) · Faz sonu /handoff'
          : 'Context 80K–120K (sweet spot) · Phase-end /handoff',
        detail: hasHandoffSkill
          ? (isTr
            ? `Bağlam ${fmtTok(used)} (%${usedPct}). 512K+ modellerde %70'i (~358K) beklemek kotayı katlar. Adım bittiyse /handoff yapın (yeni fazda belirsiz kararları /grill-me ile netleştirin${!cavemanActive ? ', /caveman açın' : ''}); iş sürüyorsa 150K–200K'ya dek tamamlayın.`
            : `Context at ${fmtTok(used)} (${usedPct}%). Waiting for 70% (~358K on 512K) multiplies quota burn. Run /handoff if a slice is done (kick off ambiguous next phases with /grill-me${!cavemanActive ? ' and /caveman' : ''}), or finish up to 150K–200K.`)
          : (isTr
            ? `Bağlam ${fmtTok(used)} (%${usedPct}). %70'i beklemek kotayı katlar; faz sonunda tek turda devir için /handoff kurun (blx10/agy-handoff) ve yeni fazlara /grill-me ile başlayın.`
            : `Context at ${fmtTok(used)} (${usedPct}%). Waiting for 70% multiplies quota burn; install /handoff (blx10/agy-handoff) for phase handoffs and pair new phases with /grill-me.`),
        actions,
      });
    }

    if (!cavemanActive && (agentRepliesTok >= 12000 || (turns >= 2 && used >= 35000))) {
      suggestedCaveman = true;
      if (!hasCavemanSkill) suggestedSkillInstall = true;
      tips.push({
        kind: hasCavemanSkill ? 'caveman-off' : 'caveman-install',
        tone: 'warn',
        title: hasCavemanSkill
          ? (isTr ? 'Caveman kapalı · Yanıt kotasını ~%65 koruyun' : 'Caveman inactive · Cut reply tokens ~65%')
          : (isTr ? 'Önerilen eklenti · Caveman ile çıktıyı ~%65 kısın' : 'Recommended plugin · Cut reply tokens ~65% with Caveman'),
        detail: hasCavemanSkill
          ? (isTr
            ? `Ajan yanıtları ${fmtTok(agentRepliesTok)} token tutuyor. Teknik detayı koruyup dolgu cümlelerini kesmek ve bağlam şişmesini yavaşlatmak için /caveman açın.`
            : `Agent responses use ${fmtTok(agentRepliesTok)}. Run /caveman to strip prose fluff while keeping all technical substance.`)
          : (isTr
            ? `Ajan yanıtları ${fmtTok(agentRepliesTok)} token tutuyor. Yanıt maliyetini ve geçmiş şişmesini ~%65 düşürmek için kurun: github.com/JuliusBrussee/caveman`
            : `Agent responses use ${fmtTok(agentRepliesTok)}. Install JuliusBrussee/caveman to cut output tokens and slow context growth ~65%.`),
        actions: [cavemanAction],
      });
    }

    if (turns >= 3 && effHit < 60) {
      tips.push({
        kind: 'low-cache',
        tone: 'warn',
        title: isTr ? `Düşük önbellek isabeti (%${effHit})` : `Low session cache hit (${effHit}%)`,
        detail: isTr
          ? 'Önek önbelleğini korumak için sohbet ortasında model değiştirmekten veya her zaman açık kural/MCP düzenlemekten kaçının.'
          : 'Avoid switching models or editing always-on rules/MCP servers mid-thread so prefixes stay cached.',
      });
    }

    if (sinceLastCache >= 15000) {
      tips.push({
        kind: 'uncached-spike',
        tone: 'warn',
        title: isTr
          ? `Yüksek önbelleksiz sıçrama (son tur +${fmtTok(sinceLastCache)})`
          : `Heavy uncached spike (+${fmtTok(sinceLastCache)} last turn)`,
        detail: isTr
          ? 'Dosya okumalarını ve çıktıları hedefli tutun; belirsiz işlerde boşa keşfi önlemek için başta /grill-me kullanın.'
          : 'Keep reads and command outputs targeted; clarify ambiguous specs upfront with /grill-me to avoid exploratory churn.',
        targetSec: hasSectionItems('sec-tools', details) ? 'sec-tools' : '',
      });
    }

    if (isToolHeavy) {
      const usedSharePct = Math.round(toolOutShare * 100);
      const topNoteEn = topToolTokens >= 10000 ? `, heaviest ${fmtTok(topToolTokens)}` : '';
      const topNoteTr = topToolTokens >= 10000 ? `, en ağır ${fmtTok(topToolTokens)}` : '';
      tips.push({
        kind: 'tool-heavy',
        tone: 'warn',
        title: isTr
          ? `Yoğun araç çıktısı: ${fmtTok(toolOutTokens)} (${fmtPct(toolOutTokens, limit)})`
          : `Heavy tool outputs: ${fmtTok(toolOutTokens)} (${fmtPct(toolOutTokens, limit)})`,
        detail: isTr
          ? `Araç çıktıları aktif geçmişin %${usedSharePct}${trPctAccSuffix(usedSharePct)} kaplıyor${topNoteTr}; log/okumaları kırpın, kapsamı /grill-me ile netleştirip geniş taramaları alt ajanlara devredin.`
          : `Tool outputs make up ${usedSharePct}% of active history${topNoteEn}; trim logs/reads, lock down scope with /grill-me, and delegate broad scans.`,
        targetSec: hasSectionItems('sec-tools', details) ? 'sec-tools' : '',
      });
    }

    if (staticOverhead >= 25000) {
      const heavyRules = (cats.rulesFiles || 0) >= (cats.mcpTools || 0) + (cats.mcpInstructions || 0);
      const target = heavyRules
        ? (hasSectionItems('sec-rules', details) ? 'sec-rules' : '')
        : (hasSectionItems('sec-mcp', details) ? 'sec-mcp' : '');
      tips.push({
        kind: 'static-overhead',
        tone: 'warn',
        title: isTr
          ? `Sabit başlangıç yükü: ${fmtTok(staticOverhead)} (${fmtPct(staticOverhead, limit)})`
          : `Always-on overhead: ${fmtTok(staticOverhead)} (${fmtPct(staticOverhead, limit)})`,
        detail: isTr
          ? 'Kotayı geri kazanmak için kullanılmayan MCP sunucularını kapatın veya nadir kuralları isteğe bağlı becerilere taşıyın.'
          : 'Disable unused MCP servers or move rare rules to on-demand triggers to reclaim quota.',
        targetSec: target,
      });
    }

    const missingRecs = [];
    if (!hasHandoffSkill) missingRecs.push({ name: '/handoff', action: handoffAction });
    if (!hasCavemanSkill) missingRecs.push({ name: '/caveman', action: cavemanAction });
    if (!hasGrillMeSkill) missingRecs.push({ name: '/grill-me', action: grillMeAction });

    if (missingRecs.length > 0 && !suggestedSkillInstall && tips.length < 2) {
      const namesList = missingRecs.map((r) => r.name).join(', ');
      tips.push({
        kind: 'skills-recommend',
        tone: used >= 50000 ? 'warn' : 'good',
        title: isTr
          ? `Önerilen kota becerileri eksik: ${namesList}`
          : `Recommended quota skills missing: ${namesList}`,
        detail: isTr
          ? 'Planı başta netleştirmek için /grill-me (mattpocock/skills), çıktıyı ~%65 kısmak için /caveman (JuliusBrussee/caveman) ve 80K–120K faz devri için /handoff (blx10/agy-handoff) kurun.'
          : 'Install /grill-me (upfront design clarity), /caveman (~65% leaner replies), and /handoff (80K–120K 1-turn phase resume) to protect weekly quota.',
        actions: missingRecs.map((r) => r.action),
      });
    } else if (!cavemanActive && hasCavemanSkill && !suggestedCaveman && tips.length < 2) {
      tips.push({
        kind: 'caveman-tip',
        tone: 'good',
        title: isTr
          ? 'Kota koruma üçlüsü · /grill-me + /caveman + /handoff'
          : 'Quota-saver trio · /grill-me + /caveman + /handoff',
        detail: isTr
          ? 'Karmaşık işlere yanlış varsayımla kota yakmamak için /grill-me ile başlayın, yanıtları ~%65 kısmak için /caveman açın ve ~80K–120K faz sonunda /handoff yapın.'
          : 'Start complex tasks with /grill-me to prevent rework, turn on /caveman (~65% leaner replies), and run /handoff around ~80K–120K.',
        actions: [grillMeAction, cavemanAction],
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
        title: isTr
          ? (turns <= 1
            ? `Taze oturum · ${fmtTok(snap.freeTokens)} boş alan`
            : `Verimli kota kullanımı · %${effHit} önbellek`)
          : (turns <= 1
            ? `Fresh session · ${fmtTok(snap.freeTokens)} headroom`
            : `Efficient quota usage · ${effHit}% cache hit`),
        detail: freshSession
          ? (isTr
            ? `${cmNoteTr}. Karmaşık görevlerde boşa kod/kota yakmamak için önce /grill-me ile tasarımı netleştirin; ~80K–120K faz sonunda /handoff ile devredin.`
            : `${cmNoteEn}. Start complex tasks with /grill-me to lock down design decisions upfront, and run /handoff around ~80K–120K instead of waiting for 70%.`)
          : (cacheSavedUsd > 0.001
            ? (isTr
              ? `Önbellek ~${fmtUsd(cacheSavedUsd)} korudu · ${cmNoteTr}. Yeni mimari kararlarda /grill-me kullanın; %70'i beklemek yerine ~80K–120K faz sonunda /handoff yapın.`
              : `Cache saved ~${fmtUsd(cacheSavedUsd)} · ${cmNoteEn}. Use /grill-me for new design branches and run /handoff around ~80K–120K instead of waiting for 70%.`)
            : (isTr
              ? `${cmNoteTr} ve bağlam baskısı düşük; yeni kararlarda /grill-me kullanın, ~80K–120K faz sonuna kadar güvenle devam edip /handoff yapın.`
              : `${cmNoteEn} and context pressure is low; use /grill-me for new decisions and run /handoff at a ~80K–120K phase boundary.`)),
        actions: freshSession ? [grillMeAction] : [grillMeAction, handoffAction],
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
      hasHandoffSkill,
      hasCavemanSkill,
      hasGrillMeSkill,
    };
  }

  function quotaTone(remainingPct) {
    if (remainingPct >= 50) return 'good';
    if (remainingPct >= 20) return 'warn';
    return 'bad';
  }

  function fmtResetShort(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      return d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch {
      return '';
    }
  }

  function computeBurnEta(bucket, windowKind) {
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
    if (totalMin < 60) label = `${totalMin}${state.lang === 'tr' ? 'dk' : 'm'}`;
    else if (totalMin < 24 * 60) {
      const h = Math.floor(totalMin / 60);
      const m = totalMin % 60;
      label = m > 0 ? `${h}${state.lang === 'tr' ? 's' : 'h'}${m}` : `${h}${state.lang === 'tr' ? 's' : 'h'}`;
    } else {
      const d = Math.floor(totalMin / 1440);
      const h = Math.floor((totalMin % 1440) / 60);
      label = h > 0 ? `${d}${state.lang === 'tr' ? 'g' : 'd'}${h}${state.lang === 'tr' ? 's' : 'h'}` : `${d}${state.lang === 'tr' ? 'g' : 'd'}`;
    }
    return { willDeplete, label, etaMs };
  }

  function renderLiveQuota(snap) {
    const strip = $('live-quota-strip');
    if (!strip) return;
    const lq = snap?.liveQuota;
    const groups = Array.isArray(lq?.groups) ? lq.groups : [];
    const plan = getActivePlan(snap);

    const fetchedLabel = lq?.fetchedAt
      ? new Date(lq.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : '';

    const cardsHtml = groups.map((g) => {
      const buckets = Array.isArray(g.buckets) ? g.buckets : [];
      const b5h = buckets.find((b) => b.window === '5h');
      const bW = buckets.find((b) => b.window === 'weekly');
      const p5 = b5h ? Math.max(0, Math.min(100, Number(b5h.remainingPct) || 0)) : null;
      const pW = bW ? Math.max(0, Math.min(100, Number(bW.remainingPct) || 0)) : null;
      const t5 = p5 !== null ? quotaTone(p5) : 'good';
      const tW = pW !== null ? quotaTone(pW) : 'good';

      const shortName = g.name
        .replace(/\s+models?$/i, '')
        .replace(/\s+and\s+/i, '/');

      const r5 = b5h ? fmtResetCountdown(b5h.resetTime) : '—';
      const rW = bW ? fmtResetCountdown(bW.resetTime) : '—';
      const eta5 = computeBurnEta(b5h, '5h');
      const etaW = computeBurnEta(bW, 'weekly');
      const burnWarn = eta5?.willDeplete
        ? `<span class="qb-eta tone-warn" title="${esc(t('burnEtaTip'))} (5h)">${t('burnEtaPrefix')}${esc(eta5.label)}</span>`
        : etaW?.willDeplete
          ? `<span class="qb-eta tone-warn" title="${esc(t('burnEtaTip'))} (${t('qhWin7d')})">${t('burnEtaPrefix')}${esc(etaW.label)}</span>`
          : '';

      const tipParts = [];
      if (b5h) tipParts.push(`5h: ${b5h.description || `${p5.toFixed(0)}%`}${b5h.resetTime ? ` (${fmtResetShort(b5h.resetTime)})` : ''}${eta5 ? ` · ETA ~${eta5.label}` : ''}`);
      if (bW) tipParts.push(`${t('qhWin7d')}: ${bW.description || `${pW.toFixed(0)}%`}${bW.resetTime ? ` (${fmtResetShort(bW.resetTime)})` : ''}${etaW ? ` · ETA ~${etaW.label}` : ''}`);

      return `
        <div class="qb-cell" title="${esc(tipParts.join(' | ') || g.description || g.name)}">
          <div class="qb-row-1">
            <span class="qb-name">${esc(shortName)}</span>
            <span class="qb-nums mono">
              ${p5 !== null ? `<span>5h <strong class="tone-${t5}">${p5.toFixed(0)}%</strong></span>` : ''}
              ${pW !== null ? `<span>${t('qhWin7d')} <strong class="tone-${tW}">${pW.toFixed(0)}%</strong></span>` : ''}
            </span>
          </div>
          <div class="qb-bars">
            <div class="qb-track"><div class="qb-fill tone-${t5}" style="width:${p5 ?? 0}%"></div></div>
            <div class="qb-track"><div class="qb-fill tone-${tW}" style="width:${pW ?? 0}%"></div></div>
          </div>
          <div class="qb-row-2 mono">
            <span>↻ 5h ${esc(r5)} · ${t('qhWin7d')} ${esc(rW)}</span>
            ${burnWarn}
          </div>
        </div>
      `;
    }).join('');

    const isPaygActive = snap?.billing?.latestMode === 'payg';
    const paygTotal30d = Number(snap?.totalCost?.payg?.last30Days?.totalCostUsd) || 0;
    const paygSessionUsd = Number(snap?.billing?.paygCostUsd) || 0;
    const paygBannerHtml = isPaygActive && !cardsHtml
      ? `
        <div class="payg-banner" title="Pay-as-you-go API">
          <span class="payg-pill">API · PAYG</span>
          <span class="payg-meta mono">${t('periodSessionShort')} ${esc(fmtUsd(paygSessionUsd))} · 30d ${esc(fmtUsd(paygTotal30d))}</span>
        </div>
      `
      : '';

    const accounts = Array.isArray(snap?.accounts) ? snap.accounts : [];
    const activeAcctId = snap?.activeAccount?.id || '';
    const selectedAcct = state.accountFilter && state.accountFilter !== 'all' ? state.accountFilter : 'all';
    const selectedAcctObj = selectedAcct !== 'all'
      ? accounts.find((a) => a.id === selectedAcct) || (snap?.activeAccount?.id === selectedAcct ? snap.activeAccount : null)
      : null;
    const acctBtnLabel = selectedAcct === 'all'
      ? t('allShort')
      : (selectedAcctObj?.shortLabel || (selectedAcct.includes('@') ? selectedAcct.split('@')[0] : selectedAcct));
    const acctBtnTitle = selectedAcct === 'all'
      ? `${t('acctFilter')}: ${t('allAccounts')}`
      : `${t('acctFilter')}: ${selectedAcctObj?.label || selectedAcct}`;

    const accountPickerHtml = state.accountPickerOpen
      ? `
        <div class="plan-picker acct-picker" role="group" aria-label="${esc(t('acctFilter'))}">
          <button type="button" class="plan-opt${selectedAcct === 'all' ? ' on' : ''}" data-set-account="all">${esc(t('allAccounts'))}</button>
          ${accounts.map((a) => {
            const isCur = a.id === activeAcctId;
            const tip = `${a.label}${a.sessionCount > 0 ? ` · ${a.sessionCount}s · ${fmtUsd(a.totalCostUsd)}` : ''}${isCur ? ` (${t('qhActive')})` : ''}`;
            return `<button type="button" class="plan-opt acct-opt${selectedAcct === a.id ? ' on' : ''}" data-set-account="${esc(a.id)}" title="${esc(tip)}">${isCur ? '<span class="acct-dot" aria-hidden="true"></span>' : ''}${esc(a.shortLabel || a.label)}</button>`;
          }).join('')}
          ${accounts.length === 0 ? `<span class="plan-picker-note mono">${esc(t('noAccounts'))}</span>` : ''}
        </div>
      `
      : '';

    const fontUpDisabled = state.fontScale >= MAX_FONT_SCALE ? ' disabled' : '';
    const fontDownDisabled = state.fontScale <= 1 ? ' disabled' : '';
    const fontResetDisabled = state.fontScale <= 1 ? ' disabled' : '';
    const fontScaleText = `${state.fontScale.toFixed(state.fontScale % 1 === 0 ? 0 : 2)}×`;
    const pluginVersion = String(snap?.pluginVersion || state.updateState?.currentVersion || '').trim();
    const isQuotaUnit = state.costUnit === 'quota';

    const settingsHtml = state.settingsOpen
      ? `
        <div class="settings-panel" role="region" aria-label="${esc(t('settings'))}">
          <div class="sp-row">
            <div class="sp-group">
              <span class="sp-label">${esc(t('unit'))}</span>
              <div class="segmented" role="group" aria-label="${esc(t('unit'))}">
                <button type="button" class="seg-btn${!isQuotaUnit ? ' on' : ''}" data-cost-unit="usd">$</button>
                <button type="button" class="seg-btn${isQuotaUnit ? ' on' : ''}" data-cost-unit="quota">%</button>
              </div>
            </div>
            <div class="sp-group">
              <span class="sp-label">${esc(t('lang'))}</span>
              <div class="segmented" role="group" aria-label="${esc(t('lang'))}">
                <button type="button" class="seg-btn${state.lang === 'tr' ? ' on' : ''}" data-set-lang="tr">TR</button>
                <button type="button" class="seg-btn${state.lang === 'en' ? ' on' : ''}" data-set-lang="en">EN</button>
              </div>
            </div>
            <div class="sp-group">
              <span class="sp-label">${esc(t('font'))}</span>
              <div class="segmented" role="group" aria-label="${esc(t('font'))}">
                <button type="button" id="font-scale-down-btn" class="seg-btn" title="A-"${fontDownDisabled}>A-</button>
                <button type="button" id="font-scale-reset-btn" class="seg-btn mono" title="1×"${fontResetDisabled}>${esc(fontScaleText)}</button>
                <button type="button" id="font-scale-up-btn" class="seg-btn" title="A+"${fontUpDisabled}>A+</button>
              </div>
            </div>
          </div>
          <div class="sp-row sp-row-plan">
            <span class="sp-label">${esc(t('plan'))}</span>
            <div class="sp-plan-opts">
              <button type="button" class="plan-opt${state.planMode === 'auto' ? ' on' : ''}" data-set-plan="auto">Auto</button>
              <button type="button" class="plan-opt${state.planMode === 'free' ? ' on' : ''}" data-set-plan="free">Free</button>
              <button type="button" class="plan-opt${state.planMode === 'pro' ? ' on' : ''}" data-set-plan="pro">Pro</button>
              <button type="button" class="plan-opt${state.planMode === 'ultra' ? ' on' : ''}" data-set-plan="ultra">Ultra</button>
              <span class="plan-custom-wrap">
                <input type="number" id="custom-weekly-input" class="plan-custom-input mono" min="5" max="5000" step="5" value="${Math.round(state.customWeeklyUsd)}" aria-label="$/wk">
                <button type="button" class="plan-opt${state.planMode === 'custom' ? ' on' : ''}" data-apply-custom-plan>$/w</button>
              </span>
            </div>
          </div>
          <div class="sp-foot">
            <span class="sp-ver mono">${pluginVersion ? `v${esc(pluginVersion)}` : ''} · ${esc(plan.label)} (${esc(plan.tag)})</span>
            <button type="button" class="plan-opt sp-refresh" data-refresh-live-quota title="${esc(t('refresh'))}">↻ ${esc(t('refresh'))}</button>
          </div>
        </div>
      `
      : '';

    const showPlanPrompt = !state.planConfigured && snap?.quotaCalibration?.confidence !== 'calibrated';
    const planPromptHtml = showPlanPrompt
      ? `
        <div class="plan-setup-card" role="region" aria-label="${esc(t('planSetupTitle'))}">
          <div class="plan-setup-head">${esc(t('planSetupTitle'))}</div>
          <div class="plan-setup-desc">${esc(t('planSetupDesc'))}</div>
          <div class="plan-setup-opts">
            <button type="button" class="plan-opt" data-set-plan="free">Free</button>
            <button type="button" class="plan-opt" data-set-plan="pro">Pro</button>
            <button type="button" class="plan-opt" data-set-plan="ultra">Ultra</button>
            <button type="button" class="plan-opt" data-set-plan="auto">Auto</button>
          </div>
        </div>
      `
      : '';

    strip.classList.remove('hidden');
    strip.innerHTML = `
      <div class="lq-top-bar">
        <div class="lq-top-left">
          <button type="button" class="plan-btn acct-btn${selectedAcct !== 'all' ? ' is-filtered' : ''}" data-toggle-account-picker aria-expanded="${state.accountPickerOpen}" title="${esc(acctBtnTitle)}">
            <span class="acct-btn-label">${esc(acctBtnLabel)}</span>
            <span class="plan-tag">▾</span>
          </button>
          ${isPaygActive && cardsHtml ? '<span class="payg-pill">PAYG</span>' : ''}
          ${fetchedLabel ? `<span class="lq-time mono">${esc(fetchedLabel)}</span>` : ''}
        </div>
        <div class="lq-top-right">
          <button type="button" class="lq-settings-btn${state.settingsOpen ? ' on' : ''}" data-toggle-settings aria-expanded="${state.settingsOpen}" title="${esc(t('settings'))}" aria-label="${esc(t('settings'))}">⚙</button>
        </div>
      </div>
      ${settingsHtml}
      ${accountPickerHtml}
      ${planPromptHtml}
      ${cardsHtml ? `<div class="quota-bar">${cardsHtml}</div>` : paygBannerHtml}
    `;
  }

  function renderTopEfficiency(snap) {
    const kpiGrid = $('kpi-grid');
    const guidanceBox = $('guidance-box');
    if (!kpiGrid || !guidanceBox) return;

    const cache = snap.cache || {};
    const usedPct = Number(snap.usedPercent) || 0;
    const eff = computeEfficiencyAndGuidance(snap);
    const plan = getActivePlan(snap);

    const usedTok = Number(snap.usedTokens) || 0;
    const cacheTone = eff.effHit >= 75 ? 'good' : eff.effHit >= 50 ? 'warn' : 'bad';
    const headroomTone = (usedTok >= 200000 || usedPct >= 80)
      ? 'bad'
      : (usedTok >= 80000 || usedPct >= 60)
        ? 'warn'
        : 'good';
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
      ? `~${estTurnsLeft} turns left`
      : `of ${limitLabel}`;

    const billing = snap.billing || {};
    const isPaygTile = billing.latestMode === 'payg' && (billing.paygTurns || 0) > 0;
    const quotaSessionUsd = typeof billing.quotaCostUsd === 'number'
      ? billing.quotaCostUsd
      : (Number(snap.cost?.totalUsd) ||
        (snap.details?.modelUsage || [])
          .filter((m) => m.billingMode !== 'payg')
          .reduce((acc, m) => acc + (Number(m.costUsd) || 0), 0));
    const paygSessionUsd = Number(billing.paygCostUsd) || 0;
    const sess5hStr = quotaSessionUsd > 0 ? `~${fmtQuotaPct(quotaSessionUsd, plan.fiveHourUsd, '5h')}` : '0% 5h';
    const sessWkStr = quotaSessionUsd > 0 ? `${fmtQuotaPct(quotaSessionUsd, plan.weeklyUsd, 'wk')} · ${fmtUsd(quotaSessionUsd)}` : '$0.00';
    const paygSubStr = billing.quotaTurns > 0
      ? `${fmtTok(billing.paygTokens || 0)} · +${fmtUsd(quotaSessionUsd)} kota`
      : `${fmtTok(billing.paygTokens || 0)} · ${billing.paygTurns || 0}t`;

    const isQuotaUnit = state.costUnit === 'quota';
    const sessPrimary = isQuotaUnit ? sess5hStr : fmtUsd(quotaSessionUsd);
    const sessSecondary = isQuotaUnit
      ? sessWkStr
      : (quotaSessionUsd > 0 ? `${sess5hStr} · ${fmtQuotaPct(quotaSessionUsd, plan.weeklyUsd, t('qhWin7d'))}` : `0% 5h`);

    const spendTileHtml = isPaygTile
      ? `
      <div class="mr-item" title="Pay-as-you-go API">
        <span class="mr-k">PAYG</span>
        <span class="mr-v mono tone-accent">${esc(fmtUsd(paygSessionUsd))}</span>
        <span class="mr-s mono">${esc(paygSubStr)}</span>
      </div>`
      : `
      <div class="mr-item" title="${esc(plan.label)} (${esc(plan.note)})">
        <span class="mr-k">${esc(t('kpiSession'))}</span>
        <span class="mr-v mono tone-accent">${esc(sessPrimary)}</span>
        <span class="mr-s mono">${esc(sessSecondary)}</span>
      </div>`;

    kpiGrid.innerHTML = `
      <div class="mr-item" title="Last turn: ${eff.lastHit}% (${fmtTok(cache.cachedTokens || 0)} / ${fmtTok(cache.lastPromptTokens || 0)})${eff.hasSessionCache ? ` · Session: ${eff.effHit}%` : ''}">
        <span class="mr-k">${esc(t('kpiCache'))}</span>
        <span class="mr-v mono tone-${cacheTone}">${eff.lastHit}%</span>
        <span class="mr-s mono">${esc(cacheSub)}</span>
      </div>
      ${spendTileHtml}
      <div class="mr-item" title="Weighted score from cache hit rate, remaining headroom, tool footprint, and static overhead (${fmtTok(eff.staticOverhead)})">
        <span class="mr-k">${esc(t('kpiEfficiency'))}</span>
        <span class="mr-v mono tone-${eff.scoreTone}">${eff.score}/100</span>
        <span class="mr-s">${esc(eff.scoreLabel)}</span>
      </div>
      <div class="mr-item" title="Remaining context budget before hitting ${limitLabel}">
        <span class="mr-k">${esc(t('kpiHeadroom'))}</span>
        <span class="mr-v mono tone-${headroomTone}">${fmtTok(snap.freeTokens)}</span>
        <span class="mr-s mono">${esc(headroomSub)}</span>
      </div>
    `;

    const history = recordGuidanceHistory(snap, eff.tips);
    const primaryTip = eff.tips[0] || {
      tone: 'good',
      title: state.lang === 'tr' ? 'Dengeli bağlam kullanımı' : 'Healthy context balance',
      detail: state.lang === 'tr' ? 'Henüz bir uyarı kaydedilmedi.' : 'No overhead warnings recorded yet.',
    };
    const primaryTone = primaryTip.tone || 'good';
    const histWord = state.lang === 'tr' ? 'Geçmiş' : 'History';
    const primaryActions = Array.isArray(primaryTip.actions) && primaryTip.actions.length > 0
      ? primaryTip.actions
      : (primaryTip.copyCmd ? [{ cmd: primaryTip.copyCmd, label: primaryTip.copyLabel || 'Copy' }] : []);
    const primaryActionHtml = primaryActions.length > 0
      ? `
        <div class="guidance-actions">
          ${primaryActions
            .map(
              (a) =>
                `<button type="button" class="copy-cmd-btn mono" data-copy-cmd="${esc(a.cmd)}" title="${esc(a.cmd)}">${esc(a.label || 'Copy')}</button>`
            )
            .join('')}
        </div>
      `
      : '';
    const extraTipsHtml = eff.tips.slice(1).map((tip) => `
      <div class="guidance-hist-row">
        <span class="guidance-hist-main">
          <span class="guidance-hist-dot tone-${esc(tip.tone || 'warn')}"></span>
          <span class="guidance-hist-title">${esc(tip.title)} — ${esc(tip.detail)}</span>
        </span>
      </div>
    `).join('');

    const historyHtml = history.length > 0
      ? `
        <div class="guidance-hist-panel${state.guidanceHistoryOpen ? '' : ' hidden'}">
          ${extraTipsHtml}
          ${[...history].reverse().slice(0, 12).map((h) => {
            const t = h.at ? new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
            return `
              <div class="guidance-hist-row" title="${esc(h.detail || h.title)}">
                <span class="guidance-hist-main">
                  <span class="guidance-hist-dot tone-${esc(h.tone || 'good')}"></span>
                  <span class="guidance-hist-title">${esc(h.title)}</span>
                </span>
                <span class="guidance-hist-time mono">${h.step ? `s${h.step}` : ''}${h.step && t ? ' · ' : ''}${esc(t)}</span>
              </div>
            `;
          }).join('')}
        </div>
      `
      : '';

    guidanceBox.classList.toggle('hidden', eff.tips.length === 0 && history.length === 0);
    guidanceBox.innerHTML = (eff.tips.length > 0 || history.length > 0)
      ? `
        <div class="guidance-card tone-${primaryTone}">
          <button type="button" class="guidance-trigger" data-toggle-guidance-history aria-expanded="${state.guidanceHistoryOpen}">
            <div class="guidance-row-head">
              <span class="guidance-title">${esc(primaryTip.title)}</span>
              <span class="guidance-hist-badge mono">${esc(histWord)} (${history.length}) <span class="hist-chev">▾</span></span>
            </div>
            <span class="guidance-detail">${esc(primaryTip.detail)}</span>
          </button>
          ${primaryActionHtml}
          ${historyHtml}
        </div>
      `
      : '';
  }

  function renderCategoryRows(snap) {
    const limit = snap.contextLimit || 1048576;
    const cats = snap.categories;
    const details = snap.details;

    const sortedCats = CATEGORIES
      .map((c, idx) => ({ c, val: cats[c.key] || 0, idx }))
      .filter(({ c, val }) => val > 0 || c.always)
      .sort((a, b) => (b.val - a.val) || (a.idx - b.idx));

    const maxCatVal = Math.max(1, ...sortedCats.map((entry) => entry.val));
    const activeHtml = [];
    for (const { c, val } of sortedCats) {

      const isExpand = Boolean(c.expandGroup);
      const isExpanded = isExpand && state.expandedInline.has(c.expandGroup);
      const validTarget = c.targetSec && hasSectionItems(c.targetSec, details) ? c.targetSec : '';
      const clickable = isExpand || Boolean(validTarget);
      const relPct = val > 0 ? Math.max(3, Math.round((val / maxCatVal) * 100)) : 0;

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
          <span class="cat-bar-cell"><span class="cat-bar-fill" style="width:${relPct}%;background:${c.color}"></span></span>
          <span class="cat-tok mono">${fmtTok(val)}</span>
          <span class="cat-pct mono">${fmtPct(val, limit)}</span>
        </div>
      `);

      if (c.key === 'agentResponses' && isExpanded) {
        const subRows = [
          { label: 'Replies', val: cats.agentReplies || 0 },
          { label: 'Thinking / reasoning', val: cats.agentThinking || 0 },
        ].sort((a, b) => b.val - a.val);
        for (const sub of subRows) {
          const subRelPct = sub.val > 0 ? Math.max(3, Math.round((sub.val / maxCatVal) * 100)) : 0;
          activeHtml.push(`
          <div class="cat-row sub">
            <span class="swatch" style="background:${c.color}"></span>
            <span class="cat-label-wrap"><span class="cat-label">${esc(sub.label)}</span></span>
            <span class="cat-bar-cell"><span class="cat-bar-fill" style="width:${subRelPct}%;background:${c.color};opacity:0.65"></span></span>
            <span class="cat-tok mono">${fmtTok(sub.val)}</span>
            <span class="cat-pct mono">${fmtPct(sub.val, limit)}</span>
          </div>
          `);
        }
      }
      if (c.key === 'toolCalls' && isExpanded) {
        const subRows = [
          { label: 'Tool outputs', val: cats.toolCallOutputs || 0 },
          { label: 'Tool arguments', val: cats.toolCallArgs || 0 },
        ].sort((a, b) => b.val - a.val);
        for (const sub of subRows) {
          const subRelPct = sub.val > 0 ? Math.max(3, Math.round((sub.val / maxCatVal) * 100)) : 0;
          activeHtml.push(`
          <div class="cat-row sub">
            <span class="swatch" style="background:${c.color}"></span>
            <span class="cat-label-wrap"><span class="cat-label">${esc(sub.label)}</span></span>
            <span class="cat-bar-cell"><span class="cat-bar-fill" style="width:${subRelPct}%;background:${c.color};opacity:0.65"></span></span>
            <span class="cat-tok mono">${fmtTok(sub.val)}</span>
            <span class="cat-pct mono">${fmtPct(sub.val, limit)}</span>
          </div>
          `);
        }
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

  function buildSessionCostSummary(snap, billingFilter = 'all') {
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

  function renderTotalCost(snap) {
    const body = $('body-total-cost');
    if (!body) return false;
    const tc = snap?.totalCost;
    const paygTc = tc?.payg || null;
    const activeBilling = state.costBilling === 'auto'
      ? (snap?.billing?.latestMode === 'payg' ? 'payg' : 'quota')
      : state.costBilling;
    const isPayg = activeBilling === 'payg';

    const quotaSessionSum = buildSessionCostSummary(snap, 'quota');
    const paygSessionSum = buildSessionCostSummary(snap, 'payg');
    const sessionSum = isPayg ? paygSessionSum : quotaSessionSum;

    const hasAnyQuota = Boolean(
      quotaSessionSum.totalTokens > 0 ||
      quotaSessionSum.totalTurns > 0 ||
      (tc && (tc.sessionCount > 0 || tc.totalTokens > 0))
    );
    const hasAnyPayg = Boolean(
      paygSessionSum.totalTokens > 0 ||
      paygSessionSum.totalTurns > 0 ||
      (paygTc && (paygTc.sessionCount > 0 || paygTc.totalTokens > 0))
    );

    if (!hasAnyQuota && !hasAnyPayg) {
      body.innerHTML = `<div class="cost-note">${esc(t('noCostData'))}</div>`;
      renderEfficiencyCompareCard(snap, 'session', isPayg, null, false);
      renderQuotaHistoryCard(snap, false);
      return false;
    }

    const plan = getActivePlan(snap);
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
    const isQuota = !isPayg && state.costUnit === 'quota';
    const wkUnit = t('qhWin7d');

    const fmtCostOrQuota = (usd) => {
      if (!isQuota) return fmtUsd(usd);
      return activeRange === 'session' || activeRange === 'today'
        ? `~${fmtQuotaPct(usd, plan.fiveHourUsd, '5h')}`
        : `~${fmtQuotaPct(usd, plan.weeklyUsd, wkUnit)}`;
    };
    const fmtAltUnit = (usd) => {
      if (isQuota) return fmtUsd(usd);
      return activeRange === 'session' || activeRange === 'today'
        ? `~${fmtQuotaPct(usd, plan.fiveHourUsd, '5h')}`
        : `~${fmtQuotaPct(usd, plan.weeklyUsd, wkUnit)}`;
    };

    const periodPrompt = (p) => (p.inputTokens || 0) + (p.cachedTokens || 0);
    const periodCachePct = (p) => {
      if (typeof p.cacheHitRatio === 'number') return p.cacheHitRatio;
      const tot = periodPrompt(p);
      return tot > 0 ? Number(((p.cachedTokens / tot) * 100).toFixed(1)) : 0;
    };

    const paygAllUsd = Number(paygTc?.totalCostUsd) || paygSessionSum.totalCostUsd || 0;
    const paygTabLabel = paygAllUsd > 0 ? `${t('payg')} · ${fmtUsd(paygAllUsd)}` : t('payg');

    const periodOptions = [
      { id: 'session', label: t('periodSession'), short: t('periodSessionShort'), enabled: true },
      { id: 'today', label: t('periodToday'), short: t('periodTodayShort'), enabled: Boolean(todaySum) },
      { id: '7d', label: t('period7d'), short: t('period7dShort'), enabled: Boolean(last7) },
      { id: '30d', label: t('period30d'), short: t('period30dShort'), enabled: Boolean(last30) },
      { id: 'all', label: t('periodAll'), short: t('periodAllShort'), enabled: true },
    ];
    const activePeriodObj = periodOptions.find((p) => p.id === activeRange) || periodOptions[0];

    const billingToggleHtml = hasAnyPayg
      ? `
        <div class="segmented" role="tablist" aria-label="Billing source">
          <button type="button" class="seg-btn${!isPayg ? ' on' : ''}" data-cost-billing="quota" role="tab" aria-selected="${!isPayg}">${esc(t('quota'))}</button>
          <button type="button" class="seg-btn${isPayg ? ' on' : ''}" data-cost-billing="payg" role="tab" aria-selected="${isPayg}">${esc(paygTabLabel)}</button>
        </div>`
      : `<span class="cost-plan-tag mono">${esc(plan.label)} · ${isQuota ? '%' : '$'}</span>`;

    const periodMenuHtml = state.periodPickerOpen
      ? `
        <div class="period-menu" role="menu">
          ${periodOptions.map((opt) => `
            <button type="button" class="period-opt${opt.id === activeRange ? ' on' : ''}" data-cost-range="${opt.id}" role="menuitem"${opt.enabled ? '' : ' disabled'}>${esc(opt.label)}</button>
          `).join('')}
        </div>`
      : '';

    const controlsHtml = `
      <div class="cost-controls-compact">
        ${billingToggleHtml}
        <div class="period-dd-wrap">
          <button type="button" class="period-dd-btn${state.periodPickerOpen ? ' on' : ''}" data-toggle-period-picker aria-expanded="${state.periodPickerOpen}">
            <span>${esc(activePeriodObj.short)}</span>
            <span class="plan-tag">▾</span>
          </button>
          ${periodMenuHtml}
        </div>
      </div>
    `;

    const heroMetaParts = [];
    if (activeRange !== 'session') heroMetaParts.push(`${active.sessionCount}s`);
    heroMetaParts.push(`${active.totalTurns}t`);
    heroMetaParts.push(`${periodCachePct(active)}% cache`);
    if (activeRange === '30d' || activeRange === '7d') {
      const days = activeRange === '7d' ? 7 : 30;
      heroMetaParts.push(`${fmtCostOrQuota((active.totalCostUsd || 0) / days)}/d`);
    }

    const heroTitle = isPayg
      ? `${fmtUsd(active.totalCostUsd)} · Pay-as-you-go API`
      : `${fmtUsd(active.totalCostUsd)} · ${plan.label} (${plan.note})`;

    const hasUsage = active.totalTurns > 0 || active.totalTokens > 0;
    const altOrBreakdown = !isPayg
      ? `<span class="hero-sub-alt mono">${esc(fmtAltUnit(active.totalCostUsd))}</span>`
      : `<span class="hero-sub-alt mono">in ${fmtUsd(active.inputCostUsd)} · c ${fmtUsd(active.cachedCostUsd)} · out ${fmtUsd(active.outputCostUsd)}</span>`;

    const hasCavemanSaved = (active.cavemanSavedUsd || 0) > 0 || (active.cavemanSavedTokens || 0) > 0;
    const cavemanLineHtml = hasUsage && hasCavemanSaved
      ? `<div class="hero-sub-row hero-sub-caveman mono"><span>Caveman</span><span class="caveman-cost-val">~${fmtTok(active.cavemanSavedTokens || 0)} · ~${esc(fmtCostOrQuota(active.cavemanSavedUsd || 0))}</span></div>`
      : '';
    const hasHandoffSaved = (active.handoffSavedUsd || 0) > 0 || (active.handoffSavedTokens || 0) > 0;
    const showHandoffHero = hasUsage && (hasHandoffSaved || hasCavemanSaved || snap?.handoff?.installed || snap?.handoff?.exported);
    const handoffIdleText =
      activeRange === 'session' && snap?.handoff?.exported
        ? (state.lang === 'tr'
          ? `devredildi (~${fmtTok(snap.handoff.avoidedCarryPerTurn || 0)}/tur yeni oturumda)`
          : `exported (~${fmtTok(snap.handoff.avoidedCarryPerTurn || 0)}/turn in next chat)`)
        : (state.lang === 'tr' ? '0 tok · hazır (/handoff)' : '0 tok · ready (/handoff)');
    const handoffLineHtml = showHandoffHero
      ? hasHandoffSaved
        ? `<div class="hero-sub-row hero-sub-caveman mono"><span>Handoff</span><span class="caveman-cost-val">~${fmtTok(active.handoffSavedTokens || 0)} · ~${esc(fmtCostOrQuota(active.handoffSavedUsd || 0))}</span></div>`
        : `<div class="hero-sub-row hero-sub-caveman mono"><span>Handoff</span><span class="hero-sub-alt">${esc(handoffIdleText)}</span></div>`
      : '';

    const heroHtml = `
      <div class="period-hero-card" title="${esc(heroTitle)}">
        <div class="period-hero-top">
          <span class="period-hero-val mono">${esc(fmtCostOrQuota(active.totalCostUsd))}</span>
          <span class="period-hero-meta mono">${esc(heroMetaParts.join(' · '))}</span>
        </div>
        ${hasUsage ? `
        <div class="hero-sub-row mono">
          <span class="hero-sub-tok">${fmtTok(active.totalTokens)} (${fmtTok(active.inputTokens)} in · ${fmtTok(active.cachedTokens)} c · ${fmtTok(active.outputTokens)} out)</span>
          ${altOrBreakdown}
        </div>
        ${cavemanLineHtml}
        ${handoffLineHtml}` : `<div class="hero-sub-empty">${esc(isPayg ? t('noPaygPeriod') : t('noQuotaPeriod'))}</div>`}
      </div>
    `;

    const modelAccordions = (active.byModel || [])
      .map((m, idx) => `
        <details class="acc"${idx === 0 ? ' open' : ''}>
          <summary>
            <span class="acc-title">${esc(m.label)}</span>
            <span class="acc-count mono">${esc(fmtCostOrQuota(m.costUsd))}</span>
          </summary>
          <div class="acc-body">
            <div class="item-row">
              <span class="item-name">${esc(t('volume'))}</span>
              <span class="item-tok mono">${activeRange !== 'session' ? `${m.sessions}s · ` : ''}${m.turns} ${m.turns === 1 ? t('turn') : t('turns')}</span>
            </div>
            <div class="item-row">
              <span class="item-name">In / Cache / Out</span>
              <span class="item-tok mono">${fmtTok(m.inputTokens)} / ${fmtTok(m.cachedTokens)} / ${fmtTok(m.outputTokens)}</span>
            </div>
            ${!isPayg ? `
            <div class="item-row">
              <span class="item-name">${esc(isQuota ? t('apiEquiv') : t('quotaEquiv'))}</span>
              <span class="item-tok mono">${esc(fmtAltUnit(m.costUsd))}</span>
            </div>` : ''}
          </div>
        </details>
      `)
      .join('');

    const topConvs = activeRange !== 'session' && Array.isArray(active.topConversations) ? active.topConversations : [];
    const topConvsHtml = topConvs.length > 0
      ? `
        <details class="acc">
          <summary>
            <span class="acc-title">${esc(t('topConvs'))}</span>
            <span class="acc-count mono">${topConvs.length}</span>
          </summary>
          <div class="acc-body">
            ${topConvs.map((c) => {
              const dt = c.lastStepAt
                ? new Date(c.lastStepAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                : '';
              const shortId = String(c.id || '').slice(0, 8);
              const label = c.primaryModel ? `${shortId} · ${c.primaryModel}` : shortId;
              return `
                <div class="item-row clickable" data-open-conv="${esc(c.id)}" role="button" tabindex="0" title="${esc(c.id)} · ${c.turns}t · ${fmtTok(c.totalTokens)}">
                  <span class="item-main">
                    <span class="item-name mono">${esc(label)}</span>
                    ${dt ? `<span class="badge">${esc(dt)}</span>` : ''}
                  </span>
                  <span class="item-tok mono">${esc(fmtCostOrQuota(c.costUsd))}</span>
                </div>
              `;
            }).join('')}
          </div>
        </details>
      `
      : '';

    body.innerHTML = `
      ${controlsHtml}
      ${heroHtml}
      ${modelAccordions || topConvsHtml ? `<div class="accordions">${modelAccordions}${topConvsHtml}</div>` : ''}
    `;
    renderEfficiencyCompareCard(snap, activeRange, isPayg, plan, true);
    renderQuotaHistoryCard(snap, !isPayg);
    return true;
  }

  function buildSessionComparison(snap, isPayg, poolRates, plan) {
    const mode = isPayg ? 'payg' : 'quota';
    const rawModels = (snap?.details?.modelUsage || []).filter(
      (m) => (m.billingMode || 'quota') === mode && (Number(m.turns) || 0) > 0
    );
    const windowKind = '5h';
    if (rawModels.length === 0) {
      return { windowKind, strategies: [], models: [], deltaSummary: { totalSamples: 0, pureSamples: 0, windowKind } };
    }

    const is3p = (id) => /^(?:claude|gpt|o1|o3|o4)/i.test(String(id || ''));
    const isOrch = (id) => /orchestrator/i.test(String(id || ''));
    const shortName = (lbl) =>
      String(lbl || '')
        .replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, '')
        .replace(/^Orchestrator\s*\([^)]*\)/i, 'Orch')
        .replace(/\s*\(Medium\)$/i, ' Med')
        .replace(/\s*\(High\)$/i, ' High')
        .replace(/\s*\(Low\)$/i, ' Low')
        .replace(/\s*\(Xhigh\)$/i, ' XHigh')
        .trim();

    const planUsdPer1Pct = plan && plan.fiveHourUsd > 0 ? plan.fiveHourUsd / 100 : null;
    const finalize = (item) => {
      const prompt = item.inputTokens + item.cachedTokens;
      const cacheHitRatio = prompt > 0 ? Number(((item.cachedTokens / prompt) * 100).toFixed(1)) : 0;
      const billedTokens = Math.round(item.inputTokens + item.cachedTokens * 0.1 + item.outputTokens * 6);
      const costPerTurn = item.turns > 0 ? item.costUsd / item.turns : 0;
      const outPerTurn = item.turns > 0 ? Math.round(item.outputTokens / item.turns) : 0;
      const usdPer1Pct = !isPayg ? (poolRates?.[item.groupKind]?.[windowKind] || planUsdPer1Pct) : null;
      const estQuotaPct = usdPer1Pct && usdPer1Pct > 0 && item.costUsd > 0
        ? Number((item.costUsd / usdPer1Pct).toFixed(2))
        : null;
      const estTokensPerPct = estQuotaPct && estQuotaPct > 0 ? Math.round(item.totalTokens / estQuotaPct) : null;
      const estBilledPerPct = estQuotaPct && estQuotaPct > 0 ? Math.round(billedTokens / estQuotaPct) : null;
      return {
        ...item,
        billedTokens,
        cacheHitRatio,
        costPerTurn,
        costPerSession: item.costUsd,
        outPerTurn,
        turnsPerSession: item.turns,
        estQuotaPct,
        estTokensPerPct,
        estBilledPerPct,
        exactTokensPerPct: null,
        exactBilledPerPct: null,
        exactSamples: 0,
        exactDeltaPct: 0,
        rateSource: poolRates?.[item.groupKind]?.[windowKind] ? 'calibrated' : 'plan',
      };
    };

    const models = rawModels.map((m) =>
      finalize({
        key: m.id,
        label: m.label || m.id,
        kind: 'model',
        groupKind: is3p(m.id) ? '3p' : 'gemini',
        sessions: 1,
        turns: Number(m.turns) || 0,
        inputTokens: Number(m.inputTokens) || 0,
        cachedTokens: Number(m.cachedTokens) || 0,
        outputTokens: Number(m.outputTokens) || 0,
        totalTokens: Number(m.totalTokens) || 0,
        costUsd: Number(m.costUsd) || 0,
      })
    );

    const hasOrch = rawModels.some((m) => isOrch(m.id));
    const nonOrch = rawModels.filter((m) => !isOrch(m.id));
    const total = rawModels.reduce(
      (acc, m) => {
        acc.turns += Number(m.turns) || 0;
        acc.inputTokens += Number(m.inputTokens) || 0;
        acc.cachedTokens += Number(m.cachedTokens) || 0;
        acc.outputTokens += Number(m.outputTokens) || 0;
        acc.totalTokens += Number(m.totalTokens) || 0;
        acc.costUsd += Number(m.costUsd) || 0;
        if (is3p(m.id)) acc.c3p += Number(m.costUsd) || 0;
        else acc.cGem += Number(m.costUsd) || 0;
        return acc;
      },
      { turns: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, totalTokens: 0, costUsd: 0, c3p: 0, cGem: 0 }
    );
    const domGroup = total.c3p > total.cGem ? '3p' : 'gemini';

    if (hasOrch && nonOrch.length > 0) {
      nonOrch.sort((a, b) => (Number(b.costUsd) - Number(a.costUsd)) || (Number(b.totalTokens) - Number(a.totalTokens)));
      const exec = nonOrch[0];
      models.unshift(
        finalize({
          key: `combo:orch+${exec.id}`,
          label: `Orch + ${shortName(exec.label || exec.id)}`,
          kind: 'combo',
          groupKind: is3p(exec.id) ? '3p' : 'gemini',
          sessions: 1,
          turns: total.turns,
          inputTokens: total.inputTokens,
          cachedTokens: total.cachedTokens,
          outputTokens: total.outputTokens,
          totalTokens: total.totalTokens,
          costUsd: total.costUsd,
        })
      );
    }

    const stratKey = hasOrch ? 'orchestrator' : rawModels.length >= 2 ? 'multi' : 'single';
    const strategies = [
      finalize({
        key: stratKey,
        label: stratKey,
        kind: 'strategy',
        groupKind: domGroup,
        sessions: 1,
        turns: total.turns,
        inputTokens: total.inputTokens,
        cachedTokens: total.cachedTokens,
        outputTokens: total.outputTokens,
        totalTokens: total.totalTokens,
        costUsd: total.costUsd,
      }),
    ];

    return { windowKind, strategies, models, deltaSummary: { totalSamples: 0, pureSamples: 0, windowKind } };
  }

  function renderEfficiencyCompareCard(snap, activeRange, isPayg, plan, visible = true) {
    const box = $('body-efficiency-compare');
    if (!box) return;
    if (!visible) {
      box.innerHTML = '';
      return;
    }

    const cmpRoot = isPayg ? snap?.efficiencyCompare?.payg : snap?.efficiencyCompare?.quota;
    const poolRates = cmpRoot?.poolRates || null;
    const periodData =
      activeRange === 'all'
        ? cmpRoot?.allTime
        : activeRange === '30d'
          ? cmpRoot?.last30Days
          : activeRange === '7d'
            ? cmpRoot?.last7Days
            : activeRange === 'today'
              ? cmpRoot?.today
              : buildSessionComparison(snap, isPayg, poolRates, plan);

    if (!periodData) {
      box.innerHTML = '';
      return;
    }

    const winKind = periodData.windowKind || (activeRange === 'session' || activeRange === 'today' ? '5h' : 'weekly');
    const winLabel = isPayg ? 'API' : (winKind === '5h' ? '5h' : t('qhWin7d'));
    const periodLabelMap = {
      session: t('periodSessionShort'),
      today: t('periodTodayShort'),
      '7d': t('period7dShort'),
      '30d': t('period30dShort'),
      all: t('periodAllShort'),
    };
    const view = state.cmpView === 'strategies' ? 'strategies' : 'models';
    const metric = state.cmpMetric === 'billed' ? 'billed' : 'tok';
    const rows = view === 'strategies' ? (periodData.strategies || []) : (periodData.models || []);

    const headerHtml = `
      <div class="qh-head">
        <div class="qh-title-wrap">
          <span class="qh-title">${esc(t('cmpTitle'))}</span>
          <span class="qh-sub">${esc(periodLabelMap[activeRange] || '')} · ${esc(winLabel)}</span>
        </div>
        <div class="qh-controls">
          <div class="segmented" role="group" aria-label="Compare grouping">
            <button type="button" class="seg-btn${view === 'models' ? ' on' : ''}" data-cmp-view="models">${esc(t('cmpModels'))}</button>
            <button type="button" class="seg-btn${view === 'strategies' ? ' on' : ''}" data-cmp-view="strategies">${esc(t('cmpModes'))}</button>
          </div>
          <div class="segmented" role="group" aria-label="Efficiency metric">
            <button type="button" class="seg-btn${metric === 'tok' ? ' on' : ''}" data-cmp-metric="tok">${esc(isPayg ? t('cmpRawPayg') : t('cmpRaw'))}</button>
            <button type="button" class="seg-btn${metric === 'billed' ? ' on' : ''}" data-cmp-metric="billed">${esc(isPayg ? t('cmpBilledPayg') : t('cmpBilled'))}</button>
          </div>
        </div>
      </div>
    `;

    if (rows.length === 0) {
      box.innerHTML = `
        <div class="qh-card cmp-card">
          ${headerHtml}
          <div class="qh-empty">${esc(t('cmpEmpty'))}</div>
        </div>
      `;
      return;
    }

    const planUsdPer1Pct = plan
      ? ((winKind === '5h' ? plan.fiveHourUsd : plan.weeklyUsd) / 100)
      : null;

    const stratLabel = (k) => (k === 'orchestrator' ? t('cmpOrch') : k === 'multi' ? t('cmpMulti') : t('cmpSingle'));

    // Compute display rate per row and find best rate for subtle highlight
    const enriched = rows.slice(0, 10).map((r) => {
      let rateVal = null;
      let isExact = false;
      let quotaPct = r.estQuotaPct;

      if (isPayg) {
        if (r.costUsd > 0) {
          rateVal = Math.round((metric === 'billed' ? r.billedTokens : r.totalTokens) / r.costUsd);
        }
      } else {
        const exactVal = metric === 'billed' ? r.exactBilledPerPct : r.exactTokensPerPct;
        const estVal = metric === 'billed' ? r.estBilledPerPct : r.estTokensPerPct;
        if (exactVal != null && exactVal > 0) {
          rateVal = exactVal;
          isExact = true;
        } else if (estVal != null && estVal > 0) {
          rateVal = estVal;
        } else if (planUsdPer1Pct && planUsdPer1Pct > 0 && r.costUsd > 0) {
          const pct = r.costUsd / planUsdPer1Pct;
          quotaPct = Number(pct.toFixed(2));
          rateVal = pct > 0 ? Math.round((metric === 'billed' ? r.billedTokens : r.totalTokens) / pct) : null;
        }
      }

      return { ...r, _rateVal: rateVal, _isExact: isExact, _quotaPct: quotaPct };
    });

    const maxRate = enriched.reduce((m, r) => (r._rateVal != null && r._rateVal > m ? r._rateVal : m), 0);
    const anyExact = enriched.some((r) => r._isExact);

    const rowsHtml = enriched
      .map((r) => {
        const name = r.kind === 'strategy' ? stratLabel(r.key) : r.label;
        const tag = r.kind === 'combo'
          ? '<span class="cmp-tag combo">mix</span>'
          : r._isExact
            ? `<span class="cmp-tag exact" title="${r.exactSamples} Δ (${r.exactDeltaPct}%)">${esc(t('cmpExact'))}</span>`
            : '';
        const isBest = enriched.length > 1 && r._rateVal != null && r._rateVal === maxRate;
        const rateStr = r._rateVal != null
          ? `${!isPayg && !r._isExact ? '~' : ''}${fmtTok(r._rateVal)}`
          : '—';
        const cacheStr = `${r.cacheHitRatio.toFixed(0)}%`;
        const turnCostStr = fmtUsd(r.costPerTurn);
        const tailStr = isPayg
          ? `${r.turns}t`
          : r._quotaPct != null
            ? `${r._quotaPct >= 10 ? r._quotaPct.toFixed(0) : r._quotaPct.toFixed(1)}%`
            : '—';
        const tip = [
          `${name} (${r.sessions} conv · ${r.turns}t)`,
          `In ${fmtTok(r.inputTokens)} · Cache ${fmtTok(r.cachedTokens)} (${r.cacheHitRatio}%) · Out ${fmtTok(r.outputTokens)}`,
          `Out/turn ${fmtTok(r.outPerTurn)} · $/conv ${fmtUsd(r.costPerSession)}`,
          r._isExact ? `Exact: ${r.exactSamples} ticks (${r.exactDeltaPct}% ${winKind})` : '',
        ].filter(Boolean).join(' · ');

        return `
          <div class="cmp-row${isBest ? ' best' : ''}" title="${esc(tip)}">
            <span class="cmp-c-name"><span class="cmp-name-txt">${esc(name)}</span>${tag}</span>
            <span class="cmp-c-rate mono${isBest ? ' tone-good' : ''}">${esc(rateStr)}</span>
            <span class="cmp-c-cache mono">${esc(cacheStr)}</span>
            <span class="cmp-c-turn mono">${esc(turnCostStr)}</span>
            <span class="cmp-c-quota mono">${esc(tailStr)}</span>
          </div>
        `;
      })
      .join('');

    const deltaSum = periodData.deltaSummary || {};
    const footText = isPayg
      ? `${t('cmpRawPayg')} / ${t('cmpBilledPayg')} · Billed = in + 0.1×cache + 6×out`
      : anyExact
        ? `${t('cmpFootExact')} (${deltaSum.pureSamples || 0}Δ)`
        : t('cmpFootEst');

    box.innerHTML = `
      <div class="qh-card cmp-card">
        ${headerHtml}
        <div class="qh-table">
          <div class="cmp-row cmp-row-head">
            <span>${esc(t('cmpColName'))}</span>
            <span class="qh-r">${esc(isPayg ? (metric === 'billed' ? t('cmpBilledPayg') : t('cmpRawPayg')) : (metric === 'billed' ? t('cmpBilled') : t('cmpRaw')))}</span>
            <span class="qh-r">${esc(t('cmpColCache'))}</span>
            <span class="qh-r">${esc(t('cmpColTurn'))}</span>
            <span class="qh-r">${esc(isPayg ? t('cmpColTurns') : t('cmpColQuota'))}</span>
          </div>
          ${rowsHtml}
        </div>
        <div class="qh-foot">${esc(footText)}</div>
      </div>
    `;
  }

  function fmtCycleDate(startMs, endMs, windowKind) {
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

  function fmtSignedPct(v) {
    if (v == null || !Number.isFinite(v)) return '—';
    const sign = v > 0 ? '+' : '';
    return `${sign}${v.toFixed(1)}%`;
  }

  function buildQuotaSparkline(cycles, baselineAvg) {
    const pts = [...cycles]
      .reverse()
      .filter((c) => c.tokensPerPct != null && c.tokensPerPct > 0);
    if (pts.length < 2) return '';
    const W = 240;
    const H = 38;
    const padX = 4;
    const padY = 5;
    const vals = pts.map((p) => p.tokensPerPct);
    const maxV = Math.max(...vals, baselineAvg || 0) * 1.08;
    const minV = Math.min(...vals, baselineAvg || Infinity) * 0.92;
    const span = Math.max(1, maxV - minV);
    const xAt = (i) => padX + (i / (pts.length - 1)) * (W - padX * 2);
    const yAt = (v) => H - padY - ((v - minV) / span) * (H - padY * 2);
    const poly = pts.map((p, i) => `${xAt(i).toFixed(1)},${yAt(p.tokensPerPct).toFixed(1)}`).join(' ');
    const baseLine = baselineAvg != null && Number.isFinite(baselineAvg)
      ? `<line x1="${padX}" y1="${yAt(baselineAvg).toFixed(1)}" x2="${W - padX}" y2="${yAt(baselineAvg).toFixed(1)}" class="qh-spark-base" />`
      : '';
    const dots = pts
      .map((p, i) => `<circle cx="${xAt(i).toFixed(1)}" cy="${yAt(p.tokensPerPct).toFixed(1)}" r="${i === pts.length - 1 ? 2.8 : 2}" class="qh-spark-dot${p.lowSample ? ' low' : ''}" />`)
      .join('');
    return `
      <svg class="qh-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Token per 1% quota trend">
        ${baseLine}
        <polyline points="${poly}" class="qh-spark-line" />
        ${dots}
      </svg>
    `;
  }

  function renderQuotaHistoryCard(snap, visible = true) {
    const box = $('body-quota-history');
    if (!box) return;
    if (!visible) {
      box.innerHTML = '';
      return;
    }
    const qh = snap?.quotaHistory;
    if (!qh) {
      box.innerHTML = '';
      return;
    }

    const groupKind = state.quotaHistGroup === '3p' ? '3p' : 'gemini';
    const winKind = state.quotaHistWindow === '5h' ? '5h' : 'weekly';
    const series = qh[groupKind]?.[winKind];
    const cycles = Array.isArray(series?.cycles) ? series.cycles : [];
    const curr = series?.current || null;

    const trendMeta = (trend, delta) => {
      if (trend === 'down') return { cls: 'tone-bad', text: `↓ ${fmtSignedPct(delta)} ${t('qhDown')}` };
      if (trend === 'up') return { cls: 'tone-good', text: `↑ ${fmtSignedPct(delta)} ${t('qhUp')}` };
      if (trend === 'same') return { cls: 'tone-flat', text: `≈ ${t('qhSame')} (${fmtSignedPct(delta)})` };
      return { cls: 'tone-flat', text: t('qhGathering') };
    };

    const tokTrend = trendMeta(series?.trend, series?.vsBaselineTokensPct);
    const usdTrend = trendMeta(series?.usdTrend, series?.vsBaselineUsdPct);
    const fmtRoundUsd = (v) => {
      if (v == null || !Number.isFinite(v)) return '—';
      return v >= 10 ? `$${Math.round(v)}` : fmtUsd(v);
    };

    const headerHtml = `
      <div class="qh-head">
        <div class="qh-title-wrap">
          <span class="qh-title">${esc(t('qhTitle'))}</span>
          <span class="qh-sub">${esc(winKind === 'weekly' ? t('qhWeekly') : t('qh5h'))} · Tok / 1%</span>
        </div>
        <div class="qh-controls">
          <div class="segmented" role="group" aria-label="Model group">
            <button type="button" class="seg-btn${groupKind === 'gemini' ? ' on' : ''}" data-qh-group="gemini">Gem</button>
            <button type="button" class="seg-btn${groupKind === '3p' ? ' on' : ''}" data-qh-group="3p">3P</button>
          </div>
          <div class="segmented" role="group" aria-label="Quota window">
            <button type="button" class="seg-btn${winKind === 'weekly' ? ' on' : ''}" data-qh-window="weekly">${esc(t('qhWin7d'))}</button>
            <button type="button" class="seg-btn${winKind === '5h' ? ' on' : ''}" data-qh-window="5h">5h</button>
          </div>
        </div>
      </div>
    `;

    if (!curr || cycles.length === 0) {
      box.innerHTML = `
        <div class="qh-card">
          ${headerHtml}
          <div class="qh-empty">${esc(t('qhEmpty'))}</div>
        </div>
      `;
      return;
    }

    const currTokRate = curr.tokensPerPct != null ? `${fmtTok(curr.tokensPerPct)}/1%` : '—';
    const currUsdFull = curr.estFullUsd != null ? fmtRoundUsd(curr.estFullUsd) : '—';
    const baseTokRate = series.baselineAvgTokensPerPct != null ? `${fmtTok(series.baselineAvgTokensPerPct)}/1%` : '—';
    const baseUsdFull = series.baselineAvgEstFullUsd != null ? fmtRoundUsd(series.baselineAvgEstFullUsd) : '—';

    const summaryHtml = `
      <div class="qh-summary">
        <div class="qh-verdict-row">
          <span class="qh-badge ${tokTrend.cls}">${esc(tokTrend.text)}</span>
          ${curr.lowSample ? `<span class="qh-low-pill">${esc(t('qhLow'))}</span>` : ''}
        </div>
        <div class="qh-metrics">
          <div class="qh-metric">
            <span class="qh-m-label">${esc(t('qhCurrCycle'))}</span>
            <span class="qh-m-val mono">${esc(currTokRate)}</span>
            <span class="qh-m-sub mono">${esc(t('qhAvg'))}: ${esc(baseTokRate)} (${series.baselineCount} ${esc(t('qhSampleAbbr'))})</span>
          </div>
          <div class="qh-metric">
            <span class="qh-m-label">${esc(t('qhEstFull'))}</span>
            <span class="qh-m-val mono">${esc(currUsdFull)}</span>
            <span class="qh-m-sub mono ${usdTrend.cls}">${esc(t('qhAvg'))}: ${esc(baseUsdFull)}${series.vsBaselineUsdPct != null ? ` · ${fmtSignedPct(series.vsBaselineUsdPct)}` : ''}</span>
          </div>
        </div>
      </div>
    `;

    const sparkHtml = buildQuotaSparkline(cycles, series.baselineAvgTokensPerPct);

    const rowsHtml = cycles
      .slice(0, 8)
      .map((c, idx) => {
        const dateStr = fmtCycleDate(c.cycleStartMs, c.cycleEndMs, winKind);
        const dCls =
          c.deltaTokensPct == null
            ? 'tone-flat'
            : c.deltaTokensPct <= -5
              ? 'tone-bad'
              : c.deltaTokensPct >= 5
                ? 'tone-good'
                : 'tone-flat';
        const deltaStr = c.lowSample
          ? 'low'
          : c.deltaTokensPct != null
            ? fmtSignedPct(c.deltaTokensPct)
            : '—';
        return `
          <div class="qh-row${idx === 0 ? ' current' : ''}${c.lowSample ? ' low' : ''}" title="In ${fmtTok(c.inputTokens)} · Cache ${fmtTok(c.cachedTokens)} · Out ${fmtTok(c.outputTokens)} · ${fmtUsd(c.costUsd)} (${c.samples} samples)">
            <span class="qh-c-date">${esc(dateStr)}${idx === 0 ? ` <span class="qh-now">${esc(t('qhActive'))}</span>` : ''}</span>
            <span class="qh-c-pct mono">${c.usedPct.toFixed(1)}%</span>
            <span class="qh-c-tok mono">${fmtTok(c.totalTokens)}</span>
            <span class="qh-c-rate mono">${c.tokensPerPct != null ? fmtTok(c.tokensPerPct) : '—'}</span>
            <span class="qh-c-usd mono">${fmtRoundUsd(c.estFullUsd)}</span>
            <span class="qh-c-delta mono ${dCls}">${esc(deltaStr)}</span>
          </div>
        `;
      })
      .join('');

    box.innerHTML = `
      <div class="qh-card">
        ${headerHtml}
        ${summaryHtml}
        ${sparkHtml}
        <div class="qh-table">
          <div class="qh-row qh-row-head">
            <span>${esc(t('qhColCycle'))}</span>
            <span class="qh-r">${esc(t('qhColQuota'))}</span>
            <span class="qh-r">${esc(t('qhColTok'))}</span>
            <span class="qh-r">${esc(t('qhColRate'))}</span>
            <span class="qh-r">${esc(t('qhColFull'))}</span>
            <span class="qh-r">${esc(t('qhColDelta'))}</span>
          </div>
          ${rowsHtml}
        </div>
        <div class="qh-foot">${esc(t('qhFoot'))}</div>
      </div>
    `;
  }

  function renderToolsQuick(snap) {
    const box = $('body-tools-quick');
    if (!box) return;
    const d = snap?.details || {};
    const rows = [];

    const heavy = (d.heavyToolCalls || []).slice(0, 6);
    if (heavy.length > 0) {
      rows.push(`<div class="group-head">Heaviest tool calls (${d.totalToolCalls || heavy.length} total)</div>`);
      for (const t of heavy) {
        const label = t.label || t.toolName || 'tool';
        rows.push(`
          <div class="item-row clickable" data-target="sec-tools" role="button" tabindex="0">
            <span class="item-main">
              <span class="item-name" title="${esc(label)}">${esc(label)}</span>
              ${t.stepIndex != null ? `<span class="badge">s${t.stepIndex}</span>` : ''}
            </span>
            <span class="item-right"><span class="item-tok mono">${fmtTok(t.tokens)}</span></span>
          </div>
        `);
      }
    }

    const activeSkills = (d.skills || []).filter((s) => s.loaded).slice(0, 5);
    if (activeSkills.length > 0) {
      rows.push(`<div class="group-head">Active skills (${activeSkills.length})</div>`);
      for (const s of activeSkills) {
        const skTok = (s.indexTokens || 0) + (s.bodyTokens || 0);
        rows.push(`
          <div class="item-row clickable" data-target="sec-skills" role="button" tabindex="0">
            <span class="item-main"><span class="item-name">${esc(s.name)}</span></span>
            <span class="item-right"><span class="item-tok mono">${fmtTok(skTok)}</span></span>
          </div>
        `);
      }
    }

    const cm = snap?.caveman;
    if (cm && cm.active) {
      const cmUsd = computeCavemanUsdSavings(snap);
      rows.push(`<div class="group-head">Caveman mode</div>`);
      rows.push(`
        <div class="item-row clickable" data-target="sec-caveman" role="button" tabindex="0">
          <span class="item-main"><span class="item-name">${esc(cm.mode || 'Active')}</span></span>
          <span class="item-right"><span class="caveman-cost-val mono">~${fmtTok(cm.grossSavedTokens || 0)} tok · ${esc(fmtUsd(cmUsd.grossSavedUsd))}</span></span>
        </div>
      `);
    }

    const ho = snap?.handoff;
    if (ho && (ho.active || ho.exported || ho.installed)) {
      const hoUsd = computeHandoffUsdSavings(snap);
      const isTrHo = state.lang === 'tr';
      const hoModeLabel = ho.active
        ? (ho.handoffFile || 'resumed')
        : ho.exported
          ? (ho.handoffFile || (isTrHo ? 'devredildi' : 'exported'))
          : (isTrHo ? 'hazır (/handoff)' : 'ready (/handoff)');
      const hoRightHtml = ho.active
        ? `<span class="caveman-cost-val mono">~${fmtTok(ho.grossSavedTokens || 0)} tok · ${esc(fmtUsd(hoUsd.grossSavedUsd))}</span>`
        : ho.exported
          ? `<span class="item-tok mono">~${fmtTok(ho.avoidedCarryPerTurn || 0)}/${isTrHo ? 'tur' : 'turn'}</span>`
          : `<span class="item-tok mono">0 tok</span>`;
      rows.push(`<div class="group-head">Phase handoff</div>`);
      rows.push(`
        <div class="item-row clickable" data-target="sec-handoff" role="button" tabindex="0">
          <span class="item-main"><span class="item-name" title="${esc(hoModeLabel)}">${esc(hoModeLabel)}</span></span>
          <span class="item-right">${hoRightHtml}</span>
        </div>
      `);
    }

    box.innerHTML = rows.length > 0
      ? rows.join('')
      : '<div class="cost-note">No tool calls or active skills recorded yet.</div>';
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

  function computeHandoffUsdSavings(snap) {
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
      ? (typeof ho.savedUsd === 'number' && ho.savedUsd > 0
        ? ho.savedUsd
        : ((Number(ho.avoidedCarryPerTurn) || 0) / 1_000_000) *
          ((Number(ho.coldSavedTurns) || 0) * inRate + (Number(ho.warmSavedTurns) || 0) * cachedRate))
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
          const paygBadge = m.billingMode === 'payg'
            ? '<span class="badge payg">API</span>'
            : '';
          const r = m.rates || {};
          const rateNote = r.input != null
            ? ` · Rates/1M: $${r.input} in / $${r.cachedInput} cache / $${r.output} out`
            : '';
          const tip = `${m.label} (${m.id})${m.billingMode === 'payg' ? ' [API PAYG]' : ' [Quota]'} · ${m.turns} turns (${m.turnPercent}%) · Uncached in: ${fmtTok(m.inputTokens)}, Cache read: ${fmtTok(m.cachedTokens)}, Out: ${fmtTok(m.outputTokens)} · Est. API cost: ${fmtUsd(m.costUsd)} (in ${fmtUsd(m.inputCostUsd)}, cache ${fmtUsd(m.cachedCostUsd)}, out ${fmtUsd(m.outputCostUsd)})${rateNote}`;
          return `
            <div class="model-usage-item" title="${esc(tip)}">
              <div class="item-row">
                <div class="item-main">
                  <span class="item-name">${esc(m.label)}</span>
                  ${paygBadge}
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
            ${hasRate ? `<span class="badge ${usd.netSavedUsd >= 0 ? 'loaded' : 'warn'}">${esc(fmtUsdSigned(usd.netSavedUsd))}</span>` : ''}
          </div>
          <div class="item-right"><span class="item-tok num">vs ${fmtTok(cm.estimatedBaselineTokens)} baseline</span></div>
        </div>
        <div class="caveman-note">Estimated from prose tokens outside fenced code blocks at mode target rate${hasRate ? ` ($${usd.outRatePer1M.toFixed(2)}/1M eff. output rate)` : ''}, minus active rule &amp; skill index overhead.</div>
      `;
    }

    // 0c. Handoff savings (right below Caveman savings)
    const ho = snap.handoff;
    const showHandoff = Boolean(ho && (ho.installed || ho.active || ho.exported));
    $('sec-handoff').classList.toggle('hidden', !showHandoff);
    if (showHandoff) {
      visibleSections++;
      const usd = computeHandoffUsdSavings(snap);
      const netSign = (ho.netSavedTokens || 0) >= 0 ? '+' : '-';
      const netAbs = Math.abs(ho.netSavedTokens || 0);
      const hasRate = usd.inRatePer1M > 0;
      const isTrHo = state.lang === 'tr';
      $('count-handoff').innerHTML = ho.active
        ? `~${fmtTok(ho.grossSavedTokens)} saved${usd.grossSavedUsd > 0 ? ` · <span class="cost-val">~${esc(fmtUsd(usd.grossSavedUsd))}</span>` : ''}`
        : ho.exported
          ? (isTrHo ? `devredildi · ~${fmtTok(ho.avoidedCarryPerTurn)}/tur` : `exported · ~${fmtTok(ho.avoidedCarryPerTurn)}/turn`)
          : (isTrHo ? 'hazır' : 'ready');
      const netClass = (ho.netSavedTokens || 0) >= 0 ? 'loaded' : 'warn';
      const rightTarget = ho.active
        ? `~${fmtTok(ho.avoidedCarryPerTurn)}/call avoided`
        : ho.exported
          ? `~${fmtTok(ho.avoidedCarryPerTurn)}/call next chat`
          : '80K–120K phase target';
      const callsDetail = ho.active
        ? `${ho.resumedTurns} (${ho.coldSavedTurns} cold · ${ho.warmSavedTurns} cached · prior ${fmtTok(ho.parentBaselineTokens)})`
        : ho.exported
          ? `exported at ${fmtTok(ho.parentBaselineTokens)} (${esc(ho.handoffFile || 'handoff.md')})`
          : (isTrHo ? 'henüz /handoff ile devralınmadı' : 'not resumed from /handoff yet');
      $('body-handoff').innerHTML = `
        <div class="item-row">
          <div class="item-main">
            <span class="item-name">Status</span>
            <span class="badge ${ho.active ? 'loaded' : ''}">${esc(ho.mode)}</span>
            ${ho.parentMatched ? '<span class="badge loaded">exact parent</span>' : ''}
          </div>
          <div class="item-right">
            <span class="item-tok num">${esc(rightTarget)}</span>
          </div>
        </div>
        <div class="item-row">
          <div class="item-main"><span class="item-name">Resumed calls</span></div>
          <div class="item-right"><span class="item-tok num">${callsDetail}</span></div>
        </div>
        <div class="item-row">
          <div class="item-main"><span class="item-name">Est. input saved (gross)</span></div>
          <div class="item-right"><span class="item-tok num">~${fmtTok(ho.grossSavedTokens)}${ho.active ? ` (${ho.effectiveReductionPct}%)` : ''}${usd.grossSavedUsd > 0 ? ` · <span class="cost-val">~${esc(fmtUsd(usd.grossSavedUsd))}</span>` : ''}</span></div>
        </div>
        <div class="item-row">
          <div class="item-main"><span class="item-name">Handoff overhead (skill + doc)</span></div>
          <div class="item-right"><span class="item-tok num">${fmtTok(ho.overheadTokens)} (${fmtTok(ho.skillOverheadTokens)} + ${fmtTok(ho.handoffDocTokens)})${hasRate && usd.overheadUsd > 0 ? ` · ${esc(fmtUsd(usd.overheadUsd))}` : ''}</span></div>
        </div>
        <div class="item-row">
          <div class="item-main">
            <span class="item-name">Est. net savings</span>
            <span class="badge ${netClass}">${netSign}${fmtTok(netAbs)}</span>
            ${hasRate ? `<span class="badge ${usd.netSavedUsd >= 0 ? 'loaded' : 'warn'}">${esc(fmtUsdSigned(usd.netSavedUsd))}</span>` : ''}
          </div>
          <div class="item-right"><span class="item-tok num">${ho.active ? `vs ${fmtTok(ho.estimatedBaselineTokens)} unsplit` : 'resumes in 1 turn'}</span></div>
        </div>
        <div class="caveman-note">Estimated from parent/pre-handoff context avoided per model call${hasRate ? ` ($${usd.inRatePer1M.toFixed(2)}/1M cold · $${usd.cachedRatePer1M.toFixed(2)}/1M cached)` : ''}, minus /handoff skill &amp; handoff doc tokens.</div>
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

    // 4. Skills (loaded first, then quota-savers, then sorted by bodyTokens) + Quota-Saver Trio recommendations
    const isQuotaSaverName = (n) => n === 'handoff' || n === 'caveman' || n === 'grill-me' || n === 'grilling';
    const sortedSkills = [...d.skills].sort(
      (a, b) =>
        Number(b.loaded) - Number(a.loaded) ||
        Number(isQuotaSaverName(b.name)) - Number(isQuotaSaverName(a.name)) ||
        b.bodyTokens - a.bodyTokens
    );
    const hasHandoff = sortedSkills.some((sk) => sk.name === 'handoff');
    const hasCaveman =
      Boolean(snap.caveman?.installed) ||
      sortedSkills.some((sk) => sk.name === 'caveman' || sk.scope === 'Plugin:caveman');
    const hasGrillMe = sortedSkills.some((sk) => sk.name === 'grill-me' || sk.name === 'grilling');
    const isTrSkills = state.lang === 'tr';

    const recDefs = [];
    if (!hasGrillMe) {
      recDefs.push({
        name: '/grill-me',
        cmd: 'npx skills add mattpocock/skills --skill grill-me --skill grilling -g',
        descTr: 'İşe başlamadan önce tasarım ağacındaki tüm belirsizlikleri soru-cevapla netleştirerek boşa kod/kota yakımını önler (mattpocock/skills).',
        descEn: 'Interviews you upfront to resolve every design decision before coding, preventing dead-end rework and quota waste (mattpocock/skills).',
      });
    }
    if (!hasCaveman) {
      recDefs.push({
        name: '/caveman',
        cmd: 'agy plugin install https://github.com/JuliusBrussee/caveman',
        descTr: 'Teknik içeriği koruyup gereksiz düzyazıyı keserek yanıt tokenlarını ve geçmiş şişmesini ~%65 azaltır (JuliusBrussee/caveman).',
        descEn: 'Strips prose fluff while keeping all technical substance, cutting reply tokens and history growth by ~65% (JuliusBrussee/caveman).',
      });
    }
    if (!hasHandoff) {
      recDefs.push({
        name: '/handoff',
        cmd: 'curl --create-dirs -fsSL https://raw.githubusercontent.com/blx10/agy-handoff/main/skills/handoff/SKILL.md -o ~/.gemini/config/skills/handoff/SKILL.md',
        descTr: '80K–120K faz sonlarında %70\'i beklemeden taze oturuma tek turda geçerek haftalık kotayı korur (blx10/agy-handoff · u/ChillHeadz).',
        descEn: 'Preserves weekly quota by resuming in a fresh session in 1 turn at 80K–120K phase boundaries (blx10/agy-handoff · u/ChillHeadz).',
      });
    }

    const recCardsHtml = recDefs
      .map(
        (rc) => `
        <div class="skill-rec-card">
          <div class="skill-rec-head">
            <span class="item-name mono">${esc(rc.name)}</span>
            <span class="badge rec">${isTrSkills ? 'önerilen' : 'recommended'}</span>
          </div>
          <div class="skill-rec-desc">${esc(isTrSkills ? rc.descTr : rc.descEn)}</div>
          <div class="skill-rec-actions">
            <button type="button" class="copy-cmd-btn mono" data-copy-cmd="${esc(rc.cmd)}" title="${esc(rc.cmd)}">${
              isTrSkills ? 'Kurulum komutunu kopyala' : 'Copy install command'
            }</button>
          </div>
        </div>
      `
      )
      .join('');

    const quotaSaverBadgeFor = (name) => {
      if (name === 'handoff') return isTrSkills ? 'kota koruyucu · devir' : 'quota-saver · handoff';
      if (name === 'caveman') return isTrSkills ? 'kota koruyucu · ~%65 çıktı' : 'quota-saver · ~65% output';
      if (name === 'grill-me' || name === 'grilling') return isTrSkills ? 'kota koruyucu · net plan' : 'quota-saver · plan clarity';
      return '';
    };

    $('sec-skills').classList.toggle('hidden', false);
    visibleSections++;
    $('count-skills').textContent = String(sortedSkills.length);
    $('body-skills').innerHTML =
      recCardsHtml +
      sortedSkills
        .map((sk) => {
          const canOpen = sk.path && allowed[sk.path];
          const qsTag = quotaSaverBadgeFor(sk.name);
          const tokLabel = sk.loaded
            ? `${fmtTok(sk.indexTokens)} idx · ${fmtTok(sk.bodyTokens)} read`
            : `${fmtTok(sk.indexTokens)} idx · ${fmtTok(sk.bodyTokens)} def`;
          return `
            <div class="item-row">
              <div class="item-main">
                <span class="item-name">${esc(sk.name)}</span>
                <span class="badge">${esc(sk.scope)}</span>
                ${qsTag ? `<span class="badge loaded">${esc(qsTag)}</span>` : ''}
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
    renderLiveQuota(snap);

    const usedTok = Number(snap.usedTokens) || 0;
    const usedPct = Number(snap.usedPercent) || 0;
    const ctxTone = (usedTok >= 200000 || usedPct >= 80)
      ? 'bad'
      : (usedTok >= 80000 || usedPct >= 60)
        ? 'warn'
        : '';
    const usedPctEl = $('used-pct');
    const usedTokEl = $('used-tok');
    usedPctEl.textContent = `${snap.usedPercent}%`;
    usedTokEl.textContent = fmtTok(snap.usedTokens);
    usedPctEl.classList.toggle('tone-warn', ctxTone === 'warn');
    usedPctEl.classList.toggle('tone-bad', ctxTone === 'bad');
    usedTokEl.classList.toggle('tone-warn', ctxTone === 'warn');
    usedTokEl.classList.toggle('tone-bad', ctxTone === 'bad');

    const cpCount = snap.compaction?.count || 0;
    const cpSaved = snap.compaction?.totalSavedTokens || 0;
    const cpPill = $('checkpoint-pill');
    const hasCp = cpCount > 0;
    if (cpPill) {
      if (hasCp) {
        cpPill.textContent = `${cpCount} ${cpCount === 1 ? 'compaction' : 'compactions'} · ${fmtTok(cpSaved)} saved`;
        cpPill.classList.remove('hidden');
      } else {
        cpPill.textContent = '';
        cpPill.classList.add('hidden');
      }
    }

    const metaStrip = $('meta-strip');
    if (metaStrip) {
      metaStrip.classList.toggle('hidden', !hasCp);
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

    setMainTab(state.mainTab);
    renderVisuals(snap);
    renderTopEfficiency(snap);
    renderCategoryRows(snap);
    renderToolsQuick(snap);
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
    if (state.accountFilter && state.accountFilter !== 'all') qs.set('account', state.accountFilter);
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
    const copyBtn = e.target.closest('[data-copy-cmd]');
    if (copyBtn) {
      e.stopPropagation();
      const text = copyBtn.dataset.copyCmd || '';
      if (!text) return;
      const doneMsg = state.lang === 'tr' ? '✔ Kopyalandı' : '✔ Copied';
      const orig = copyBtn.dataset.origLabel || copyBtn.textContent;
      copyBtn.dataset.origLabel = orig;
      const markCopied = () => {
        copyBtn.textContent = doneMsg;
        copyBtn.classList.add('copied');
        setTimeout(() => {
          copyBtn.textContent = orig;
          copyBtn.classList.remove('copied');
        }, 1600);
      };
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(markCopied).catch(() => {
          try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
            markCopied();
          } catch {}
        });
      } else {
        try {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
          markCopied();
        } catch {}
      }
      return;
    }
    const tabBtn = e.target.closest('[data-main-tab]');
    if (tabBtn) {
      setMainTab(tabBtn.dataset.mainTab);
      return;
    }
    const settingsToggle = e.target.closest('[data-toggle-settings]');
    if (settingsToggle) {
      e.stopPropagation();
      state.settingsOpen = !state.settingsOpen;
      if (state.settingsOpen) {
        state.accountPickerOpen = false;
        state.periodPickerOpen = false;
      }
      if (state.snap) renderLiveQuota(state.snap);
      return;
    }
    const acctToggle = e.target.closest('[data-toggle-account-picker]');
    if (acctToggle) {
      e.stopPropagation();
      state.accountPickerOpen = !state.accountPickerOpen;
      if (state.accountPickerOpen) {
        state.settingsOpen = false;
        state.periodPickerOpen = false;
      }
      if (state.snap) renderLiveQuota(state.snap);
      return;
    }
    const periodToggle = e.target.closest('[data-toggle-period-picker]');
    if (periodToggle) {
      e.stopPropagation();
      state.periodPickerOpen = !state.periodPickerOpen;
      if (state.periodPickerOpen) {
        state.settingsOpen = false;
        state.accountPickerOpen = false;
      }
      if (state.snap) renderTotalCost(state.snap);
      return;
    }
    const langBtn = e.target.closest('[data-set-lang]');
    if (langBtn) {
      e.stopPropagation();
      state.lang = langBtn.dataset.setLang === 'en' ? 'en' : 'tr';
      try {
        localStorage.setItem('context_panel_lang', state.lang);
      } catch {}
      applyStaticI18n();
      if (state.snap) render(state.snap);
      return;
    }
    const setAcctBtn = e.target.closest('[data-set-account]');
    if (setAcctBtn) {
      e.stopPropagation();
      state.accountFilter = setAcctBtn.dataset.setAccount || 'all';
      state.accountPickerOpen = false;
      state.etag = '';
      try {
        localStorage.setItem('context_panel_account_filter', state.accountFilter);
      } catch {}
      if (state.snap) renderLiveQuota(state.snap);
      poll(true);
      return;
    }
    const setPlanBtn = e.target.closest('[data-set-plan]');
    if (setPlanBtn) {
      e.stopPropagation();
      state.planMode = setPlanBtn.dataset.setPlan;
      state.planConfigured = true;
      try {
        localStorage.setItem('context_panel_plan_mode', state.planMode);
      } catch {}
      if (state.snap) {
        renderLiveQuota(state.snap);
        renderTopEfficiency(state.snap);
        renderTotalCost(state.snap);
      }
      return;
    }
    const applyCustomBtn = e.target.closest('[data-apply-custom-plan]');
    if (applyCustomBtn) {
      e.stopPropagation();
      const input = $('custom-weekly-input');
      const val = Math.max(5, Number(input?.value) || state.customWeeklyUsd);
      state.customWeeklyUsd = val;
      state.planMode = 'custom';
      state.planConfigured = true;
      try {
        localStorage.setItem('context_panel_plan_mode', 'custom');
        localStorage.setItem('context_panel_custom_weekly', String(val));
      } catch {}
      if (state.snap) {
        renderLiveQuota(state.snap);
        renderTopEfficiency(state.snap);
        renderTotalCost(state.snap);
      }
      return;
    }
    const fontUpBtn = e.target.closest('#font-scale-up-btn');
    if (fontUpBtn && !fontUpBtn.disabled) {
      e.stopPropagation();
      applyFontScale(state.fontScale * 1.25, true);
      return;
    }
    const fontDownBtn = e.target.closest('#font-scale-down-btn');
    if (fontDownBtn && !fontDownBtn.disabled) {
      e.stopPropagation();
      const next = state.fontScale / 1.25;
      applyFontScale(next < 1.05 ? 1 : next, true);
      return;
    }
    const fontResetBtn = e.target.closest('#font-scale-reset-btn');
    if (fontResetBtn && !fontResetBtn.disabled) {
      e.stopPropagation();
      applyFontScale(1, true);
      return;
    }
    const toggleAllAcc = e.target.closest('#toggle-all-acc');
    if (toggleAllAcc) {
      const expand = toggleAllAcc.getAttribute('aria-expanded') !== 'true';
      document.querySelectorAll('#accordions > details.acc:not(.hidden)').forEach((d) => {
        d.open = expand;
      });
      toggleAllAcc.setAttribute('aria-expanded', String(expand));
      toggleAllAcc.textContent = expand ? t('collapseAll') : t('expandAll');
      return;
    }
    const dismissUpd = e.target.closest('[data-dismiss-update]');
    if (dismissUpd) {
      e.stopPropagation();
      state.updateDismissed = true;
      renderUpdateBanner();
      return;
    }
    const applyUpd = e.target.closest('[data-apply-update]');
    if (applyUpd) {
      e.stopPropagation();
      applyPluginUpdate();
      return;
    }
    const restartUpd = e.target.closest('[data-restart-panel]');
    if (restartUpd) {
      e.stopPropagation();
      restartAfterUpdate();
      return;
    }
    const refreshLq = e.target.closest('[data-refresh-live-quota]');
    if (refreshLq) {
      e.stopPropagation();
      refreshLq.disabled = true;
      refreshLq.textContent = '…';
      (async () => {
        try {
          const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
          const acctQs = state.accountFilter && state.accountFilter !== 'all'
            ? `&account=${encodeURIComponent(state.accountFilter)}`
            : '';
          const res = await f(`/api/live-quota?refresh=1${acctQs}`);
          const payload = await res.json();
          if (state.snap) {
            state.snap = {
              ...state.snap,
              activeAccount: payload.activeAccount ?? state.snap.activeAccount,
              accounts: payload.accounts || state.snap.accounts,
              liveQuota: payload.liveQuota ?? state.snap.liveQuota,
              quotaCalibration: payload.quotaCalibration || state.snap.quotaCalibration,
              quotaHistory: payload.quotaHistory || state.snap.quotaHistory,
              efficiencyCompare: payload.efficiencyCompare || state.snap.efficiencyCompare,
            };
            renderLiveQuota(state.snap);
            renderTopEfficiency(state.snap);
            renderTotalCost(state.snap);
          }
        } catch {
          refreshLq.disabled = false;
          refreshLq.textContent = '↻';
        }
      })();
      return;
    }
    const histToggle = e.target.closest('[data-toggle-guidance-history]');
    if (histToggle) {
      e.stopPropagation();
      state.guidanceHistoryOpen = !state.guidanceHistoryOpen;
      if (state.snap) renderTopEfficiency(state.snap);
      return;
    }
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
    const billingBtn = e.target.closest('[data-cost-billing]');
    if (billingBtn) {
      const next = billingBtn.dataset.costBilling;
      state.costBilling = next === 'payg' ? 'payg' : 'quota';
      try {
        localStorage.setItem('context_panel_cost_billing', state.costBilling);
      } catch {}
      if (state.snap) renderTotalCost(state.snap);
      return;
    }
    const costBtn = e.target.closest('[data-cost-range]');
    if (costBtn && !costBtn.disabled) {
      e.stopPropagation();
      const next = costBtn.dataset.costRange;
      state.costRange = ['session', 'today', '7d', '30d', 'all'].includes(next) ? next : 'session';
      state.periodPickerOpen = false;
      try {
        localStorage.setItem('context_panel_cost_range', state.costRange);
      } catch {}
      if (state.snap) renderTotalCost(state.snap);
      return;
    }
    const unitBtn = e.target.closest('[data-cost-unit]');
    if (unitBtn) {
      e.stopPropagation();
      state.costUnit = unitBtn.dataset.costUnit === 'quota' ? 'quota' : 'usd';
      try {
        localStorage.setItem('context_panel_cost_unit', state.costUnit);
      } catch {}
      if (state.snap) {
        renderLiveQuota(state.snap);
        renderTopEfficiency(state.snap);
        renderTotalCost(state.snap);
      }
      return;
    }
    // Close open popovers when clicking outside them
    if (
      (state.settingsOpen && !e.target.closest('.settings-panel')) ||
      (state.accountPickerOpen && !e.target.closest('.acct-picker')) ||
      (state.periodPickerOpen && !e.target.closest('.period-dd-wrap'))
    ) {
      const hadTop = state.settingsOpen || state.accountPickerOpen;
      const hadPeriod = state.periodPickerOpen;
      state.settingsOpen = false;
      state.accountPickerOpen = false;
      state.periodPickerOpen = false;
      if (state.snap) {
        if (hadTop) renderLiveQuota(state.snap);
        if (hadPeriod) renderTotalCost(state.snap);
      }
    }
    const cmpViewBtn = e.target.closest('[data-cmp-view]');
    if (cmpViewBtn) {
      e.stopPropagation();
      state.cmpView = cmpViewBtn.dataset.cmpView === 'strategies' ? 'strategies' : 'models';
      try {
        localStorage.setItem('context_panel_cmp_view', state.cmpView);
      } catch {}
      if (state.snap) renderTotalCost(state.snap);
      return;
    }
    const cmpMetricBtn = e.target.closest('[data-cmp-metric]');
    if (cmpMetricBtn) {
      e.stopPropagation();
      state.cmpMetric = cmpMetricBtn.dataset.cmpMetric === 'billed' ? 'billed' : 'tok';
      try {
        localStorage.setItem('context_panel_cmp_metric', state.cmpMetric);
      } catch {}
      if (state.snap) renderTotalCost(state.snap);
      return;
    }
    const qhGroupBtn = e.target.closest('[data-qh-group]');
    if (qhGroupBtn) {
      state.quotaHistGroup = qhGroupBtn.dataset.qhGroup === '3p' ? '3p' : 'gemini';
      try {
        localStorage.setItem('context_panel_qh_group', state.quotaHistGroup);
      } catch {}
      if (state.snap) renderQuotaHistoryCard(state.snap);
      return;
    }
    const qhWinBtn = e.target.closest('[data-qh-window]');
    if (qhWinBtn) {
      state.quotaHistWindow = qhWinBtn.dataset.qhWindow === '5h' ? '5h' : 'weekly';
      try {
        localStorage.setItem('context_panel_qh_window', state.quotaHistWindow);
      } catch {}
      if (state.snap) renderQuotaHistoryCard(state.snap);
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

  // ---------- GitHub Auto-Update ----------
  function sidecarFetch(url) {
    const f = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
    return f(url);
  }

  function renderUpdateBanner() {
    const el = $('update-banner');
    if (!el) return;
    const u = state.updateState;
    if (!u || state.updateDismissed) {
      el.classList.add('hidden');
      return;
    }

    if (u.status === 'updating') {
      el.className = 'update-banner';
      el.innerHTML = `<span class="upd-msg">Updating plugin to <strong class="mono">v${esc(u.latestVersion || 'latest')}</strong>…</span>`;
      return;
    }

    if (u.status === 'updated' && u.restartRequired) {
      el.className = 'update-banner is-good';
      const label = state.updateRestarting
        ? `Updated to <strong class="mono">v${esc(u.currentVersion)}</strong> — reloading…`
        : `Updated to <strong class="mono">v${esc(u.currentVersion)}</strong>`;
      el.innerHTML = `
        <span class="upd-msg">${label}</span>
        <span class="upd-actions">
          <button type="button" class="upd-btn" data-restart-panel${state.updateRestarting ? ' disabled' : ''}>Reload</button>
          <button type="button" class="upd-dismiss" data-dismiss-update aria-label="Dismiss">&times;</button>
        </span>`;
      return;
    }

    if (u.status === 'available' && u.hasUpdate) {
      el.className = 'update-banner';
      const actionHtml = u.isGitWorkspace
        ? `<span class="mono" style="opacity:0.75">git pull</span>`
        : `<button type="button" class="upd-btn" data-apply-update>Update</button>`;
      el.innerHTML = `
        <span class="upd-msg">New version <strong class="mono">v${esc(u.latestVersion)}</strong> available <span class="mono" style="opacity:0.7">(v${esc(u.currentVersion)})</span></span>
        <span class="upd-actions">
          ${actionHtml}
          <button type="button" class="upd-dismiss" data-dismiss-update aria-label="Dismiss">&times;</button>
        </span>`;
      return;
    }

    if (u.status === 'error' && u.showError) {
      el.className = 'update-banner is-warn';
      el.innerHTML = `
        <span class="upd-msg">Update failed: ${esc(u.error || 'unknown error')}</span>
        <span class="upd-actions">
          <button type="button" class="upd-btn" data-apply-update>Retry</button>
          <button type="button" class="upd-dismiss" data-dismiss-update aria-label="Dismiss">&times;</button>
        </span>`;
      return;
    }

    el.classList.add('hidden');
  }

  async function restartAfterUpdate() {
    if (state.updateRestarting) return;
    state.updateRestarting = true;
    renderUpdateBanner();
    try {
      await sidecarFetch('/api/update/restart');
    } catch {}
    // Wait for Antigravity's restart_policy ("always") to bring the sidecar back
    const started = Date.now();
    const waitLoop = async () => {
      await new Promise((r) => setTimeout(r, 600));
      while (Date.now() - started < 15000) {
        try {
          const res = await sidecarFetch('/api/update/status');
          if (res.ok) {
            location.reload();
            return;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 500));
      }
      location.reload();
    };
    waitLoop();
  }

  async function applyPluginUpdate() {
    state.updateDismissed = false;
    state.updateState = { ...(state.updateState || {}), status: 'updating', showError: true };
    renderUpdateBanner();
    try {
      const res = await sidecarFetch('/api/update/apply');
      const data = await res.json();
      state.updateState = { ...data, showError: !data.ok };
      renderUpdateBanner();
      if (data?.status === 'updated' && data?.restartRequired) {
        restartAfterUpdate();
      }
    } catch (err) {
      state.updateState = {
        ...(state.updateState || {}),
        status: 'error',
        error: String(err?.message || 'Network error'),
        showError: true,
      };
      renderUpdateBanner();
    }
  }

  async function checkForPluginUpdate() {
    const autoPref = localStorage.getItem('context_panel_auto_update') !== '0';
    try {
      const res = await sidecarFetch(`/api/update/check?auto=${autoPref ? '1' : '0'}&force=1`);
      if (!res.ok) return;
      const data = await res.json();
      state.updateState = { ...data, showError: false };
      renderUpdateBanner();
      if (data?.status === 'updated' && data?.restartRequired) {
        restartAfterUpdate();
      }
    } catch {}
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
    checkForPluginUpdate();
  })();
})();
