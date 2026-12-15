import { toast } from 'sonner';
import { ALICE_VOICE_ID, DANIEL_VOICE_ID } from '@/lib/audio/constants';
import { measureAudioDuration } from '@/lib/audio/audio-duration';
import { isTTSProviderEnabled } from '@/lib/audio/provider-enablement';
import { mayGenerateForStage } from '@/lib/classroom/generation-permission';
import { isServerBackedMediaPersistence } from '@/lib/persistence/media-persistence';
import { useSettingsStore } from '@/lib/store/settings';
import { db } from '@/lib/utils/database';

const pending = new Map<string, Promise<void>>();
let announced = false;

// Older browser-only lessons keep the original MP3, independently of the
// selected teacher. Repair only those Daniel lines that actually get played.
export async function refreshTeacherClip(stageId: string, audioId: string, text: string) {
  if (!stageId || !text.trim() || isServerBackedMediaPersistence() || !mayGenerateForStage(stageId))
    return;
  const settings = useSettingsStore.getState();
  const provider = settings.ttsProvidersConfig?.['elevenlabs-tts'];
  if (
    !settings.ttsEnabled ||
    settings.ttsMuted ||
    settings.ttsProviderId !== 'elevenlabs-tts' ||
    settings.ttsVoice !== ALICE_VOICE_ID ||
    !provider?.isServerConfigured ||
    !isTTSProviderEnabled('elevenlabs-tts', provider)
  )
    return;

  const key = JSON.stringify([stageId, audioId]);
  const running = pending.get(key);
  if (running) return running;
  const repair = async () => {
    const original = await db.audioFiles.get(audioId);
    if (
      original?.stageId !== stageId ||
      original.voice !== DANIEL_VOICE_ID ||
      original.text?.trim() !== text.trim() ||
      !original.blob?.size
    )
      return;
    if (!announced) {
      announced = true;
      toast.info(
        'Updating Daniel’s narration to Alice as you listen. Each new line uses ElevenLabs credits once.',
      );
    }
    const response = await fetch('/api/generate/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(35000),
      body: JSON.stringify({
        audioId,
        text,
        ttsProviderId: 'elevenlabs-tts',
        ttsVoice: ALICE_VOICE_ID,
        ttsModelId: 'eleven_v4',
        narratorResolved: true,
      }),
    });
    if (!response.ok) throw new Error(`Narration update failed (${response.status})`);
    const result = await response.json();
    if (
      !result.success ||
      result.audioId !== audioId ||
      result.voiceId !== ALICE_VOICE_ID ||
      result.modelId !== 'eleven_v4' ||
      result.format !== 'mp3' ||
      !result.base64
    ) {
      throw new Error('Unexpected teacher audio response');
    }
    const bytes = Uint8Array.from(atob(result.base64), (c) => c.charCodeAt(0));
    const duration = measureAudioDuration(bytes, 'mp3');
    if (!duration) throw new Error('Incomplete teacher audio');
    const blob = new Blob([bytes], { type: 'audio/mpeg' });
    // Keep the original until the new clip is valid. Never overwrite a concurrent
    // edit or recreate a row removed while the request was in flight.
    await db.transaction('rw', db.audioFiles, async () => {
      const live = await db.audioFiles.get(audioId);
      if (
        !live ||
        live.stageId !== stageId ||
        live.voice !== original.voice ||
        live.text !== original.text ||
        live.createdAt !== original.createdAt
      )
        return;
      await db.audioFiles.update(audioId, {
        previousNarration: { blob: live.blob, voice: DANIEL_VOICE_ID, duration: live.duration },
        voice: ALICE_VOICE_ID,
        blob,
        duration,
        format: 'mp3',
        createdAt: Date.now(),
      });
    });
  };
  // Check the recorded voice inside the lock so that a second tab reuses the first clip.
  const task = globalThis.navigator?.locks
    ? Promise.resolve(navigator.locks.request(`openmaic:teacher:${key}`, repair))
    : repair();
  pending.set(key, task);
  try {
    await task;
  } finally {
    pending.delete(key);
  }
}
