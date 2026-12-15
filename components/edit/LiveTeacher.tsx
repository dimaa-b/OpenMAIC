'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, LoaderCircle, Mic, MicOff, PhoneOff } from 'lucide-react';
import { toast } from 'sonner';
import type { Scene } from '@/lib/types/stage';

const BRIDGE = 'http://127.0.0.1:43172';

function lessonText(scene: Scene, course: string, actionIndex: number) {
  const slide = scene.content.type === 'slide' ? scene.content.canvas.elements : [];
  const text = slide.flatMap((e) => (e.type === 'text' ? [e.content] : [])).join(' ');
  const template = document.createElement('template');
  template.innerHTML = text;
  const notes = (scene.actions ?? [])
    .slice(actionIndex)
    .flatMap((a) => (a.type === 'speech' ? [a.text] : []));
  return [
    course.slice(0, 200),
    scene.title?.slice(0, 300),
    (template.content.textContent || '').replace(/\s+/g, ' ').slice(0, 2400),
    notes.length ? 'Remaining explanation: ' + notes.join(' ').slice(0, 5500) : '',
  ]
    .filter(Boolean)
    .join('\n');
}

async function request(path: string, data: object, signal?: AbortSignal) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
    signal,
    keepalive: path.endsWith('/end'),
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) {
    if (response.status === 409)
      throw new Error('Another Live Teacher call is open on this Mac. End it first.');
    if (response.status === 401)
      throw new Error('Sign in to your classroom again to start Live Teacher.');
    throw new Error('Could not connect to ChatGPT Live. Check your ChatGPT sign-in on this Mac.');
  }
  return response.json();
}

type Call = {
  pc: RTCPeerConnection;
  controller: AbortController;
  audio: HTMLAudioElement;
  mic?: MediaStream;
  token?: string;
  heartbeat?: number;
  deadline?: number;
  ready?: boolean;
  slide?: string;
};

type Props = {
  scene: Scene;
  course: string;
  actionIndex: number;
  pauseLecture: () => void;
  blocked: boolean;
  playing: boolean;
};

export function LiveTeacher({ scene, course, actionIndex, pauseLecture, blocked, playing }: Props) {
  const call = useRef<Call | null>(null);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'live'>('idle');
  const [muted, setMuted] = useState(false);
  const current = useRef({ scene, course, actionIndex });
  const stop = useCallback(() => {
    const c = call.current;
    if (!c) return;
    call.current = null;
    c.controller.abort();
    window.clearTimeout(c.deadline);
    window.clearInterval(c.heartbeat);
    c.mic?.getTracks().forEach((track) => track.stop());
    c.audio.pause();
    c.audio.srcObject = null;
    c.pc.close();
    if (c.token) void request(BRIDGE + '/end', { token: c.token }).catch(() => {});
    setStatus('idle');
    setMuted(false);
  }, []);
  const fail = useCallback(
    (c: Call, error?: unknown) => {
      if (call.current !== c) return;
      stop();
      if (error instanceof DOMException && error.name === 'NotAllowedError')
        toast.error('Allow microphone access to talk to your teacher.');
      else if (
        error instanceof Error &&
        !(error instanceof TypeError) &&
        !(error instanceof DOMException)
      )
        toast.error(error.message);
      else
        toast.error(
          'Live Teacher needs this Mac’s classroom helper. Allow local network access in your browser.',
        );
    },
    [stop],
  );
  const teach = useCallback(
    (c: Call) => {
      const { scene, course, actionIndex } = current.current;
      if (!c.ready || !c.token || c.slide === scene.id || c !== call.current) return;
      c.slide = scene.id;
      void request(
        BRIDGE + '/teach',
        { token: c.token, lesson: lessonText(scene, course, actionIndex) },
        c.controller.signal,
      ).catch((e) => fail(c, e));
    },
    [fail],
  );
  useEffect(() => {
    if (playing) stop();
  }, [playing, stop]);
  useEffect(() => {
    current.current = { scene, course, actionIndex };
    if (blocked) stop();
    else if (call.current) teach(call.current);
  }, [scene, course, actionIndex, blocked, stop, teach]);
  useEffect(() => {
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [stop]);

  async function start() {
    if (call.current || blocked) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
      toast.error('Use a browser with a microphone and WebRTC.');
      return;
    }
    pauseLecture();
    const pc = new RTCPeerConnection();
    const audio = new Audio();
    audio.autoplay = true;
    const c: Call = { pc, audio, controller: new AbortController() };
    call.current = c;
    setStatus('connecting');
    const { signal } = c.controller;
    try {
      const mic = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (signal.aborted) {
        mic.getTracks().forEach((t) => t.stop());
        return;
      }
      c.mic = mic;
      const track = mic.getAudioTracks()[0];
      track.onended = () => fail(c, new Error('The microphone disconnected.'));
      pc.addTrack(track, mic);
      c.deadline = window.setTimeout(
        () => fail(c, new Error('Live Teacher timed out. Please try again.')),
        45000,
      );
      pc.ontrack = (event) => {
        if (signal.aborted) return;
        audio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        void audio
          .play()
          .catch(() =>
            fail(c, new Error('Allow audio playback for this site to hear the teacher.')),
          );
      };
      pc.onconnectionstatechange = () => {
        if (['failed', 'closed'].includes(pc.connectionState))
          fail(c, new Error('ChatGPT Live disconnected.'));
      };
      const events = pc.createDataChannel('oai-events');
      events.onclose = () => fail(c, new Error('ChatGPT Live ended.'));
      events.onmessage = ({ data }) => {
        if (signal.aborted) return;
        let event;
        try {
          event = JSON.parse(data);
        } catch {
          return;
        }
        if (event.type === 'session.started' && !c.ready) {
          c.ready = true;
          window.clearTimeout(c.deadline);
          setStatus('live');
          teach(c);
          c.heartbeat = window.setInterval(() => {
            void request(BRIDGE + '/ping', { token: c.token }, signal).catch((e) => fail(c, e));
          }, 20000);
        }
        if (['error', 'session.closed', 'session.ended'].includes(event.type))
          fail(c, new Error('ChatGPT Live ended. Start a new call to continue.'));
      };
      await pc.setLocalDescription(await pc.createOffer());
      if (pc.iceGatheringState !== 'complete')
        await new Promise<void>((resolve) => {
          const timeout = window.setTimeout(resolve, 2500);
          pc.onicegatheringstatechange = () => {
            if (pc.iceGatheringState === 'complete') {
              window.clearTimeout(timeout);
              resolve();
            }
          };
        });
      const { ticket } = await request('/api/live-teacher/ticket', {}, signal);
      const reply = await request(
        BRIDGE + '/connect',
        { ticket, sdp: pc.localDescription?.sdp },
        signal,
      );
      if (signal.aborted) {
        void request(BRIDGE + '/end', { token: reply.token }).catch(() => {});
        return;
      }
      c.token = reply.token;
      await pc.setRemoteDescription({ type: 'answer', sdp: reply.sdp });
    } catch (error) {
      fail(c, error);
    }
  }
  const button =
    'shrink-0 inline-flex items-center justify-center gap-1.5 rounded-full h-9 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2';
  if (status === 'idle')
    return (
      <button
        type="button"
        className={`${button} bg-slate-900 text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900 px-3 disabled:opacity-40`}
        onClick={() => void start()}
        disabled={blocked}
        aria-label="Start Live Teacher"
        title={
          blocked
            ? 'Finish the current discussion first'
            : 'Talk with ChatGPT about this slide. Interrupt at any time.'
        }
      >
        <AudioLines size={16} />
        <span className="hidden sm:inline">Live Teacher</span>
      </button>
    );
  return (
    <div className="shrink-0 flex items-center gap-1.5" role="group" aria-label="Live Teacher">
      {status === 'connecting' ? (
        <LoaderCircle className="animate-spin" size={18} aria-label="Connecting to ChatGPT" />
      ) : (
        <button
          type="button"
          aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
          aria-pressed={muted}
          className={`${button} bg-emerald-100 text-emerald-950 px-3`}
          onClick={() => {
            const track = call.current?.mic?.getAudioTracks()[0];
            if (track) {
              track.enabled = muted;
              setMuted(!muted);
            }
          }}
        >
          {muted ? <MicOff size={16} /> : <Mic size={16} />}
          <span className="hidden md:inline">{muted ? 'Muted' : 'Live'}</span>
        </button>
      )}
      <button
        type="button"
        className={`${button} bg-rose-600 text-white hover:bg-rose-700 px-3`}
        onClick={stop}
        aria-label="End Live Teacher"
        title="End Live Teacher"
      >
        <PhoneOff size={15} />
        <span className="hidden md:inline">{status === 'connecting' ? 'Cancel' : 'End'}</span>
      </button>
    </div>
  );
}
