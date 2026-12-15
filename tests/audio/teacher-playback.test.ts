import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { db } from '@/lib/utils/database';
import { PlaybackEngine } from '@/lib/playback/engine';
import { resolveNarratorVoiceBinding } from '@/lib/audio/voice-resolver';
import { refreshTeacherClip } from '@/lib/audio/refresh-teacher-clip';
import { resolveAudioBlob } from '@/lib/media/resolve-audio-bytes';
import type { Scene } from '@/lib/types/stage';
import type { AudioPlayer } from '@/lib/utils/audio-player';
import type { ActionEngine } from '@/lib/action/engine';

const alice = 'Xb7hH8MSUJpSbSDYk0k2';
const daniel = 'onwK4e9ZLuTAKqWW03F9';
const providerId = 'elevenlabs-tts';
const settings = {
  ttsEnabled: true,
  ttsProviderId: providerId,
  ttsVoice: alice,
  ttsProvidersConfig: { [providerId]: { isServerConfigured: true, enabled: true } },
};
vi.mock('@/lib/store/settings', () => ({ useSettingsStore: { getState: () => settings } }));
vi.mock('@/lib/persistence/media-persistence', () => ({
  isServerBackedMediaPersistence: () => false,
}));
vi.mock('@/lib/audio/audio-duration', () => ({ measureAudioDuration: () => 1.2 }));
const id = 'tts_s2_example';
const text = 'What comes next?';
const source = {
  id,
  text,
  stageId: 'mine',
  blob: new Blob(['old']),
  voice: daniel,
  format: 'mp3',
  createdAt: 1,
};
const replacement = () =>
  Response.json({
    success: true,
    audioId: id,
    format: 'mp3',
    base64: btoa('new'),
    voiceId: alice,
    modelId: 'eleven_v4',
  });

beforeEach(async () => {
  await db.audioFiles.put(source);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => replacement()),
  );
});
afterEach(() => vi.unstubAllGlobals());

it('uses the selected teacher even with a stored Daniel binding', () => {
  expect(
    resolveNarratorVoiceBinding(
      { providerId, voiceId: daniel },
      { providerId, voiceId: alice },
      settings.ttsProvidersConfig,
    ),
  ).toMatchObject({ voiceId: alice, modelId: 'eleven_v4' });
});

it('plays a repaired clip on the first play and reuses it on replay', async () => {
  const scene = {
    id: 's',
    stageId: 'mine',
    type: 'slide',
    actions: [{ id: 'example', type: 'speech', text, audioId: id }],
  } as Scene;
  const played: string[] = [];
  const player = {
    stop: vi.fn(),
    onEnded: vi.fn(),
    play: async (key: string) => {
      played.push((await (await resolveAudioBlob(key))?.text()) || '');
      return true;
    },
  } as unknown as AudioPlayer;
  const engine = new PlaybackEngine(
    [scene],
    { clearEffects: vi.fn() } as unknown as ActionEngine,
    player,
  );
  engine.start();
  await vi.waitFor(() => expect(played).toEqual(['new']));
  engine.stop();
  engine.start();
  await vi.waitFor(() => expect(played).toEqual(['new', 'new']));
  expect(fetch).toHaveBeenCalledTimes(1);
  const row = await db.audioFiles.get(id);
  expect(row?.voice).toBe(alice);
  expect(await row?.previousNarration?.blob.text()).toBe('old');
});

it('ignores unrelated courses, other voices and text changed by the editor', async () => {
  await refreshTeacherClip('other', id, text);
  await refreshTeacherClip('mine', id, 'edited');
  await db.audioFiles.update(id, { voice: 'another-voice' });
  await refreshTeacherClip('mine', id, text);
  expect(fetch).not.toHaveBeenCalled();
});

it('preserves the original on failure and never overwrites a concurrent edit', async () => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status: 429 }));
  await expect(refreshTeacherClip('mine', id, text)).rejects.toThrow();
  expect((await db.audioFiles.get(id))?.voice).toBe(daniel);
  vi.mocked(fetch).mockImplementationOnce(async () => {
    await db.audioFiles.update(id, { text: 'edited', blob: new Blob(['edited']) });
    return replacement();
  });
  await Promise.all([refreshTeacherClip('mine', id, text), refreshTeacherClip('mine', id, text)]);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(await (await db.audioFiles.get(id))?.blob.text()).toBe('edited');
});
