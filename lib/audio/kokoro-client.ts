import { toast } from 'sonner';
import { TTS_PROVIDERS } from './constants';

const provider = TTS_PROVIDERS['kokoro-tts'];
const progressId = 'local-kokoro';
let worker: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let cpuOnly = false;
let queue = Promise.resolve();
let counter = 0;

function release() {
  worker?.terminate();
  worker = undefined;
  clearTimeout(idle);
}

function generate(
  text: string,
  voice: string,
  speed: number,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  signal?.throwIfAborted();
  clearTimeout(idle);
  const id = ++counter;
  if (!worker) {
    worker = new Worker('/vendor/kokoro-v1/speech.js', { type: 'module', name: 'Kokoro' });
    toast.loading('Loading Kokoro on this device…', { id: progressId });
  }
  const engine = worker;
  return new Promise((resolve, reject) => {
    let timeout: ReturnType<typeof setTimeout>;
    function cleanup() {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      engine.onmessage = engine.onerror = null;
      toast.dismiss(progressId);
    }
    function abort() {
      cleanup();
      release();
      reject(new DOMException('Speech cancelled', 'AbortError'));
    }
    function fail() {
      cleanup();
      release();
      reject(new Error('Could not load Kokoro. Check your connection and retry the slide.'));
    }
    function resetTimer() {
      clearTimeout(timeout);
      timeout = setTimeout(fail, 120000);
    }
    signal?.addEventListener('abort', abort, { once: true });
    resetTimer();
    engine.onerror = fail;
    engine.onmessage = ({ data }) => {
      resetTimer();
      if (data.backend === 'wasm') cpuOnly = true;
      if (data.progress !== undefined) {
        const pct = Number.isFinite(data.progress) ? ` ${data.progress}%` : '';
        toast.loading(`Loading Kokoro on this device…${pct}`, { id: progressId });
        return;
      }
      if (data.ready) {
        toast.loading('Preparing local narration…', { id: progressId });
        return;
      }
      if (data.id !== id) return;
      if (!(data.wav instanceof ArrayBuffer) || data.wav.byteLength <= 44) {
        fail();
        return;
      }
      cleanup();
      idle = setTimeout(release, 300000);
      resolve(data.wav);
    };
    engine.postMessage({ id, text, voice, speed, cpu: cpuOnly });
  });
}

function encode(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 24576) {
    parts.push(btoa(String.fromCharCode(...bytes.subarray(i, i + 24576))));
  }
  return parts.join('');
}

// A single worker per tab keeps memory bounded for concurrent slide generation.
export function synthesizeLocal(
  text: string,
  requestedVoice: string,
  rate: number,
  signal?: AbortSignal,
) {
  const voiceId = provider.voices.some((voice) => voice.id === requestedVoice)
    ? requestedVoice
    : 'af_heart';
  const speed = Math.max(0.7, Math.min(1.3, rate || 1));
  const task = queue.then(async () => {
    signal?.throwIfAborted();
    let wav: ArrayBuffer;
    try {
      wav = await generate(text, voiceId, speed, signal);
    } catch (error) {
      if (signal?.aborted || cpuOnly) throw error;
      // Some browsers expose WebGPU without supporting all of Kokoro's operators.
      cpuOnly = true;
      wav = await generate(text, voiceId, speed, signal);
    }
    signal?.throwIfAborted();
    return {
      success: true,
      format: 'wav',
      voiceId,
      modelId: 'kokoro-v1',
      base64: encode(new Uint8Array(wav)),
    };
  });
  queue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

/** Match the existing preview and discussion response contract without sending local speech to an API. */
export async function requestSpeech(init: RequestInit): Promise<Response> {
  const body = JSON.parse(String(init.body));
  if (body.ttsProviderId !== 'kokoro-tts') return fetch('/api/generate/tts', init);
  const result = await synthesizeLocal(
    body.text,
    body.ttsVoice,
    body.ttsSpeed,
    init.signal ?? undefined,
  );
  return Response.json({ ...result, audioId: body.audioId });
}
