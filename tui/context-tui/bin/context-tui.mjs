#!/usr/bin/env node
/**
 * AGY Context TUI — Native Terminal UI & CLI for Antigravity Context Inspection.
 *
 * Zero-dependency Node.js CLI providing full feature parity with the GUI
 * Context sidecar panel:
 * - Interactive live-updating dashboard (bar & 10x10 grid views, live quota,
 *   4 KPI cards, guidance + history, 12-category breakdown, all 10 drill-down
 *   sections, conversation switcher)
 * - Snapshot (`--once`, `--compact`, `--all`), `--json`, `--list`, and
 *   `agy` CLI `--statusline` modes
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openRightPane } from './engine/pane.mjs';
import { createUpdater, readLocalVersion } from './engine/updater.mjs';
import {
  closeCostStore,
  listConversationsFiltered,
  loadContextSnapshot,
  loadTuiSettings,
  refreshDiskCaches,
  saveTuiSettings,
} from './engine/metrics.mjs';
import {
  PLAN_PICKER_OPTIONS,
  createStyler,
  renderCompactLines,
  renderConversationPicker,
  renderFullLines,
  renderPlanPicker,
  renderStatusLine,
  truncateVisible,
} from './engine/render.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '..');
const VERSION = readLocalVersion(PLUGIN_ROOT);
const updater = createUpdater({
  pluginRoot: PLUGIN_ROOT,
  subpath: 'tui/context-tui',
});
const ALL_SECTION_KEYS = ['1', '2', '3', 'f', '4', '5', '6', '7', '8', '9', '0'];

function printHelp() {
  console.log(`AGY Context TUI (v${VERSION})

Usage:
  context-tui [options]

Modes:
  (default in TTY)    Launch interactive live-updating TUI dashboard
  --watch             Force interactive TUI mode
  --pane, --split     Open live TUI in a right-side pane/window (tmux/zellij/WezTerm/Kitty/iTerm2/Terminal.app)
  --once              Print snapshot once and exit (default when non-TTY)
  --compact           Print concise summary card (great for /context-tui in chat)
  --json              Output full structured JSON snapshot
  --statusline        Output 2-line live status bar for agy CLI settings.json statusLine
  --single-line       Compact 1-line output for --statusline
  --list              List recent Antigravity CLI & App conversations
  --check-update      Check GitHub for a newer version of Context TUI
  --update            Download and install the latest version from GitHub

Options:
  --conv <id>         Inspect a specific conversation UUID
  --source <src>      Filter source: all | cli | app (default: all)
  --account <id>      Filter account: all | <email> (default: all)
  --view <mode>       Initial visualization: bar | grid (default: bar)
  --period <p>        Cost period: session | today | 7d | 30d | all (default: session)
  --billing <mode>    Billing source: auto | quota | payg (default: auto)
  --unit <u>          Cost display unit: quota | usd (default: quota)
  --plan <p>          Quota plan: auto | free | pro | ultra | <weeklyUsd> (default: auto)
  --qh-group <g>      Quota efficiency group: gemini | 3p (default: gemini)
  --qh-window <w>     Quota efficiency window: weekly | 5h (default: weekly)
  --lang <l>          UI language: en | tr (default: en)
  --all               Expand all 11 drill-down sections in snapshot mode
  --expand            Expand inline sub-rows (agentResponses & toolCalls)
  --history           Show guidance history in snapshot mode
  --workspace <path>  Include workspace path for rules/skills discovery (repeatable)
  --no-quota          Skip live \`agy usage --json\` call (faster snapshot)
  --no-auto-update    Skip automatic GitHub version check/update on load
  --no-color          Disable ANSI colors
  -v, --version       Show version
  -h, --help          Show this help

Interactive Keys:
  v        Toggle Bar / 10x10 Grid view       p        Cycle period (Conv/Today/7d/30d/All)
  b        Toggle Quota / PAYG billing        $/m      Toggle USD ($) / Quota (%) unit
  P        Cycle plan (Auto/Free/Pro/Ultra)   A        Cycle account filter (All / accounts)
  t / w    Quota Eff group (Gem/3P) / (7d/5h) l        Toggle language (EN / TR)
  e        Expand/collapse sub-rows           h        Toggle Guidance History
  1-9,0,f  Toggle drill-down section          a        Expand/collapse all sections
  ↑/↓ j/k  Scroll up/down                     PgUp/Dn  Page scroll
  c        Switch conversation                r        Force refresh (+ live quota)
  u        Check & install GitHub update      q        Quit`);
}

function parseArgs(argv) {
  const saved = loadTuiSettings();
  const opts = {
    mode: '', // 'watch' | 'once' | 'compact' | 'json' | 'statusline' | 'list'
    conv: '',
    source: 'all',
    account: typeof saved.account === 'string' && saved.account ? saved.account : 'all',
    view: 'bar',
    period: 'session',
    billing: 'auto',
    unit: saved.costUnit === 'usd' ? 'usd' : 'quota',
    plan: ['auto', 'free', 'pro', 'ultra', 'custom'].includes(saved.planMode) ? saved.planMode : 'auto',
    planConfigured: Boolean(saved.planMode),
    customWeeklyUsd: Number(saved.customWeeklyUsd) || 100,
    qhGroup: 'gemini',
    qhWindow: 'weekly',
    lang: saved.lang === 'tr' ? 'tr' : 'en',
    allSections: false,
    expandInline: false,
    showHistory: false,
    workspaces: [],
    noQuota: false,
    noAutoUpdate: process.env.AGY_CONTEXT_NO_AUTO_UPDATE === '1',
    singleLine: false,
    color: !process.env.NO_COLOR && process.env.TERM !== 'dumb',
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '-v' || arg === '--version') opts.version = true;
    else if (arg === '--watch') opts.mode = 'watch';
    else if (arg === '--pane' || arg === '--split') opts.mode = 'pane';
    else if (arg === '--once') opts.mode = 'once';
    else if (arg === '--compact') opts.mode = 'compact';
    else if (arg === '--json') opts.mode = 'json';
    else if (arg === '--statusline') opts.mode = 'statusline';
    else if (arg === '--refresh-cache') opts.mode = 'refresh-cache';
    else if (arg === '--list') opts.mode = 'list';
    else if (arg === '--check-update') opts.mode = 'check-update';
    else if (arg === '--update') opts.mode = 'update';
    else if (arg === '--all') opts.allSections = true;
    else if (arg === '--expand') opts.expandInline = true;
    else if (arg === '--history') opts.showHistory = true;
    else if (arg === '--no-quota') opts.noQuota = true;
    else if (arg === '--no-auto-update') opts.noAutoUpdate = true;
    else if (arg === '--single-line') opts.singleLine = true;
    else if (arg === '--no-color') opts.color = false;
    else if (arg === '--conv' && argv[i + 1]) opts.conv = argv[++i];
    else if (arg === '--source' && argv[i + 1]) opts.source = argv[++i].toLowerCase();
    else if (arg === '--account' && argv[i + 1]) opts.account = argv[++i].toLowerCase();
    else if (arg === '--view' && argv[i + 1]) opts.view = argv[++i].toLowerCase();
    else if (arg === '--period' && argv[i + 1]) opts.period = argv[++i].toLowerCase();
    else if (arg === '--billing' && argv[i + 1]) opts.billing = argv[++i].toLowerCase();
    else if (arg === '--unit' && argv[i + 1]) opts.unit = argv[++i].toLowerCase();
    else if (arg === '--plan' && argv[i + 1]) {
      const pVal = argv[++i].toLowerCase();
      const num = Number(pVal);
      if (Number.isFinite(num) && num >= 5) {
        opts.plan = 'custom';
        opts.customWeeklyUsd = num;
      } else {
        opts.plan = pVal;
      }
      opts.planConfigured = true;
    }
    else if (arg === '--qh-group' && argv[i + 1]) opts.qhGroup = argv[++i].toLowerCase();
    else if (arg === '--qh-window' && argv[i + 1]) opts.qhWindow = argv[++i].toLowerCase();
    else if (arg === '--lang' && argv[i + 1]) opts.lang = argv[++i].toLowerCase();
    else if (arg === '--workspace' && argv[i + 1]) opts.workspaces.push(argv[++i]);
  }

  if (!opts.mode) {
    opts.mode = process.stdout.isTTY && process.stdin.isTTY ? 'watch' : 'once';
  }
  return opts;
}

function toWorkspaceUris(paths) {
  const out = [];
  const raw = paths.length > 0 ? paths : [process.cwd()];
  for (const p of raw) {
    if (!p) continue;
    if (p.startsWith('file://')) out.push(p);
    else {
      try {
        out.push(pathToFileURL(p).href);
      } catch {}
    }
  }
  return out;
}

async function readStdinJsonQuick(timeoutMs = 80) {
  if (process.stdin.isTTY) return null;
  return new Promise((resolve) => {
    let buf = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      process.stdin.pause();
      try {
        resolve(buf.trim() ? JSON.parse(buf.trim()) : null);
      } catch {
        resolve(null);
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => {
      buf += chunk;
    });
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
    process.stdin.resume();
  });
}

async function runList(opts) {
  const S = createStyler(opts.color);
  const convs = listConversationsFiltered({ source: opts.source, limit: 25 });
  if (convs.length === 0) {
    console.log('No Antigravity conversations found.');
    return;
  }
  console.log(S.bold(`Recent conversations (${convs.length}):`));
  for (const c of convs) {
    const badge = c.source === 'cli' ? S.cyan('[CLI]') : S.magenta('[APP]');
    const time = new Date(c.mtime).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    console.log(`  ${badge} ${c.id}  ${S.gray(`${(c.size / 1024).toFixed(1)} KB · ${time}`)}`);
  }
}

async function runStatusLine(opts) {
  const stdinData = await readStdinJsonQuick(80);
  const convId =
    opts.conv ||
    stdinData?.conversation_id ||
    stdinData?.conversationId ||
    stdinData?.session_id ||
    '';
  const workspaces = stdinData?.cwd ? [stdinData.cwd] : opts.workspaces;
  const snap = await loadContextSnapshot({
    conversationId: convId,
    source: opts.source === 'all' ? 'cli' : opts.source,
    workspaceUris: toWorkspaceUris(workspaces),
    includeLiveQuota: !opts.noQuota,
    syncHistory: false,
    staleWhileRevalidate: true,
    refreshScriptPath: fileURLToPath(import.meta.url),
  });
  process.stdout.write(
    `${renderStatusLine(snap, { color: opts.color, singleLine: opts.singleLine })}\n`
  );
}

async function runUpdateCommand(opts, apply) {
  const S = createStyler(opts.color);
  const check = await updater.checkForUpdate({ force: true });
  if (check.status === 'error') {
    console.error(S.red(`Update check failed: ${check.error}`));
    process.exitCode = 1;
    return;
  }
  if (!check.hasUpdate) {
    console.log(S.green(`AGY Context TUI is up to date (v${check.currentVersion}).`));
    return;
  }
  if (!apply) {
    const hint = check.isGitWorkspace ? 'run `git pull`' : 'run with `--update`';
    console.log(
      S.yellow(`Update available: v${check.currentVersion} → v${check.latestVersion} (${hint})`)
    );
    return;
  }
  if (check.isGitWorkspace) {
    console.log(
      S.yellow(
        `Update available: v${check.currentVersion} → v${check.latestVersion}. Running inside a git workspace — run \`git pull\` to update.`
      )
    );
    return;
  }
  console.log(S.cyan(`Updating AGY Context TUI v${check.currentVersion} → v${check.latestVersion}…`));
  const res = await updater.applyUpdate();
  if (res.ok && res.updated) {
    console.log(S.green(`Updated AGY Context TUI to v${res.newVersion}.`));
  } else {
    console.error(S.red(`Update failed: ${res.error || 'unknown error'}`));
    process.exitCode = 1;
  }
}

async function runSnapshot(opts) {
  const updatePromise =
    opts.mode !== 'json' && !opts.noAutoUpdate
      ? updater.checkAndAutoUpdate({ autoUpdate: true }).catch(() => null)
      : Promise.resolve(null);

  const [snap, upd] = await Promise.all([
    loadContextSnapshot({
      conversationId: opts.conv,
      source: opts.source,
      account: opts.account,
      workspaceUris: toWorkspaceUris(opts.workspaces),
      includeLiveQuota: !opts.noQuota,
      syncHistory: true,
    }),
    updatePromise,
  ]);

  if (opts.mode === 'json') {
    console.log(JSON.stringify(snap, null, 2));
    return;
  }

  const S = createStyler(opts.color);
  const cols = process.stdout.columns || 84;
  if (opts.mode === 'compact') {
    const lines = renderCompactLines(snap, { width: cols, color: opts.color, lang: opts.lang });
    console.log(lines.join('\n'));
  } else {
    const openSections = opts.allSections ? new Set(ALL_SECTION_KEYS) : new Set(['1', '2']);
    const lines = renderFullLines(snap, {
      width: cols,
      color: opts.color,
      viewMode: opts.view,
      costRange: opts.period,
      costBilling: opts.billing,
      costUnit: opts.unit,
      planMode: opts.plan,
      customWeeklyUsd: opts.customWeeklyUsd,
      qhGroup: opts.qhGroup,
      qhWindow: opts.qhWindow,
      lang: opts.lang,
      expandInline: opts.expandInline,
      showHistory: opts.showHistory,
      openSections,
    });
    console.log(lines.join('\n'));
  }

  if (upd?.status === 'updated') {
    console.log(S.green(`\n✓ Auto-updated Context TUI to v${upd.currentVersion} (active on next run).`));
  } else if (upd?.hasUpdate) {
    const hint = upd.isGitWorkspace ? 'git pull' : '--update';
    console.log(
      S.yellow(`\n↑ Update available: v${upd.currentVersion} → v${upd.latestVersion} (${hint})`)
    );
  }
}

async function runInteractive(opts) {
  const S = createStyler(opts.color);
  const state = {
    conv: opts.conv,
    source: opts.source,
    account: opts.account || 'all',
    viewMode: opts.view === 'grid' ? 'grid' : 'bar',
    costRange: ['session', 'today', '7d', '30d', 'all'].includes(opts.period) ? opts.period : 'session',
    costBilling: ['auto', 'quota', 'payg'].includes(opts.billing) ? opts.billing : 'auto',
    costUnit: opts.unit === 'usd' ? 'usd' : 'quota',
    planMode: ['auto', 'free', 'pro', 'ultra', 'custom'].includes(opts.plan) ? opts.plan : 'auto',
    planConfigured: Boolean(opts.planConfigured),
    customWeeklyUsd: Number(opts.customWeeklyUsd) || 100,
    qhGroup: opts.qhGroup === '3p' ? '3p' : 'gemini',
    qhWindow: opts.qhWindow === '5h' ? '5h' : 'weekly',
    cmpView: 'models',
    cmpMetric: 'tok',
    lang: opts.lang === 'tr' ? 'tr' : 'en',
    expandInline: opts.expandInline,
    showHistory: opts.showHistory,
    openSections: opts.allSections ? new Set(ALL_SECTION_KEYS) : new Set(['1', '2']),
    scrollOffset: 0,
    pickerOpen: false,
    pickerList: [],
    pickerIdx: 0,
    planPickerOpen: false,
    planPickerIdx: 1,
    snap: null,
    statusMsg: '',
    updateNotice: '',
    refreshing: false,
  };

  let pollTimer = null;
  let cleanedUp = false;

  const enterAltScreen = () => {
    process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[2J\x1b[H');
  };

  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    clearInterval(pollTimer);
    try {
      if (process.stdin.isTTY) process.stdin.setRawMode(false);
    } catch {}
    process.stdin.pause();
    process.stdout.write('\x1b[?25h\x1b[?1049l');
    closeCostStore();
  };

  const draw = () => {
    const cols = Math.max(52, process.stdout.columns || 84);
    const rows = Math.max(16, process.stdout.rows || 30);
    const bodyHeight = Math.max(4, rows - 2);

    let contentLines;
    if (state.planPickerOpen) {
      contentLines = renderPlanPicker(state.planPickerIdx, cols, S, state.lang);
    } else if (state.pickerOpen) {
      contentLines = renderConversationPicker(
        state.pickerList,
        state.pickerIdx,
        state.snap?.conversationId || state.conv,
        cols,
        S
      );
    } else {
      contentLines = renderFullLines(state.snap, {
        width: cols,
        color: opts.color,
        viewMode: state.viewMode,
        costRange: state.costRange,
        costBilling: state.costBilling,
        costUnit: state.costUnit,
        planMode: state.planMode,
        customWeeklyUsd: state.customWeeklyUsd,
        qhGroup: state.qhGroup,
        qhWindow: state.qhWindow,
        cmpView: state.cmpView,
        cmpMetric: state.cmpMetric,
        lang: state.lang,
        expandInline: state.expandInline,
        showHistory: state.showHistory,
        openSections: state.openSections,
      });
    }

    const maxScroll = Math.max(0, contentLines.length - bodyHeight);
    if (state.scrollOffset > maxScroll) state.scrollOffset = maxScroll;
    if (state.scrollOffset < 0) state.scrollOffset = 0;

    const visible = contentLines.slice(state.scrollOffset, state.scrollOffset + bodyHeight);
    while (visible.length < bodyHeight) visible.push('');

    const scrollInfo =
      maxScroll > 0
        ? ` ${state.scrollOffset + 1}-${Math.min(contentLines.length, state.scrollOffset + bodyHeight)}/${contentLines.length}`
        : '';
    const notice = state.statusMsg || state.updateNotice;
    const footerHelp = state.planPickerOpen
      ? ' ↑/↓ Select · 1-4 Quick pick · Enter Confirm · Esc Auto '
      : state.pickerOpen
        ? ' ↑/↓ Select · Enter Open · Esc Cancel '
        : ` [v]View [p]Per [b]Bill [$]Unit [P]Plan [A]Acct [t/w]QH [l]Lang [e]Exp [h]Hist [1-9,0/a]Sec [c]Conv [r]Ref [u]Upd [q]Quit${scrollInfo}${notice ? ` · ${notice}` : ''} `;
    const footer = S.inverse(truncateVisible(footerHelp.padEnd(cols, ' '), cols));

    const frame = `\x1b[H${visible.map((l) => `${l}\x1b[K`).join('\n')}\n\x1b[K\n${footer}\x1b[K`;
    process.stdout.write(frame);
  };

  const refresh = async (forceQuota = false) => {
    if (state.refreshing) return;
    state.refreshing = true;
    try {
      state.snap = await loadContextSnapshot({
        conversationId: state.conv,
        source: state.source,
        account: state.account,
        workspaceUris: toWorkspaceUris(opts.workspaces),
        includeLiveQuota: !opts.noQuota,
        forceLiveQuota: forceQuota,
        syncHistory: true,
      });
      state.statusMsg = '';
    } catch (err) {
      state.statusMsg = `err: ${err?.message || 'load failed'}`;
    } finally {
      state.refreshing = false;
      draw();
    }
  };

  enterAltScreen();
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
  }
  process.stdin.setEncoding('utf-8');
  process.stdin.resume();

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });
  process.stdout.on('resize', draw);

  process.stdin.on('data', async (key) => {
    // Ctrl+C
    if (key === '\x03') {
      cleanup();
      process.exit(0);
    }

    if (state.planPickerOpen) {
      const applyPlanChoice = (planId) => {
        state.planMode = planId || 'auto';
        state.planConfigured = true;
        state.planPickerOpen = false;
        saveTuiSettings({ planMode: state.planMode, costUnit: state.costUnit });
        draw();
      };
      if (key === '\x1b' || key === 'q') {
        applyPlanChoice('auto');
      } else if (key === '\x1b[A' || key === 'k') {
        state.planPickerIdx = Math.max(0, state.planPickerIdx - 1);
        draw();
      } else if (key === '\x1b[B' || key === 'j') {
        state.planPickerIdx = Math.min(PLAN_PICKER_OPTIONS.length - 1, state.planPickerIdx + 1);
        draw();
      } else if (key === '1' || key === '2' || key === '3' || key === '4') {
        const opt = PLAN_PICKER_OPTIONS[Number(key) - 1];
        if (opt) applyPlanChoice(opt.id);
      } else if (key === '\r' || key === '\n') {
        const opt = PLAN_PICKER_OPTIONS[state.planPickerIdx];
        applyPlanChoice(opt?.id || 'auto');
      }
      return;
    }

    if (state.pickerOpen) {
      if (key === '\x1b' || key === 'q') {
        state.pickerOpen = false;
        draw();
      } else if (key === '\x1b[A' || key === 'k') {
        state.pickerIdx = Math.max(0, state.pickerIdx - 1);
        draw();
      } else if (key === '\x1b[B' || key === 'j') {
        state.pickerIdx = Math.min(Math.max(0, state.pickerList.length - 1), state.pickerIdx + 1);
        draw();
      } else if (key === '\r' || key === '\n') {
        const chosen = state.pickerList[state.pickerIdx];
        state.pickerOpen = false;
        if (chosen) {
          state.conv = chosen.id;
          state.scrollOffset = 0;
          state.statusMsg = 'loading…';
          draw();
          await refresh(false);
        } else {
          draw();
        }
      }
      return;
    }

    if (key === 'q') {
      cleanup();
      process.exit(0);
    } else if (key === 'v') {
      state.viewMode = state.viewMode === 'bar' ? 'grid' : 'bar';
      draw();
    } else if (key === 'p') {
      const order = ['session', 'today', '7d', '30d', 'all'];
      state.costRange = order[(order.indexOf(state.costRange) + 1) % order.length];
      state.openSections.add('2');
      draw();
    } else if (key === 'b') {
      const cur = state.costBilling === 'quota' || state.costBilling === 'payg'
        ? state.costBilling
        : (state.snap?.billing?.latestMode === 'payg' ? 'payg' : 'quota');
      state.costBilling = cur === 'payg' ? 'quota' : 'payg';
      state.openSections.add('2');
      draw();
    } else if (key === '$' || key === 'm') {
      state.costUnit = state.costUnit === 'quota' ? 'usd' : 'quota';
      saveTuiSettings({ costUnit: state.costUnit });
      state.openSections.add('2');
      draw();
    } else if (key === 'P') {
      const order = ['auto', 'free', 'pro', 'ultra'];
      const idx = order.indexOf(state.planMode);
      state.planMode = order[(idx + 1) % order.length];
      state.planConfigured = true;
      saveTuiSettings({ planMode: state.planMode });
      state.openSections.add('2');
      draw();
    } else if (key === 't') {
      state.qhGroup = state.qhGroup === '3p' ? 'gemini' : '3p';
      state.openSections.add('2');
      draw();
    } else if (key === 'w') {
      state.qhWindow = state.qhWindow === '5h' ? 'weekly' : '5h';
      state.openSections.add('2');
      draw();
    } else if (key === 'x') {
      state.cmpView = state.cmpView === 'strategies' ? 'models' : 'strategies';
      state.openSections.add('2');
      draw();
    } else if (key === 'z') {
      state.cmpMetric = state.cmpMetric === 'billed' ? 'tok' : 'billed';
      state.openSections.add('2');
      draw();
    } else if (key === 'A') {
      const accts = ['all', ...(state.snap?.accounts || []).map((a) => a.id).filter(Boolean)];
      const curIdx = accts.indexOf(state.account);
      state.account = accts[(curIdx + 1) % accts.length] || 'all';
      saveTuiSettings({ account: state.account });
      state.statusMsg = `account: ${state.account}`;
      draw();
      await refresh(false);
    } else if (key === 'l') {
      state.lang = state.lang === 'tr' ? 'en' : 'tr';
      saveTuiSettings({ lang: state.lang });
      draw();
    } else if (key === 'e') {
      state.expandInline = !state.expandInline;
      draw();
    } else if (key === 'h') {
      state.showHistory = !state.showHistory;
      draw();
    } else if (key === 'a') {
      if (state.openSections.size >= ALL_SECTION_KEYS.length) {
        state.openSections.clear();
      } else {
        for (const k of ALL_SECTION_KEYS) state.openSections.add(k);
      }
      draw();
    } else if (ALL_SECTION_KEYS.includes(key)) {
      if (state.openSections.has(key)) state.openSections.delete(key);
      else state.openSections.add(key);
      draw();
    } else if (key === '\x1b[A' || key === 'k') {
      state.scrollOffset = Math.max(0, state.scrollOffset - 1);
      draw();
    } else if (key === '\x1b[B' || key === 'j') {
      state.scrollOffset += 1;
      draw();
    } else if (key === '\x1b[5~') {
      // PgUp
      state.scrollOffset = Math.max(0, state.scrollOffset - 10);
      draw();
    } else if (key === '\x1b[6~') {
      // PgDn
      state.scrollOffset += 10;
      draw();
    } else if (key === 'g') {
      state.scrollOffset = 0;
      draw();
    } else if (key === 'G') {
      state.scrollOffset = 9999;
      draw();
    } else if (key === 'c') {
      state.pickerList = listConversationsFiltered({ source: state.source, limit: 20 });
      const activeIdx = state.pickerList.findIndex((c) => c.id === state.snap?.conversationId);
      state.pickerIdx = activeIdx >= 0 ? activeIdx : 0;
      state.pickerOpen = true;
      draw();
    } else if (key === 'r') {
      state.statusMsg = 'refreshing…';
      draw();
      await refresh(true);
    } else if (key === 'u') {
      state.statusMsg = 'checking GitHub…';
      draw();
      const res = await updater.checkAndAutoUpdate({ autoUpdate: true, force: true }).catch((e) => ({
        status: 'error',
        error: e?.message || 'failed',
      }));
      state.statusMsg = '';
      if (res?.status === 'updated') {
        state.updateNotice = `updated to v${res.currentVersion} (restart to apply)`;
      } else if (res?.hasUpdate && res?.isGitWorkspace) {
        state.updateNotice = `v${res.latestVersion} available (git pull)`;
      } else if (res?.status === 'up-to-date') {
        state.updateNotice = `up to date (v${res.currentVersion})`;
      } else if (res?.status === 'error') {
        state.updateNotice = `update err: ${res.error}`;
      }
      draw();
    }
  });

  await refresh(false);
  if (!state.planConfigured && state.snap?.quotaCalibration?.confidence !== 'calibrated') {
    state.planPickerOpen = true;
    draw();
  }
  if (!opts.noAutoUpdate) {
    updater
      .checkAndAutoUpdate({ autoUpdate: true })
      .then((res) => {
        if (cleanedUp) return;
        if (res?.status === 'updated') {
          state.updateNotice = `auto-updated to v${res.currentVersion} (restart to apply)`;
          draw();
        } else if (res?.hasUpdate) {
          state.updateNotice = res.isGitWorkspace
            ? `v${res.latestVersion} available (git pull)`
            : `v${res.latestVersion} available ([u] update)`;
          draw();
        }
      })
      .catch(() => {});
  }
  pollTimer = setInterval(() => {
    if (!state.pickerOpen && !state.planPickerOpen) refresh(false);
  }, 1500);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.version) {
    console.log(VERSION);
    return;
  }

  try {
    if (opts.mode === 'pane') {
      const scriptPath = fileURLToPath(import.meta.url);
      const res = openRightPane(scriptPath, opts);
      if (res.ok) {
        console.log(`Context TUI opened on the right (${res.backend}).`);
      } else {
        console.error(`Could not open right pane: ${res.reason}`);
        process.exitCode = 1;
      }
      return;
    } else if (opts.mode === 'check-update') {
      await runUpdateCommand(opts, false);
    } else if (opts.mode === 'update') {
      await runUpdateCommand(opts, true);
    } else if (opts.mode === 'list') {
      await runList(opts);
    } else if (opts.mode === 'refresh-cache') {
      await refreshDiskCaches({ includeQuota: !opts.noQuota });
    } else if (opts.mode === 'statusline') {
      await runStatusLine(opts);
    } else if (opts.mode === 'watch') {
      await runInteractive(opts);
      return; // interactive loop owns lifecycle
    } else {
      await runSnapshot(opts);
    }
  } finally {
    if (opts.mode !== 'watch') closeCostStore();
  }
}

main().catch((err) => {
  console.error(`context-tui error: ${err?.message || err}`);
  closeCostStore();
  process.exit(1);
});
