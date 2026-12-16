import { expect, it, vi, afterEach } from 'vitest';
import { spokenChunks } from '@/lib/audio/kokoro-text';
import { resolveNarratorVoiceBinding } from '@/lib/audio/voice-resolver';
import { requestSpeech, synthesizeLocal } from '@/lib/audio/kokoro-client';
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
it('waits for the visible tab, passes WAV buffers directly and unloads after 12 seconds', async () => {
  vi.useFakeTimers();
  try {
    const page = Object.assign(new EventTarget(), { hidden: true });
    vi.stubGlobal('document', page);
    const fetch = vi.fn();
    const terminate = vi.fn();
    const create = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          create();
        }
        terminate = terminate;
        onmessage!: (e: { data: object }) => void;
        postMessage({ id }: { id: number }) {
          this.onmessage({ data: { id, wav: new ArrayBuffer(144) } });
        }
      },
    );
    const controller = new AbortController();
    const cancelled = synthesizeLocal('Cancel me', 'af_heart', 1, controller.signal);
    await vi.advanceTimersByTimeAsync(1);
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    const clip = synthesizeLocal('Ready', 'af_heart', 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(create).not.toHaveBeenCalled();
    page.hidden = false;
    page.dispatchEvent(new Event('visibilitychange'));
    expect((await clip).wav.byteLength).toBe(144);
    const preview = await requestSpeech({
      body: JSON.stringify({
        audioId: 'preview',
        text: 'Test question',
        ttsVoice: 'bf_emma',
        ttsProviderId: 'kokoro-tts',
      }),
    });
    expect(await preview.json()).toMatchObject({
      voiceId: 'bf_emma',
      format: 'wav',
      audioId: 'preview',
      success: true,
      base64: expect.any(String),
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(12000);
    expect(terminate).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
