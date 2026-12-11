/**
 * Right-side pane / split-window launcher for AGY Context TUI.
 *
 * Detects an in-window split-capable terminal multiplexer or emulator and opens
 * `context-tui --watch` on the right side without opening a separate OS window:
 *   1. tmux        (`TMUX`)            -> right vertical split pane
 *   2. zellij      (`ZELLIJ`)          -> right pane
 *   3. WezTerm     (`WEZTERM_PANE`)    -> right split pane
 *   4. Kitty       (`KITTY_WINDOW_ID`) -> right vsplit
 *   5. Windows Terminal (`WT_SESSION`) -> right vertical split pane
 *   6. iTerm2      (macOS AppleScript) -> vertical split on current session
 */

import { execFileSync } from 'node:child_process';

const PANE_TITLE = 'AGY Context TUI';

function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

function appleScriptString(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildWatchArgs(scriptPath, opts) {
  const args = [process.execPath, scriptPath, '--watch'];
  if (opts.conv) args.push('--conv', opts.conv);
  if (opts.source && opts.source !== 'all') args.push('--source', opts.source);
  if (opts.view && opts.view !== 'bar') args.push('--view', opts.view);
  if (opts.period && opts.period !== 'session') args.push('--period', opts.period);
  if (opts.noQuota) args.push('--no-quota');
  if (Array.isArray(opts.workspaces)) {
    for (const ws of opts.workspaces) {
      if (ws) args.push('--workspace', ws);
    }
  }
  return args;
}

function runExec(bin, args, timeout = 6000) {
  return execFileSync(bin, args, {
    encoding: 'utf8',
    timeout,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function openInTmux(cmdStr) {
  runExec('tmux', ['split-window', '-h', '-p', '38', '-d', cmdStr]);
  return { ok: true, backend: 'tmux' };
}

function openInZellij(cmdArgs) {
  runExec('zellij', ['run', '-d', 'right', '--name', PANE_TITLE, '--', ...cmdArgs]);
  return { ok: true, backend: 'zellij' };
}

function openInWezterm(cmdArgs) {
  runExec('wezterm', ['cli', 'split-pane', '--right', '--percent', '38', '--', ...cmdArgs]);
  return { ok: true, backend: 'wezterm' };
}

function openInKitty(cmdArgs) {
  runExec('kitten', ['@', 'launch', '--location=vsplit', '--keep-focus', '--title', PANE_TITLE, ...cmdArgs]);
  return { ok: true, backend: 'kitty' };
}

function openInWindowsTerminal(cmdArgs) {
  runExec('wt.exe', [
    '-w', '0',
    'split-pane', '-V',
    '-s', '0.38',
    '--title', PANE_TITLE,
    '--', ...cmdArgs,
  ]);
  return { ok: true, backend: 'Windows Terminal' };
}

function openInITerm2(cmdStr) {
  const escaped = appleScriptString(`${cmdStr}; exit`);
  const script = `
tell application "iTerm2"
  tell current session of current tab of current window
    set origSession to it
    set newSession to (split vertically with default profile)
    tell newSession
      set name to "${PANE_TITLE}"
      write text "${escaped}"
    end tell
    select origSession
  end tell
end tell
`;
  runExec('osascript', ['-e', script]);
  return { ok: true, backend: 'iTerm2' };
}

export function openRightPane(scriptPath, opts) {
  const cmdArgs = buildWatchArgs(scriptPath, opts);
  const cmdStr = cmdArgs.map(shellQuote).join(' ');
  const env = process.env;
  const termProgram = env.TERM_PROGRAM || '';

  try {
    if (env.TMUX) return openInTmux(cmdStr);
    if (env.ZELLIJ) return openInZellij(cmdArgs);
    if (env.WEZTERM_PANE) return openInWezterm(cmdArgs);
    if (env.KITTY_WINDOW_ID) return openInKitty(cmdArgs);
    if (process.platform === 'win32' && env.WT_SESSION) return openInWindowsTerminal(cmdArgs);

    if (process.platform === 'darwin' && termProgram === 'iTerm.app') {
      return openInITerm2(cmdStr);
    }

    return {
      ok: false,
      reason: `No in-window split pane support for ${termProgram || 'this terminal'} (supported: tmux, zellij, WezTerm, Kitty, Windows Terminal, iTerm2).`,
      cmdStr,
    };
  } catch (err) {
    return {
      ok: false,
      reason: err?.stderr?.toString()?.trim() || err?.message || String(err),
      cmdStr,
    };
  }
}
