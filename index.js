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
 *    environment exists, and `POST /gigaam-voice/setup` runs `setup.ps1` in a
 *    console window so the first-run download is visible rather than silent.
 */
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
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
  let watching;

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

  /** Wait for `setup.ps1` to produce an interpreter, then start the server. */
  const watchSetup = () => {
    if (watching) return;
    const deadline = Date.now() + 45 * 60 * 1000;
    watching = setInterval(() => {
      if (disposed || Date.now() > deadline) {
        clearInterval(watching);
        watching = undefined;
        return;
      }
      if (!ready(settings)) return;
      clearInterval(watching);
      watching = undefined;
      trace('setup finished, starting the server');
      void startServer();
    }, 5000);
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
    try {
      // Detached with its own console: a first run downloads ~500 MB and the
      // person needs to see that something is happening.
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-File', setupScript],
        { cwd: settings.serverDir, detached: true, stdio: 'ignore', windowsHide: false },
      );
      child.unref();
      trace(`setup spawned pid=${child.pid}`);
      watchSetup();
      sendJson(res, 202, { ok: true, started: true, serverDir: settings.serverDir });
    } catch (error) {
      trace(`setup spawn failed: ${error}`);
      sendJson(res, 500, { ok: false, reason: String(error) });
    }
  };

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
          sendJson(res, 200, {
            ready: ready(settings),
            serverDir: settings.serverDir,
            setupScript,
            port: settings.port,
            autostart: settings.autostart,
          });
        },
      }),
    );
    ctx.effect(() => webServer.register({ kind: 'exact', path: SETUP_PATH, handler: runSetup }));
  }

  ctx.effect(() => {
    if (settings.autostart) void startServer();
    return () => {
      disposed = true;
      if (watching) clearInterval(watching);
      watching = undefined;
      try {
        handle?.terminate();
      } catch {
        /* already gone */
      }
    };
  });
}
