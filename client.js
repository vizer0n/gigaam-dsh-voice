/**
 * Client half of the GigaAM voice-input bundle.
 *
 * Adds a microphone button to `conversation.input.right` (the compact controls
 * row, right before Send). Click starts capture: the microphone stream is
 * resampled to 16 kHz by the AudioContext itself, packed into 320 ms PCM16
 * frames by an AudioWorklet and streamed to the local recognition server.
 *
 * Every `partial` the server returns is an append-only delta, so it is inserted
 * straight into the composer. The insertion point is a cursor this plugin keeps
 * itself: the editor's own selection does not advance while the composer is
 * unfocused, and trusting it made a second recording land in front of the
 * first one. On stop the server re-decodes the whole utterance in one
 * full-context pass and that text replaces exactly the region this plugin typed.
 *
 * Keys while a recording is open: Space pauses/resumes, Enter stops, Escape
 * discards.
 */
window.__ModuleLoader__.load({
  id: 'dsh-gigaam-voice',
  factory(require) {
    const React = require('react');

    const PAGE_CONFIG = (typeof window !== 'undefined' && window.__GIGAAM_VOICE__) || {};
    const SERVER_URL = PAGE_CONFIG.url || 'ws://127.0.0.1:8765/asr';
    const STATUS_URL = PAGE_CONFIG.status || 'http://127.0.0.1:8765/gigaam-voice/status';
    const SETUP_URL = PAGE_CONFIG.setup || 'http://127.0.0.1:8765/gigaam-voice/setup';
    const PACKET_SAMPLES = 5120; // 320 ms at 16 kHz

    const STRINGS = {
      ru: {
        record: 'Записать голосовое (GigaAM-v4, локально)',
        pause: 'Пауза (Пробел)',
        resume: 'Продолжить (Пробел)',
        stop: 'Остановить и распознать (Enter)',
        stopPaused: 'Распознать записанное (Enter)',
        pauseAria: 'Поставить запись на паузу',
        resumeAria: 'Продолжить запись',
        connecting: 'Подключаюсь к серверу распознавания…',
        finishing: 'Распознаю…',
        paused: 'пауза',
        errServer: 'Сервер распознавания не подготовлен — нажмите кнопку, чтобы установить его',
        errDenied: 'Браузер запретил доступ к микрофону',
        errMissing: 'Микрофон не найден',
        errBusy: 'Микрофон занят другим приложением',
        errWorklet: 'Браузер не поддерживает AudioWorklet',
        errLost: 'Соединение с сервером распознавания потеряно',
        errTimeout: 'Сервер не вернул результат',
        setup: 'Подготовить сервер распознавания (≈500 МБ, один раз)',
        setupRunning: 'Готовлю сервер: прогресс виден в открывшемся окне терминала',
        setupDone: 'Сервер распознавания готов',
        setupFail: 'Не удалось запустить подготовку — выполните setup.ps1 из папки сервера вручную',
      },
      en: {
        record: 'Dictate with GigaAM-v4 (local)',
        pause: 'Pause (Space)',
        resume: 'Resume (Space)',
        stop: 'Stop and transcribe (Enter)',
        stopPaused: 'Transcribe what was recorded (Enter)',
        pauseAria: 'Pause the recording',
        resumeAria: 'Resume the recording',
        connecting: 'Connecting to the recognition server…',
        finishing: 'Transcribing…',
        paused: 'paused',
        errServer: 'The recognition server is not prepared — click the button to install it',
        errDenied: 'The browser blocked microphone access',
        errMissing: 'No microphone found',
        errBusy: 'The microphone is busy in another application',
        errWorklet: 'This browser has no AudioWorklet support',
        errLost: 'Lost the connection to the recognition server',
        errTimeout: 'The server returned no result',
        setup: 'Prepare the recognition server (≈500 MB, one time)',
        setupRunning: 'Preparing the server: progress is in the console window that just opened',
        setupDone: 'The recognition server is ready',
        setupFail: 'Could not start the preparation — run setup.ps1 from the server directory',
      },
    };

    function detectLocale() {
      const declared = (document.documentElement.getAttribute('lang') || '').toLowerCase();
      // The page often declares plain `en`; the system language is a better
      // guess there, while an explicit non-English page language wins.
      const tag = (
        declared && declared !== 'en' ? declared : navigator.language || declared || 'en'
      ).toLowerCase();
      return tag.startsWith('ru') ? 'ru' : 'en';
    }

    const L = STRINGS[detectLocale()];

    const WORKLET_SOURCE = `
class GigaamPcmCollector extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.frame = opts.frame || 5120;
    this.buf = new Float32Array(this.frame);
    this.fill = 0;
  }
  process(inputs) {
    const input = inputs[0];
    const channel = input && input[0];
    if (!channel) return true;
    let i = 0;
    while (i < channel.length) {
      const take = Math.min(this.frame - this.fill, channel.length - i);
      this.buf.set(channel.subarray(i, i + take), this.fill);
      this.fill += take;
      i += take;
      if (this.fill === this.frame) {
        const pcm = new Int16Array(this.frame);
        for (let k = 0; k < this.frame; k += 1) {
          const s = this.buf[k] < -1 ? -1 : this.buf[k] > 1 ? 1 : this.buf[k];
          pcm[k] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        this.port.postMessage(pcm.buffer, [pcm.buffer]);
        this.fill = 0;
      }
    }
    return true;
  }
}
registerProcessor('gigaam-pcm-collector', GigaamPcmCollector);
`;

    const STYLES = `
.gv-wrap { display: inline-flex; align-items: center; gap: 4px; }
.gv-btn {
  display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; padding: 0; border: none; border-radius: 999px;
  background: transparent; color: var(--dsw-alias-label-secondary);
  cursor: pointer; transition: background .15s ease, color .15s ease;
}
.gv-btn:hover { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.gv-btn:disabled { opacity: .4; cursor: default; }
.gv-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.gv-btn[data-state="recording"] { color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-bg-layer-2); }
.gv-btn[data-state="recording"] .gv-pulse { animation: gv-pulse 1.4s ease-out infinite; }
.gv-btn[data-state="paused"] { color: var(--dsw-alias-state-warn-primary); }
.gv-btn[data-state="error"] { color: var(--dsw-alias-state-warn-primary); }
.gv-time {
  font-size: 11px; line-height: 1; font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-secondary);
}
.gv-time[data-paused="true"] { color: var(--dsw-alias-state-warn-primary); }
.gv-level { display: inline-flex; align-items: flex-end; gap: 2px; height: 14px; }
.gv-level i {
  display: block; width: 3px; min-height: 2px; border-radius: 1px;
  background: var(--dsw-alias-state-error-primary); opacity: .75;
  transition: height .1s linear;
}
.gv-level[data-paused="true"] i { background: var(--dsw-alias-state-warn-primary); }
.gv-hint {
  font-size: 11px; line-height: 1.2; color: var(--dsw-alias-state-warn-primary);
  max-width: 190px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
@keyframes gv-pulse { 0% { opacity: .35; } 50% { opacity: 1; } 100% { opacity: .35; } }
`;

    const svg = (children, extra) =>
      React.createElement(
        'svg',
        Object.assign(
          { viewBox: '0 0 24 24', width: 18, height: 18, fill: 'none', 'aria-hidden': true },
          extra || {},
        ),
        children,
      );

    function MicIcon() {
      return svg([
        React.createElement('path', {
          key: 'cap',
          d: 'M12 3.5a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0v-5a3 3 0 0 1 3-3Z',
          stroke: 'currentColor',
          strokeWidth: 1.7,
        }),
        React.createElement('path', {
          key: 'arc',
          d: 'M6.5 11.2a5.5 5.5 0 0 0 11 0M12 16.8V20M9 20h6',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
        }),
      ]);
    }

    function StopIcon() {
      return svg([
        React.createElement('rect', {
          key: 'sq',
          className: 'gv-pulse',
          x: 7,
          y: 7,
          width: 10,
          height: 10,
          rx: 2.5,
          fill: 'currentColor',
        }),
      ]);
    }

    function PauseIcon() {
      return svg([
        React.createElement('rect', {
          key: 'l',
          x: 8,
          y: 7,
          width: 3,
          height: 10,
          rx: 1.2,
          fill: 'currentColor',
        }),
        React.createElement('rect', {
          key: 'r',
          x: 13,
          y: 7,
          width: 3,
          height: 10,
          rx: 1.2,
          fill: 'currentColor',
        }),
      ]);
    }

    function PlayIcon() {
      return svg([
        React.createElement('path', {
          key: 'tri',
          d: 'M9 6.8v10.4c0 .5.55.8.97.55l8.1-5.2a.65.65 0 0 0 0-1.1l-8.1-5.2A.65.65 0 0 0 9 6.8Z',
          fill: 'currentColor',
        }),
      ]);
    }

    function clock(total) {
      const minutes = Math.floor(total / 60);
      const seconds = total % 60;
      return `${minutes}:${String(seconds).padStart(2, '0')}`;
    }

    function connect(url) {
      return new Promise((resolve, reject) => {
        let socket;
        try {
          socket = new WebSocket(url);
        } catch (error) {
          reject(error);
          return;
        }
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try {
            socket.close();
          } catch {
            /* ignore */
          }
          reject(new Error('timeout'));
        }, 8000);
        const detach = () => {
          clearTimeout(timer);
          socket.onmessage = null;
          socket.onerror = null;
          socket.onclose = null;
        };
        socket.onmessage = (event) => {
          let message;
          try {
            message = JSON.parse(event.data);
          } catch {
            return;
          }
          if (message.type !== 'ready' || settled) return;
          settled = true;
          detach();
          resolve(socket);
        };
        socket.onerror = () => {
          if (settled) return;
          settled = true;
          detach();
          reject(new Error('unreachable'));
        };
        socket.onclose = () => {
          if (settled) return;
          settled = true;
          detach();
          reject(new Error('unreachable'));
        };
      });
    }

    function VoiceButton(props) {
      const inputActions = props.inputActions;
      const useInput = props.useInput;
      const draft = useInput((state) => state.draft);
      const submitPhase = useInput((state) => state.phase);

      const [status, setStatus] = React.useState('idle');
      const [seconds, setSeconds] = React.useState(0);
      const [level, setLevel] = React.useState(0);
      const [error, setError] = React.useState(null);
      const session = React.useRef(null);
      const statusRef = React.useRef('idle');
      const draftRef = React.useRef(draft);
      // Where the last transcript ended: lets the next recording continue there
      // even when the editor's own selection did not follow our insertions.
      const anchorRef = React.useRef(null);
      // null until the host answers: whether the Python environment exists.
      const [ready, setReady] = React.useState(null);
      const [prep, setPrep] = React.useState('idle');

      statusRef.current = status;
      draftRef.current = draft;

      const currentDraft = () => draftRef.current || '';

      const anchorValid = (anchor, text) => {
        if (!anchor || anchor.cursor > text.length) return false;
        if (anchor.text === '') return true;
        return text.slice(anchor.cursor - anchor.text.length, anchor.cursor) === anchor.text;
      };

      const seedCursor = () => {
        const text = currentDraft();
        const span = inputActions.captureInsertion();
        let seed = typeof span.end === 'number' ? span.end : text.length;
        const anchor = anchorRef.current;
        if (anchorValid(anchor, text) && anchor.cursor > seed) seed = anchor.cursor;
        return seed;
      };

      /** null when the host has no status endpoint (an older build). */
      const probeServer = async () => {
        try {
          const response = await fetch(STATUS_URL, { cache: 'no-store' });
          if (!response.ok) return null;
          const body = await response.json();
          return {
            ready: body.ready === true,
            log: typeof body.setup?.log === 'string' ? body.setup.log : '',
          };
        } catch {
          return null;
        }
      };

      /** Ask the host to run setup.ps1; the window it opens carries the progress. */
      const prepareServer = async () => {
        if (prep === 'starting' || prep === 'waiting') return;
        setError(null);
        setPrep('starting');
        try {
          const response = await fetch(SETUP_URL, { method: 'POST' });
          const body = await response.json().catch(() => ({}));
          if (!response.ok || body.ok !== true) {
            setPrep('idle');
            setError(L.setupFail);
            return;
          }
          setPrep('waiting');
          setError(L.setupRunning);
        } catch {
          setPrep('idle');
          setError(L.setupFail);
        }
      };

      const stopAudio = async (current) => {
        if (current.guard) {
          clearTimeout(current.guard);
          current.guard = 0;
        }
        if (current.timer) {
          clearInterval(current.timer);
          current.timer = 0;
        }
        try {
          if (current.node) {
            current.node.port.onmessage = null;
            current.node.port.close();
            current.node.disconnect();
          }
        } catch {
          /* ignore */
        }
        try {
          if (current.gain) current.gain.disconnect();
        } catch {
          /* ignore */
        }
        try {
          if (current.stream) current.stream.getTracks().forEach((track) => track.stop());
        } catch {
          /* ignore */
        }
        if (current.context) {
          try {
            await current.context.close();
          } catch {
            /* ignore */
          }
        }
        if (current.workletUrl) {
          try {
            URL.revokeObjectURL(current.workletUrl);
          } catch {
            /* ignore */
          }
        }
        current.node = null;
        current.gain = null;
        current.stream = null;
        current.context = null;
      };

      const teardown = async (current, options) => {
        if (!current) return;
        if (session.current === current) session.current = null;
        await stopAudio(current);
        const socket = current.socket;
        current.socket = null;
        if (!socket) return;
        if (socket.readyState === WebSocket.OPEN && !(options && options.silent)) {
          try {
            socket.send(JSON.stringify({ type: options && options.cancel ? 'cancel' : 'stop' }));
          } catch {
            /* ignore */
          }
        }
        try {
          socket.close();
        } catch {
          /* ignore */
        }
      };

      const describe = (failure) => {
        const name = failure && failure.name;
        const message = (failure && failure.message) || String(failure);
        if (message === 'unreachable' || message === 'timeout') {
          return L.errServer;
        }
        if (name === 'NotAllowedError') return L.errDenied;
        if (name === 'NotFoundError') return L.errMissing;
        if (name === 'NotReadableError') return L.errBusy;
        if (/worklet/i.test(message)) return L.errWorklet;
        return message;
      };

      const insertText = (text) => {
        const current = session.current;
        if (!current || !text) return;
        if (current.cursor === null) current.cursor = seedCursor();
        const revision = inputActions.captureInsertion().draftRev;
        const span = { start: current.cursor, end: current.cursor, draftRev: revision };
        if (!inputActions.insertText(text, span)) {
          current.pending = (current.pending || '') + text;
          return;
        }
        if (current.region.start === null) current.region.start = current.cursor;
        current.region.length += text.length;
        current.region.text += text;
        current.cursor += text.length;
      };

      const finish = async (current, message) => {
        if (current.pending) {
          insertText(current.pending);
          current.pending = '';
        }
        const region = current.region;
        const text = message.text || '';
        if (region.start !== null && region.length > 0) {
          // The region holds exactly what this plugin typed, so replacing it with
          // the full-context transcript leaves the user's own text around it intact.
          if (text !== region.text) {
            const revision = inputActions.captureInsertion().draftRev;
            inputActions.insertText(text, {
              start: region.start,
              end: region.start + region.length,
              draftRev: revision,
            });
          }
          current.cursor = region.start + text.length;
          anchorRef.current = { cursor: current.cursor, text };
        } else if (text) {
          insertText(text);
          anchorRef.current = { cursor: current.cursor || 0, text };
        } else {
          anchorRef.current = { cursor: current.cursor || 0, text: '' };
        }
        await teardown(current, { silent: true });
        setStatus('idle');
        setSeconds(0);
      };

      const handleMessage = (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        const current = session.current;
        if (message.type === 'partial') {
          insertText(message.text);
        } else if (message.type === 'final' && current) {
          finish(current, message);
        } else if (message.type === 'cancelled' && current) {
          teardown(current, { silent: true });
          setStatus('idle');
          setSeconds(0);
        }
      };

      const start = async () => {
        if (session.current) return;
        setError(null);
        setStatus('connecting');
        const current = {
          socket: null,
          stream: null,
          context: null,
          node: null,
          gain: null,
          workletUrl: null,
          timer: 0,
          guard: 0,
          pending: '',
          paused: false,
          elapsed: 0,
          runningSince: 0,
          cursor: null,
          region: { start: null, length: 0, text: '' },
        };
        session.current = current;
        try {
          const socket = await connect(SERVER_URL);
          current.socket = socket;
          socket.onmessage = handleMessage;
          socket.onclose = () => {
            if (session.current !== current) return;
            const state = statusRef.current;
            if (state !== 'recording' && state !== 'paused' && state !== 'finishing') return;
            teardown(current, { silent: true });
            setError(L.errLost);
            setStatus('idle');
            setSeconds(0);
          };

          current.stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
          current.context = new AudioContext({ sampleRate: 16000 });
          if (current.context.state === 'suspended') await current.context.resume();
          current.workletUrl = URL.createObjectURL(
            new Blob([WORKLET_SOURCE], { type: 'application/javascript' }),
          );
          await current.context.audioWorklet.addModule(current.workletUrl);

          const node = new AudioWorkletNode(current.context, 'gigaam-pcm-collector', {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: { frame: PACKET_SAMPLES },
          });
          const gain = current.context.createGain();
          gain.gain.value = 0;
          node.connect(gain);
          gain.connect(current.context.destination);
          node.port.onmessage = (event) => {
            if (session.current !== current) return;
            const pcm = new Int16Array(event.data);
            let sum = 0;
            let count = 0;
            for (let i = 0; i < pcm.length; i += 8) {
              const value = pcm[i] / 32768;
              sum += value * value;
              count += 1;
            }
            setLevel(count ? Math.min(1, Math.sqrt(sum / count) * 4) : 0);
            if (current.paused) return;
            if (current.socket && current.socket.readyState === WebSocket.OPEN) {
              current.socket.send(event.data);
            }
          };
          current.node = node;
          current.gain = gain;

          current.context.createMediaStreamSource(current.stream).connect(node);

          socket.send(JSON.stringify({ type: 'start' }));
          current.runningSince = Date.now();
          current.timer = setInterval(() => {
            if (session.current !== current) return;
            const elapsed =
              current.elapsed +
              (current.runningSince ? Date.now() - current.runningSince : 0);
            setSeconds(Math.floor(elapsed / 1000));
          }, 250);
          setSeconds(0);
          setStatus('recording');
        } catch (failure) {
          await teardown(current, { silent: true });
          setError(describe(failure));
          setStatus('error');
        }
      };

      const pause = () => {
        const current = session.current;
        if (!current || current.paused || statusRef.current !== 'recording') return;
        current.paused = true;
        if (current.runningSince) {
          current.elapsed += Date.now() - current.runningSince;
          current.runningSince = 0;
        }
        setSeconds(Math.floor(current.elapsed / 1000));
        setStatus('paused');
      };

      const resume = () => {
        const current = session.current;
        if (!current || !current.paused || statusRef.current !== 'paused') return;
        current.paused = false;
        current.runningSince = Date.now();
        setStatus('recording');
      };

      const stop = () => {
        const current = session.current;
        if (!current) return;
        const state = statusRef.current;
        if (state !== 'recording' && state !== 'paused') return;
        if (current.paused && current.runningSince) {
          current.elapsed += Date.now() - current.runningSince;
          current.runningSince = 0;
        }
        setStatus('finishing');
        stopAudio(current);
        if (current.socket && current.socket.readyState === WebSocket.OPEN) {
          try {
            current.socket.send(JSON.stringify({ type: 'stop' }));
          } catch {
            /* ignore */
          }
        }
        current.guard = setTimeout(() => {
          if (session.current !== current) return;
          teardown(current, { silent: true });
          setError(L.errTimeout);
          setStatus('idle');
          setSeconds(0);
        }, 30000);
      };

      const cancel = () => {
        const current = session.current;
        if (!current) return;
        const region = current.region;
        if (region.start !== null && region.length > 0) {
          const revision = inputActions.captureInsertion().draftRev;
          inputActions.insertText('', {
            start: region.start,
            end: region.start + region.length,
            draftRev: revision,
          });
          anchorRef.current = { cursor: region.start, text: '' };
        }
        if (current.socket && current.socket.readyState === WebSocket.OPEN) {
          try {
            current.socket.send(JSON.stringify({ type: 'cancel' }));
          } catch {
            /* ignore */
          }
        }
        teardown(current, { silent: true });
        setStatus('idle');
        setSeconds(0);
      };

      React.useEffect(() => {
        if (status === 'recording' && submitPhase !== 'plain') stop();
      }, [submitPhase, status]);

      React.useEffect(() => {
        if (status !== 'recording' && status !== 'paused') return undefined;
        const onKeyDown = (event) => {
          if (event.repeat || event.isComposing) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            cancel();
            return;
          }
          if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            stop();
            return;
          }
          if (event.key === ' ' || event.code === 'Space') {
            event.preventDefault();
            event.stopPropagation();
            if (statusRef.current === 'paused') resume();
            else pause();
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => document.removeEventListener('keydown', onKeyDown, true);
      }, [status]);

      React.useEffect(
        () => () => {
          const current = session.current;
          if (!current) return;
          if (current.socket && current.socket.readyState === WebSocket.OPEN) {
            try {
              current.socket.send(JSON.stringify({ type: 'cancel' }));
            } catch {
              /* ignore */
            }
          }
          teardown(current, { silent: true });
        },
        [],
      );

      React.useEffect(() => {
        if (!error) return undefined;
        const timer = setTimeout(() => setError(null), 12000);
        return () => clearTimeout(timer);
      }, [error]);

      React.useEffect(() => {
        let alive = true;
        probeServer().then((info) => {
          if (alive) setReady(info === null ? true : info.ready);
        });
        return () => {
          alive = false;
        };
      }, []);

      React.useEffect(() => {
        if (prep !== 'waiting') return undefined;
        const timer = setInterval(async () => {
          const info = await probeServer();
          if (!info) return;
          if (info.ready) {
            setReady(true);
            setPrep('ready');
            setError(L.setupDone);
            return;
          }
          // The host tails setup.ps1's log, so the hint follows the download
          // instead of sitting on one sentence for ten minutes.
          if (info.log) setError(info.log);
        }, 4000);
        return () => clearInterval(timer);
      }, [prep]);

      const recording = status === 'recording';
      const paused = status === 'paused';
      const active = recording || paused;
      const busy = status === 'connecting' || status === 'finishing';
      const blocked = submitPhase !== 'plain' && !active;
      const preparing = prep === 'starting' || prep === 'waiting';
      const needsSetup = ready === false && !active;

      const stopLabel = paused ? L.stopPaused : L.stop;
      const micLabel = preparing
        ? L.setupRunning
        : needsSetup
          ? L.setup
          : status === 'connecting'
            ? L.connecting
            : status === 'finishing'
              ? L.finishing
              : L.record;

      const pauseButton = active
        ? React.createElement(
            'button',
            {
              type: 'button',
              className: 'gv-btn',
              'data-state': paused ? 'paused' : 'idle',
              title: paused ? L.resume : L.pause,
              'aria-label': paused ? L.resumeAria : L.pauseAria,
              onClick: paused ? resume : pause,
            },
            paused ? React.createElement(PlayIcon) : React.createElement(PauseIcon),
          )
        : null;

      const mainButton = React.createElement(
        'button',
        {
          type: 'button',
          className: 'gv-btn',
          'data-state': error ? 'error' : status,
          title: active ? stopLabel : error || micLabel,
          'aria-label': active ? stopLabel : micLabel,
          disabled: busy || blocked || preparing,
          onClick: () => {
            if (active) stop();
            else if (needsSetup) prepareServer();
            else if (status === 'idle' || status === 'error') start();
          },
        },
        active ? React.createElement(StopIcon) : React.createElement(MicIcon),
      );

      const meter = active
        ? React.createElement(
            'span',
            { className: 'gv-level', 'data-paused': paused ? 'true' : 'false', 'aria-hidden': true },
            [0.45, 0.72, 1].map((weight, index) =>
              React.createElement('i', {
                key: index,
                style: { height: `${3 + (paused ? 0 : level) * weight * 11}px` },
              }),
            ),
          )
        : null;

      return React.createElement(
        'div',
        { className: 'gv-wrap' },
        React.createElement('style', null, STYLES),
        pauseButton,
        mainButton,
        active
          ? React.createElement(
              'span',
              { className: 'gv-time', 'data-paused': paused ? 'true' : 'false' },
              paused ? `${clock(seconds)} · ${L.paused}` : clock(seconds),
            )
          : null,
        meter,
        error ? React.createElement('span', { className: 'gv-hint', title: error }, error) : null,
      );
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.input.right', () =>
          ctx.slots.register(
            {
              name: 'conversation.input.right',
              id: 'gigaam-voice',
              order: 10,
              label: 'Голос',
            },
            VoiceButton,
          ),
        );
      },
    };
  },
});
