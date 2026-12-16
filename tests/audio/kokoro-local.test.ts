import { expect, it, vi, afterEach } from 'vitest';
import { spokenChunks } from '@/lib/audio/kokoro-text';
import { resolveNarratorVoiceBinding } from '@/lib/audio/voice-resolver';
import { requestSpeech } from '@/lib/audio/kokoro-client';
import { isTTSProviderEnabled } from '@/lib/audio/provider-enablement';
import { validateProvider } from '@/lib/store/settings-validation';

vi.mock('sonner', () => ({ toast: { loading: vi.fn(), dismiss: vi.fn() } }));
afterEach(() => vi.unstubAllGlobals());

it('keeps the local teacher after provider sync and older course bindings', () => {
  const configs = {
    'kokoro-tts': { enabled: true, onDevice: true },
    'elevenlabs-tts': { enabled: true, isServerConfigured: true },
  };
  expect(isTTSProviderEnabled('kokoro-tts', configs['kokoro-tts'])).toBe(true);
  expect(validateProvider('kokoro-tts', configs, ['elevenlabs-tts'])).toBe('kokoro-tts');
  expect(
    resolveNarratorVoiceBinding(
      { providerId: 'elevenlabs-tts', voiceId: 'daniel' },
      { providerId: 'kokoro-tts', voiceId: 'af_heart' },
      configs,
    ).voiceId,
  ).toBe('af_heart');
});
it('reads math symbols and preserves the end of a long narration', () => {
  const chunks = spokenChunks(
    'For μ, use X̄ ± 2. What about 95%? ' +
      'Now consider a much larger sample. '.repeat(26) +
      'Here is the final answer.',
  );
  expect(chunks.every((c) => c.length <= 225)).toBe(true);
  expect(chunks.join(' ')).toContain('For mu, use X bar plus or minus 2. What about 95 percent?');
  expect(chunks.at(-1)).toContain('the final answer.');
});
it('keeps preview speech on the device, recovers from GPU failure and returns an audio payload', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const modes: boolean[] = [];
  vi.stubGlobal(
    'Worker',
    class {
      terminate() {}
      onmessage!: (e: { data: object }) => void;
      postMessage({ id, cpu }: { id: number; cpu: boolean }) {
        modes.push(cpu);
        this.onmessage({
          data: cpu
            ? { id, wav: new ArrayBuffer(144), backend: 'wasm' }
            : { id, error: 'device lost', backend: 'webgpu' },
        });
      }
    },
  );
  const result = await requestSpeech({
    body: JSON.stringify({
      audioId: 'preview',
      text: 'Test question',
      ttsVoice: 'bf_emma',
      ttsProviderId: 'kokoro-tts',
    }),
  });
  expect(await result.json()).toMatchObject({
    voiceId: 'bf_emma',
    format: 'wav',
    audioId: 'preview',
    success: true,
  });
  expect(modes).toEqual([false, true]);
  expect(fetch).not.toHaveBeenCalled();
});
