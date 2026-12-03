/**
 * Host half of the GigaAM voice-input bundle.
 *
 * Two jobs:
 *  - start the local recognition server together with the Harness and stop it
 *    on dispose, so the microphone button always has something to talk to;
 *  - tell the browser half where that server is, by injecting the effective
 *    settings into the page index.
 *
 * Settings live in `~/.dsh/gigaam-voice.json`; the file is written with the
 * defaults on first start and can be edited while the Harness is running (a
 * restart applies the change).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FALLBACK_SERVER_DIR =
  'C:\\Users\\vizer0n\\Documents\\deepseek-harness\\default-workspace\\asr-server';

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

/** Diagnostic trail for the host half: the Harness console is not always at hand. */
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

function defaultServerDir() {
  const beside = path.resolve(HERE, '..', 'asr-server');
  if (existsSync(path.join(beside, 'server.py'))) return beside;
  return FALLBACK_SERVER_DIR;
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
  if (!settings.serverDir) settings.serverDir = defaultServerDir();
  if (!existsSync(file)) {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, 'utf8');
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

function injectConfig(html, settings) {
  const payload = JSON.stringify({
    url: `ws://127.0.0.1:${settings.port}/asr`,
    contextMs: settings.contextMs,
  });
  const script = `<script>window.__GIGAAM_VOICE__=${payload};</script>`;
  if (html.includes('</head>')) return html.replace('</head>', `${script}</head>`);
  return `${script}${html}`;
}

export const inject = ['subprocess'];

export function apply(ctx) {
  const settings = loadSettings();
  const python = pythonFor(settings);
  const script = path.join(settings.serverDir, 'server.py');
  trace(`apply: python=${python} script=${script} port=${settings.port} autostart=${settings.autostart}`);

  const webServer = ctx.get('webServer');
  trace(`webServer=${webServer ? 'present' : 'missing'}`);
  if (webServer) {
    ctx.effect(() => webServer.tapIndex((html) => injectConfig(html, settings)));
  }

  if (!settings.autostart) return;

  if (!existsSync(python) || !existsSync(script)) {
    trace('server files missing, giving up');
    console.warn(
      `[gigaam-voice] recognition server not found: ${script}. ` +
        'Run asr-server/setup.ps1 or point serverDir at it in ~/.dsh/gigaam-voice.json',
    );
    return;
  }

  let handle;
  let disposed = false;

  ctx.effect(() => {
    (async () => {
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
          (outcome) => {
            trace(`exited ${JSON.stringify(outcome)}`);
            console.warn('[gigaam-voice] recognition server exited', outcome);
          },
          (error) => {
            trace(`failed ${error}`);
            console.warn('[gigaam-voice] recognition server failed', error);
          },
        );
      } catch (error) {
        trace(`spawn error ${error}`);
        console.warn('[gigaam-voice] could not start the recognition server', error);
      }
    })();
    return () => {
      disposed = true;
      try {
        handle?.terminate();
      } catch {
        /* already gone */
      }
    };
  });
}
