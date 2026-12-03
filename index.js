/**
 * Host half of the GigaAM voice-input bundle.
 *
 * Responsibilities, in the order they matter:
 *
 * 1. Put the Python recognition server somewhere writable and stable. The
 *    package ships `asr-server/` next to this file, but a package directory is
 *    the wrong place for a 500 MB virtual environment: pnpm hard-links it from
 *    a content-addressable store and replaces it on the next install. So a
 *    checkout in development uses the server in place, while an installed
 *    bundle copies the scripts once to `%LOCALAPPDATA%\gigaam-voice\asr-server`
 *    and creates the environment there.
 *
 * 2. Start that server with the Harness and stop it on exit.
 *
 * 3. Answer the browser half: `GET /gigaam-voice/status` says whether the
 *    environment exists and what the preparation is doing, and
 *    `POST /gigaam-voice/setup` runs `setup.ps1` in the background, appending
 *    its output to a log the status route reports back.
 */
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGED_SERVER_DIR = path.join(HERE, 'asr-server');
/** Layout before 1.2: the bundle lived in `gigaam-voice/` next to `asr-server/`. */
const LEGACY_SERVER_DIR = path.resolve(HERE, '..', 'asr-server');
const SERVER_EXTENSIONS = ['.py', '.ps1', '.txt', '.md'];
const STATUS_PATH = '/gigaam-voice/status';
const SETUP_PATH = '/gigaam-voice/setup';
const SETUP_LOG = path.join(os.tmpdir(), 'gigaam-voice-setup.log');

const DEFAULTS = {
  port: 8765,
  threads: 8,
  contextMs: 320,
  serverDir: '',
  pythonPath: '',
  autostart: true,
};

function settingsFile() {
  return path.join(os.homedir(), '.dsh', 'gigaam-voice.json');
}

function trace(message) {
  try {
    appendFileSync(
      path.join(os.tmpdir(), 'gigaam-voice-apply.log'),
      `${new Date().toISOString()} ${message}\n`,
    );
  } catch {
    /* tracing must never break the plugin */
  }
}

/** Where an installed bundle keeps the server it copied out of the package. */
function userServerDir() {
  const base =
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'gigaam-voice', 'asr-server');
}

/** A checkout keeps its `.venv` where the sources are; an install cannot. */
function isCheckout() {
  return (
    existsSync(path.join(HERE, '.git')) ||
    existsSync(path.join(HERE, '..', '.git'))
  );
}

function hasServer(dir) {
  return existsSync(path.join(dir, 'server.py'));
}

/** Copy the server sources, skipping the environment and bytecode caches. */
function copyServer(from, to) {
  mkdirSync(to, { recursive: true });
  let copied = 0;
  for (const name of readdirSync(from)) {
    if (!SERVER_EXTENSIONS.includes(path.extname(name))) continue;
    const source = path.join(from, name);
    const target = path.join(to, name);
    if (!existsSync(target)) {
      copyFileSync(source, target);
      copied += 1;
    }
  }
  return copied;
}

/**
 * Resolve the directory holding `server.py`, copying the packaged sources into
 * user data the first time an installed bundle needs them.
 */
function provisionServerDir() {
  if (hasServer(PACKAGED_SERVER_DIR)) {
    if (isCheckout()) return PACKAGED_SERVER_DIR;
    const home = userServerDir();
    if (!hasServer(home)) {
      try {
        const copied = copyServer(PACKAGED_SERVER_DIR, home);
        trace(`provisioned ${copied} file(s) into ${home}`);
      } catch (error) {
        trace(`provisioning failed: ${error}`);
        return PACKAGED_SERVER_DIR;
      }
    }
    return home;
  }
  if (hasServer(LEGACY_SERVER_DIR)) return LEGACY_SERVER_DIR;
  return userServerDir();
}

function loadSettings() {
  const file = settingsFile();
  let saved = {};
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    saved = {};
  }
  const settings = { ...DEFAULTS, ...saved };
  // Only an explicit `serverDir` in the file overrides the computed one: the
  // computed path differs between a checkout and an install, and baking it into
  // the file would freeze one of them.
  if (!saved.serverDir) settings.serverDir = provisionServerDir();
  if (!existsSync(file)) {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify({ ...DEFAULTS }, null, 2)}\n`, 'utf8');
    } catch (error) {
      console.warn('[gigaam-voice] could not write the settings file', error);
    }
  }
  return settings;
}

function isListening(port, host, timeout = 600) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const settle = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeout);
    socket.once('connect', () => settle(true));
    socket.once('timeout', () => settle(false));
    socket.once('error', () => settle(false));
  });
}

function pythonFor(settings) {
  if (settings.pythonPath) return settings.pythonPath;
  return path.join(settings.serverDir, '.venv', 'Scripts', 'python.exe');
}

function ready(settings) {
  return (
    existsSync(pythonFor(settings)) &&
    existsSync(path.join(settings.serverDir, 'server.py'))
  );
}

/** The last few lines `setup.ps1` printed, for the button's hint. */
function setupTail() {
  try {
    const lines = readFileSync(SETUP_LOG, 'utf8')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('---'));
    return lines.slice(-2).join(' · ').slice(0, 300);
  } catch {
    return '';
  }
}

function injectConfig(html, settings) {
  const payload = JSON.stringify({
    url: `ws://127.0.0.1:${settings.port}/asr`,
    contextMs: settings.contextMs,
    status: `http://127.0.0.1:${settings.port}${STATUS_PATH}`,
    setup: `http://127.0.0.1:${settings.port}${SETUP_PATH}`,
  });
  const script = `<script>window.__GIGAAM_VOICE__=${payload};</script>`;
  if (html.includes('</head>')) return html.replace('</head>', `${script}</head>`);
  return `${script}${html}`;
}

function sendJson(res, code, body) {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

export const inject = ['subprocess'];

export function apply(ctx) {
  const settings = loadSettings();
  const python = pythonFor(settings);
  const script = path.join(settings.serverDir, 'server.py');
  const setupScript = path.join(settings.serverDir, 'setup.ps1');
  trace(
    `apply: python=${python} script=${script} port=${settings.port} autostart=${settings.autostart}`,
  );

  let handle;
  let disposed = false;
  let setupChild;
  const setupState = { running: false, startedAt: 0, exitCode: null };

  const startServer = async () => {
    if (!ready(settings)) {
      trace('server files missing, not starting');
      console.warn(
        `[gigaam-voice] recognition server not prepared: ${script}. ` +
          `Click the microphone and choose "prepare", or run ${setupScript} ` +
          'and set serverDir in ~/.dsh/gigaam-voice.json',
      );
      return;
    }
    if (disposed) return;
    if (await isListening(settings.port, '127.0.0.1')) {
      trace('port already busy, not starting');
      return;
    }
    if (disposed) return;
    try {
      trace('spawning');
      handle = ctx.subprocess.spawn({
        argv: [python, script],
        cwd: settings.serverDir,
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: 1 << 20 },
          stderr: { maxBytes: 1 << 20 },
        },
        graceMs: 5000,
        env: {
          ...process.env,
          PYTHONIOENCODING: 'utf-8',
          ASR_THREADS: String(settings.threads),
          ASR_PORT: String(settings.port),
          ASR_CONTEXT_MS: String(settings.contextMs),
        },
      });
      trace('spawned');
      handle.done.then(
        (outcome) => trace(`exited ${JSON.stringify(outcome)}`),
        (error) => trace(`failed ${error}`),
      );
    } catch (error) {
      trace(`spawn error ${error}`);
      console.warn('[gigaam-voice] could not start the recognition server', error);
    }
  };

  const runSetup = (req, res) => {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, reason: 'POST only' });
      return;
    }
    if (ready(settings)) {
      sendJson(res, 200, { ok: true, already: true });
      return;
    }
    if (!existsSync(setupScript)) {
      sendJson(res, 409, {
        ok: false,
        reason: 'setup.ps1 not found',
        serverDir: settings.serverDir,
      });
      return;
    }
    if (setupState.running) {
      sendJson(res, 200, { ok: true, running: true, log: setupTail() });
      return;
    }
    try {
      // A managed child rather than a detached one: the console a detached
      // process would own is not something the page can show, and the status
      // route reports the log tail instead. The trade-off is that closing the
      // Harness mid-download ends it; the download is resumable from pip's cache.
      writeFileSync(SETUP_LOG, `--- ${new Date().toISOString()} setup start ---\n`);
      const fd = openSync(SETUP_LOG, 'a');
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', setupScript],
        { cwd: settings.serverDir, stdio: ['ignore', fd, fd], windowsHide: true },
      );
      closeSync(fd);
      setupChild = child;
      setupState.running = true;
      setupState.startedAt = Date.now();
      setupState.exitCode = null;
      trace(`setup spawned pid=${child.pid}`);
      child.on('error', (error) => {
        setupState.running = false;
        trace(`setup error ${error}`);
      });
      child.on('exit', (code) => {
        setupState.running = false;
        setupState.exitCode = code;
        setupChild = undefined;
        trace(`setup exited ${code}`);
        if (ready(settings)) void startServer();
      });
      sendJson(res, 202, { ok: true, started: true, serverDir: settings.serverDir });
    } catch (error) {
      trace(`setup spawn failed: ${error}`);
      sendJson(res, 500, { ok: false, reason: String(error) });
    }
  };

  const status = () => ({
    ready: ready(settings),
    serverDir: settings.serverDir,
    setupScript,
    port: settings.port,
    autostart: settings.autostart,
    setup: {
      running: setupState.running,
      exitCode: setupState.exitCode,
      log: setupTail(),
    },
  });

  const webServer = ctx.get('webServer');
  trace(`webServer=${webServer ? 'present' : 'missing'}`);
  if (webServer) {
    ctx.effect(() => webServer.tapIndex((html) => injectConfig(html, settings)));
    ctx.effect(() =>
      webServer.register({
        kind: 'exact',
        path: STATUS_PATH,
        handler: (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendJson(res, 405, { ok: false, reason: 'GET only' });
            return;
          }
          sendJson(res, 200, status());
        },
      }),
    );
    ctx.effect(() => webServer.register({ kind: 'exact', path: SETUP_PATH, handler: runSetup }));
  }

  ctx.effect(() => {
    if (settings.autostart) void startServer();
    return () => {
      disposed = true;
      try {
        setupChild?.kill();
      } catch {
        /* already gone */
      }
      try {
        handle?.terminate();
      } catch {
        /* already gone */
      }
    };
  });
}
