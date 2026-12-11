/**
 * Zero-dependency GitHub version checker & auto-updater for AGY Context Plugin.
 *
 * Checks `raw.githubusercontent.com` for the latest `plugin.json` version on
 * every load, and when a newer version is available, downloads the repository
 * tarball from `codeload.github.com`, extracts the plugin subpath in pure
 * Node.js (`node:zlib` + POSIX tar parser), and updates the installed plugin
 * files in place.
 *
 * Never overwrites a local `.git` development workspace unless forced.
 */

import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import tls from 'node:tls';
import { gunzipSync } from 'node:zlib';

const DEFAULT_REPO = process.env.AGY_CONTEXT_UPDATE_REPO || 'blx10/AGY-Context-Plugin';
const DEFAULT_BRANCH = process.env.AGY_CONTEXT_UPDATE_BRANCH || 'main';
const CHECK_TIMEOUT_MS = 8_000;
const DOWNLOAD_TIMEOUT_MS = 30_000;

function isNoProxyHost(hostname) {
  const raw = process.env.NO_PROXY || process.env.no_proxy || '';
  if (!raw) return false;
  const host = hostname.toLowerCase();
  for (const part of raw.split(',')) {
    const rule = part.trim().toLowerCase();
    if (!rule) continue;
    if (rule === '*') return true;
    const clean = rule.replace(/^\./, '');
    if (host === clean || host.endsWith(`.${clean}`)) return true;
  }
  return false;
}

function getProxyUrl(targetUrl) {
  if (isNoProxyHost(targetUrl.hostname)) return null;
  const raw =
    targetUrl.protocol === 'https:'
      ? process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
      : process.env.HTTP_PROXY || process.env.http_proxy;
  if (!raw) return null;
  try {
    return new URL(raw.includes('://') ? raw : `http://${raw}`);
  } catch {
    return null;
  }
}

function requestViaProxy(targetUrl, proxyUrl, headers, timeoutMs) {
  return new Promise((resolveReq, rejectReq) => {
    const port = Number(targetUrl.port) || (targetUrl.protocol === 'https:' ? 443 : 80);
    const proxyPort = Number(proxyUrl.port) || (proxyUrl.protocol === 'https:' ? 443 : 80);
    const connectHeaders = { Host: `${targetUrl.hostname}:${port}` };
    if (proxyUrl.username || proxyUrl.password) {
      const creds = Buffer.from(
        `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
      ).toString('base64');
      connectHeaders['Proxy-Authorization'] = `Basic ${creds}`;
    }

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectReq(err);
    };
    const timer = setTimeout(() => fail(new Error('Request timed out')), timeoutMs);

    const connectReq = http.request({
      host: proxyUrl.hostname,
      port: proxyPort,
      method: 'CONNECT',
      path: `${targetUrl.hostname}:${port}`,
      headers: connectHeaders,
    });

    connectReq.on('connect', (connectRes, socket) => {
      if (connectRes.statusCode !== 200) {
        socket.destroy();
        fail(new Error(`Proxy CONNECT HTTP ${connectRes.statusCode}`));
        return;
      }

      const tlsSocket = tls.connect({
        socket,
        servername: targetUrl.hostname,
      });

      const req = https.request(
        {
          host: targetUrl.hostname,
          port,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method: 'GET',
          headers: { Host: targetUrl.hostname, ...headers },
          createConnection: () => tlsSocket,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolveReq({
              status: res.statusCode || 0,
              headers: res.headers,
              buffer: Buffer.concat(chunks),
            });
          });
          res.on('error', fail);
        }
      );
      req.on('error', fail);
      req.end();
    });

    connectReq.on('error', fail);
    connectReq.end();
  });
}

async function fetchBuffer(urlStr, { headers = {}, timeoutMs = CHECK_TIMEOUT_MS, redirects = 5 } = {}) {
  const targetUrl = new URL(urlStr);
  const proxyUrl = getProxyUrl(targetUrl);

  if (!proxyUrl) {
    const res = await fetch(urlStr, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, ok: res.ok, buffer: buf };
  }

  const res = await requestViaProxy(targetUrl, proxyUrl, headers, timeoutMs);
  if (
    redirects > 0 &&
    [301, 302, 303, 307, 308].includes(res.status) &&
    res.headers?.location
  ) {
    const nextUrl = new URL(res.headers.location, targetUrl).href;
    return fetchBuffer(nextUrl, { headers, timeoutMs, redirects: redirects - 1 });
  }
  return { status: res.status, ok: res.status >= 200 && res.status < 300, buffer: res.buffer };
}

export function compareSemver(a, b) {
  const parse = (v) =>
    String(v || '0.0.0')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => {
        const num = parseInt(n, 10);
        return Number.isFinite(num) ? num : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function readLocalVersion(pluginRoot) {
  try {
    const raw = readFileSync(join(pluginRoot, 'plugin.json'), 'utf-8');
    const parsed = JSON.parse(raw);
    return String(parsed?.version || '0.0.0').trim();
  } catch {
    return '0.0.0';
  }
}

export function isGitWorkspace(pluginRoot) {
  let cur = resolve(pluginRoot);
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(cur, '.git'))) return true;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

function readTarString(buf, offset, length) {
  let end = offset;
  const max = offset + length;
  while (end < max && buf[end] !== 0) end++;
  return buf.subarray(offset, end).toString('utf-8');
}

function parseTarOctal(buf, offset, length) {
  const str = readTarString(buf, offset, length).trim();
  if (!str) return 0;
  const val = parseInt(str, 8);
  return Number.isFinite(val) ? val : 0;
}

function parsePaxHeaders(buf) {
  const out = {};
  const text = buf.toString('utf-8');
  let idx = 0;
  while (idx < text.length) {
    const sp = text.indexOf(' ', idx);
    if (sp < 0) break;
    const len = parseInt(text.slice(idx, sp), 10);
    if (!Number.isFinite(len) || len <= 0) break;
    const record = text.slice(sp + 1, idx + len).replace(/\n$/, '');
    const eq = record.indexOf('=');
    if (eq > 0) {
      out[record.slice(0, eq)] = record.slice(eq + 1);
    }
    idx += len;
  }
  return out;
}

/**
 * Extract only entries under `<topLevelDir>/<subpath>/` from a `.tar.gz` buffer
 * into `destDir`, with strict path-traversal protection.
 */
export function extractTarGzSubpath(gzBuffer, subpath, destDir) {
  const tarBuf = gunzipSync(gzBuffer);
  const cleanSubpath = String(subpath || '').replace(/^\/+|\/+$/g, '');
  const prefixNeeded = cleanSubpath ? `${cleanSubpath}/` : '';
  const resolvedDest = resolve(destDir);

  let offset = 0;
  let paxPath = null;
  let gnuLongName = null;
  let extractedFiles = 0;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;

    // Two consecutive zero blocks mark end of archive
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const typeflag = String.fromCharCode(header[156]);
    const size = parseTarOctal(header, 124, 12);
    const mode = parseTarOctal(header, 100, 8);
    const dataEnd = offset + size;
    const nextOffset = offset + Math.ceil(size / 512) * 512;
    if (dataEnd > tarBuf.length) break;

    if (typeflag === 'x' || typeflag === 'g') {
      const pax = parsePaxHeaders(tarBuf.subarray(offset, dataEnd));
      if (typeflag === 'x' && pax.path) paxPath = pax.path;
      offset = nextOffset;
      continue;
    }
    if (typeflag === 'L') {
      gnuLongName = tarBuf.subarray(offset, dataEnd).toString('utf-8').replace(/\0+$/, '');
      offset = nextOffset;
      continue;
    }

    const rawName = readTarString(header, 0, 100);
    const ustarPrefix = readTarString(header, 345, 155);
    const fullName = paxPath || gnuLongName || (ustarPrefix ? `${ustarPrefix}/${rawName}` : rawName);
    paxPath = null;
    gnuLongName = null;

    // Strip GitHub's top-level directory (e.g. "AGY-Context-Plugin-main/")
    const normalized = fullName.replace(/\\/g, '/').replace(/^\/+/, '');
    const slashIdx = normalized.indexOf('/');
    const insideRepo = slashIdx >= 0 ? normalized.slice(slashIdx + 1) : '';

    if (insideRepo && (!prefixNeeded || insideRepo.startsWith(prefixNeeded))) {
      const rel = prefixNeeded ? insideRepo.slice(prefixNeeded.length) : insideRepo;
      const safeRel = normalize(rel).replace(/^[/\\]+/, '');
      if (safeRel && !safeRel.startsWith('..') && !safeRel.includes(`..${sep}`)) {
        const target = resolve(resolvedDest, safeRel);
        if (target.startsWith(resolvedDest + sep) || target === resolvedDest) {
          if (typeflag === '5') {
            mkdirSync(target, { recursive: true });
          } else if (typeflag === '0' || typeflag === '\0' || typeflag === '') {
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, tarBuf.subarray(offset, dataEnd));
            if (process.platform !== 'win32' && (mode & 0o111)) {
              try {
                chmodSync(target, mode & 0o777);
              } catch {}
            }
            extractedFiles++;
          }
        }
      }
    }

    offset = nextOffset;
  }

  return extractedFiles;
}

function copyTree(srcDir, dstDir) {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    const src = join(srcDir, entry);
    const dst = join(dstDir, entry);
    const st = statSync(src);
    if (st.isDirectory()) {
      copyTree(src, dst);
    } else if (st.isFile()) {
      copyFileSync(src, dst);
    }
  }
}

export function createUpdater({
  pluginRoot,
  subpath,
  repo = DEFAULT_REPO,
  branch = DEFAULT_BRANCH,
}) {
  const root = resolve(pluginRoot);
  let state = {
    status: 'idle', // 'idle' | 'checking' | 'up-to-date' | 'available' | 'updating' | 'updated' | 'error'
    currentVersion: readLocalVersion(root),
    latestVersion: null,
    hasUpdate: false,
    isGitWorkspace: isGitWorkspace(root),
    repo,
    branch,
    releaseUrl: `https://github.com/${repo}`,
    checkedAt: null,
    updatedAt: null,
    restartRequired: false,
    error: null,
  };
  let checkInFlight = null;
  let updateInFlight = null;

  function getState() {
    return { ...state };
  }

  async function checkForUpdate({ force = false } = {}) {
    if (checkInFlight) return checkInFlight;
    if (!force && state.status === 'updated') return getState();

    checkInFlight = (async () => {
      const currentVersion = readLocalVersion(root);
      const gitWs = isGitWorkspace(root);
      state = {
        ...state,
        status: state.status === 'updated' ? 'updated' : 'checking',
        currentVersion,
        isGitWorkspace: gitWs,
        error: null,
      };

      const url = `https://raw.githubusercontent.com/${repo}/${branch}/${subpath}/plugin.json?t=${Date.now()}`;
      try {
        const res = await fetchBuffer(url, {
          headers: {
            'Cache-Control': 'no-cache',
            'User-Agent': `agy-context-plugin/${currentVersion}`,
          },
          timeoutMs: CHECK_TIMEOUT_MS,
        });
        if (!res.ok) {
          throw new Error(`GitHub HTTP ${res.status}`);
        }
        const remote = JSON.parse(res.buffer.toString('utf-8'));
        const latestVersion = String(remote?.version || '').trim();
        if (!latestVersion) {
          throw new Error('Remote plugin.json missing version');
        }
        const hasUpdate = compareSemver(latestVersion, currentVersion) > 0;
        state = {
          ...state,
          status: hasUpdate ? 'available' : 'up-to-date',
          currentVersion,
          latestVersion,
          hasUpdate,
          isGitWorkspace: gitWs,
          checkedAt: new Date().toISOString(),
          error: null,
        };
      } catch (err) {
        state = {
          ...state,
          status: 'error',
          currentVersion,
          isGitWorkspace: gitWs,
          checkedAt: new Date().toISOString(),
          error: String(err?.message || 'Update check failed'),
        };
      } finally {
        checkInFlight = null;
      }
      return getState();
    })();

    return checkInFlight;
  }

  async function applyUpdate({ force = false } = {}) {
    if (updateInFlight) return updateInFlight;

    updateInFlight = (async () => {
      const previousVersion = readLocalVersion(root);
      const gitWs = isGitWorkspace(root);
      if (gitWs && !force) {
        state = {
          ...state,
          isGitWorkspace: true,
          error: 'Running inside a git workspace — run `git pull` to update.',
        };
        return { ok: false, skipped: true, reason: 'git_workspace', ...getState() };
      }

      state = {
        ...state,
        status: 'updating',
        currentVersion: previousVersion,
        isGitWorkspace: gitWs,
        error: null,
      };

      let stagingDir = null;
      try {
        const tarUrl = `https://codeload.github.com/${repo}/tar.gz/refs/heads/${branch}`;
        const res = await fetchBuffer(tarUrl, {
          headers: { 'User-Agent': `agy-context-plugin/${previousVersion}` },
          timeoutMs: DOWNLOAD_TIMEOUT_MS,
        });
        if (!res.ok) {
          throw new Error(`Download failed (HTTP ${res.status})`);
        }
        const gzBuf = res.buffer;

        stagingDir = mkdtempSync(join(tmpdir(), 'agy-ctx-upd-'));
        const count = extractTarGzSubpath(gzBuf, subpath, stagingDir);
        if (count === 0 || !existsSync(join(stagingDir, 'plugin.json'))) {
          throw new Error(`Extracted archive missing ${subpath}/plugin.json`);
        }

        const stagedVersion = readLocalVersion(stagingDir);
        copyTree(stagingDir, root);

        const newVersion = readLocalVersion(root) || stagedVersion;
        state = {
          ...state,
          status: 'updated',
          currentVersion: newVersion,
          latestVersion: newVersion,
          hasUpdate: false,
          updatedAt: new Date().toISOString(),
          restartRequired: true,
          error: null,
        };
        return { ok: true, updated: true, previousVersion, newVersion, ...getState() };
      } catch (err) {
        state = {
          ...state,
          status: 'error',
          error: String(err?.message || 'Auto-update failed'),
        };
        return { ok: false, updated: false, previousVersion, ...getState() };
      } finally {
        if (stagingDir) {
          try {
            rmSync(stagingDir, { recursive: true, force: true });
          } catch {}
        }
        updateInFlight = null;
      }
    })();

    return updateInFlight;
  }

  async function checkAndAutoUpdate({ autoUpdate = true, force = false } = {}) {
    const check = await checkForUpdate({ force });
    if (check.hasUpdate && autoUpdate && !check.isGitWorkspace) {
      return applyUpdate({ force: false });
    }
    return check;
  }

  return {
    getState,
    checkForUpdate,
    applyUpdate,
    checkAndAutoUpdate,
  };
}
