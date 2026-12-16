import { KokoroTTS } from 'kokoro-js';
import { env } from '@huggingface/transformers';
import { spokenChunks } from '../lib/audio/kokoro-text.ts';

const model = 'onnx-community/Kokoro-82M-v1.0-ONNX';
env.allowLocalModels = false;
env.remotePathTemplate = '{model}/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/';
env.backends.onnx.wasm.wasmPaths = new URL('./', self.location.href).href;
env.backends.onnx.wasm.numThreads = 1;
let speech;
const backend = 'wasm';

function progress(event) {
  if (event.status !== 'progress' || !event.file?.endsWith('.onnx')) return;
  const percent = Math.floor(event.progress / 5) * 5;
  if (percent !== progress.previous) {
    self.postMessage({ progress: percent, backend });
    progress.previous = percent;
  }
}

// Uncompressed 16-bit PCM keeps natural pauses and works with OpenMAIC's
// existing duration reader, classroom archive and audio player.
function toWav(parts) {
  const size = parts.reduce((sum, item) => sum + item.length, 0) * 2;
  const buffer = new ArrayBuffer(44 + size);
  const view = new DataView(buffer);
  function label(at, s) {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  }
  label(0, 'RIFF');
  view.setUint32(4, size + 36, true);
  label(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 24000, true);
  view.setUint32(28, 48000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, size, true);
  let at = 44;
  for (const part of parts)
    for (const value of part) {
      view.setInt16(at, Math.round(Math.max(-1, Math.min(1, value)) * 32767), true);
      at += 2;
    }
  return buffer;
}

self.onmessage = async ({ data }) => {
  const { id, text, voice, speed } = data;
  try {
    if (!speech) {
      self.postMessage({ progress: 0, backend });
      speech = await KokoroTTS.from_pretrained(model, {
        dtype: 'q8',
        device: backend,
        progress_callback: progress,
      });
      self.postMessage({ ready: true, backend });
    }
    const parts = [];
    for (const chunk of spokenChunks(text)) {
      // Give other applications CPU time between the short inference runs.
      if (parts.length) await new Promise((resolve) => setTimeout(resolve, 350));
      const output = await speech.generate(chunk, { voice, speed });
      const samples = output.audio;
      if (
        !samples?.length ||
        !samples.every(Number.isFinite) ||
        !samples.some((v) => Math.abs(v) > 0.002)
      ) {
        throw Error('Invalid audio');
      }
      if (parts.length) parts.push(new Float32Array(3000));
      parts.push(samples);
    }
    if (!parts.length) throw Error('Empty line');
    const wav = toWav(parts);
    self.postMessage({ id, wav, backend }, [wav]);
  } catch (error) {
    self.postMessage({
      id,
      error: String(error?.message || 'Voice unavailable').slice(0, 220),
      backend,
    });
  }
};
