'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, LoaderCircle, MessageSquare, Mic, MicOff, PhoneOff, X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { executeClassroomTool, releaseBoard, type ClassroomEvent } from './live-board';
import { toast } from 'sonner';
import type { Scene } from '@/lib/types/stage';
import { lessonText } from './live-scene';
import { TeacherComposer } from './TeacherComposer';

const BRIDGE = 'http://127.0.0.1:43172';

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
    if (response.status === 410) {
      const error = new Error(
        'Live Teacher has ended on this Mac. Start another call to continue.',
      );
      error.name = 'CallEnded';
      throw error;
    }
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
  idleTimer?: number;
  actions: Map<string, { success: boolean; text: string }>;
  cursor: number;
  lastHeard: number;
  typed: Map<string, string>;
  deadline?: number;
  ready?: boolean;
  slide?: string;
};

type Line = { id: string; who: 'Teacher' | 'You' | 'Classroom'; text: string; steps?: string[] };
type Props = {
  controls: HTMLDivElement | null;
  onActiveChange: (active: boolean) => void;
  move: (direction: number) => boolean;
  scene: Scene;
  course: string;
  actionIndex: number;
  pauseLecture: () => void;
  blocked: boolean;
  playing: boolean;
};

export function LiveTeacher({
  scene,
  course,
  actionIndex,
  pauseLecture,
  blocked,
  playing,
  controls,
  onActiveChange,
  move,
}: Props) {
  const call = useRef<Call | null>(null);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'live' | 'text'>('idle');
  const textSession = useRef<AbortController | null>(null);
  const textSlide = useRef<string | null>(null);
  const [muted, setMuted] = useState(false);
  const current = useRef({ scene, course, actionIndex, move });
  const [lines, setLines] = useState<Line[]>([]);
  const [activity, setActivity] = useState('Listening');
  const [expanded, setExpanded] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const add = useCallback((text: string, steps?: string[]) => {
    const line: Line = { id: crypto.randomUUID(), who: 'Classroom', text, steps };
    setLines((prev) => [...prev.slice(-99), line]);
  }, []);
  useEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight;
  }, [lines, expanded]);
  useEffect(() => {
    onActiveChange(status !== 'idle');
  }, [status, onActiveChange]);
  useEffect(() => () => onActiveChange(false), [onActiveChange]);
  const transcript = useCallback(
    (event: {
      type: string;
      turn?: { role: string; id: string; transcript: string };
      delta?: string;
      turn_id?: string;
    }) => {
      const turn = event.turn;
      if (
        turn &&
        (event.type === 'turn.created' || event.type === 'turn.done') &&
        ['user', 'assistant'].includes(turn.role)
      ) {
        const who = turn.role === 'user' ? 'You' : 'Teacher';
        if (event.type === 'turn.created') setActivity(who === 'You' ? 'Listening' : 'Speaking');
        if (event.type === 'turn.done' && who === 'Teacher')
          setActivity((a) => (a === 'Speaking' ? 'Listening' : a));
        // A live service can echo an appended text turn. Merge it with the
        // learner's optimistic line instead of displaying the question twice.
        const typed = call.current?.typed;
        const echo =
          who === 'You' && turn.transcript && typed
            ? [...typed].find(([, text]) => text === turn.transcript.trim())?.[0]
            : undefined;
        if (echo) typed?.delete(echo);
        setLines((prev) => {
          const withoutEcho = echo ? prev.filter((line) => line.id !== echo) : prev;
          const old = withoutEcho.find((x) => x.id === turn.id);
          const line: Line = { id: turn.id, who, text: turn.transcript || old?.text || '' };
          return old
            ? withoutEcho.map((entry) => (entry.id === line.id ? line : entry))
            : [...withoutEcho.slice(-99), line];
        });
      } else if (event.type === 'turn.delta' && typeof event.delta === 'string') {
        setLines((prev) =>
          prev.map((x) => (x.id === event.turn_id ? { ...x, text: x.text + event.delta } : x)),
        );
      }
    },
    [],
  );
  const stop = useCallback(() => {
    if (textSession.current) {
      textSession.current.abort();
      textSession.current = null;
      textSlide.current = null;
      setStatus('idle');
      setExpanded(false);
      return;
    }
    const c = call.current;
    if (!c) return;
    call.current = null;
    c.controller.abort();
    window.clearTimeout(c.deadline);
    window.clearTimeout(c.idleTimer);
    releaseBoard();
    c.mic?.getTracks().forEach((track) => track.stop());
    c.audio.pause();
    c.audio.srcObject = null;
    c.pc.close();
    if (c.token) void request(BRIDGE + '/end', { token: c.token }).catch(() => {});
    setStatus('idle');
    setExpanded(false);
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
      const pageChanged = !!c.slide;
      if (pageChanged) releaseBoard();
      c.lastHeard = 0;
      window.clearTimeout(c.idleTimer);
      c.idleTimer = window.setTimeout(() => {
        if (call.current === c && !c.lastHeard) {
          setActivity('Listening');
          add('Type or say your question, or select Draw it for a diagram.');
        }
      }, 9000);
      c.slide = scene.id;
      setActivity('Preparing lesson');
      add(scene.title || 'Current slide');
      void request(
        BRIDGE + '/teach',
        {
          token: c.token,
          scene: scene.id,
          lesson: lessonText(scene, course, pageChanged ? 0 : actionIndex),
        },
        c.controller.signal,
      ).catch(() => {
        if (call.current === c && c.slide === scene.id) {
          setActivity('Listening');
          add('Could not send this page. You can still ask a question.');
        }
      });
    },
    [add],
  );
  useEffect(() => {
    if (playing) stop();
  }, [playing, stop]);
  useEffect(() => {
    current.current = { scene, course, actionIndex, move };
    if (blocked) stop();
    else if (call.current) teach(call.current);
    else if (textSession.current && textSlide.current !== scene.id) {
      textSlide.current = scene.id;
      add(scene.title || 'Current page');
    }
  }, [scene, course, actionIndex, move, blocked, stop, teach, add]);
  useEffect(() => {
    window.addEventListener('pagehide', stop);
    return () => {
      window.removeEventListener('pagehide', stop);
      stop();
    };
  }, [stop]);

  async function followTools(c: Call) {
    const signal = c.controller.signal;
    let retries = 0;
    while (call.current === c) {
      try {
        const batch = await request(
          BRIDGE + '/events',
          { token: c.token, cursor: c.cursor },
          AbortSignal.any([signal, AbortSignal.timeout(19000)]),
        );
        if (signal.aborted) return;
        if (batch.closed) {
          fail(c, new Error('ChatGPT Live ended. Start a new call to continue.'));
          return;
        }
        if (retries) setActivity('Listening');
        retries = 0;
        for (const event of batch.events as ClassroomEvent[]) {
          if (signal.aborted) return;
          if (event.type === 'working') {
            setActivity('Working on your question');
            continue;
          }
          if (event.type === 'done') {
            setActivity((a) => (a === 'Speaking' ? a : 'Listening'));
            if (event.failed) add('The teacher could not finish that request. Try asking again.');
            continue;
          }
          if (event.type === 'warning') {
            add('Voice paused briefly. Try speaking again.');
            continue;
          }
          if (event.type !== 'tool') continue;
          const previous = c.actions.get(event.id);
          if (previous) {
            await request(
              BRIDGE + '/result',
              { token: c.token, id: event.id, ...previous },
              signal,
            );
            continue;
          }
          setActivity(event.tool === 'classroom_board' ? 'Updating the board' : 'Using the slide');
          let result;
          try {
            const out = await executeClassroomTool(
              event,
              current.current.scene,
              signal,
              current.current.move,
            );
            if (signal.aborted) return;
            add(out.label, out.steps);
            result = { success: true, text: out.result || out.label };
          } catch {
            if (signal.aborted) return;
            const text = 'Could not apply that action to this slide.';
            add(text);
            result = { success: false, text };
          }
          c.actions.set(event.id, result);
          await request(BRIDGE + '/result', { token: c.token, id: event.id, ...result }, signal);
        }
        c.cursor = batch.cursor;
      } catch (e) {
        if (signal.aborted) return;
        if (++retries === 2) setActivity('Reconnecting tools');
        if (retries === 5) add('Classroom tools are reconnecting. You can keep speaking.');
        if (e instanceof Error && e.name === 'CallEnded') {
          fail(c, e);
          return;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 1000 * Math.min(retries, 5)));
      }
    }
  }
  async function ask(action: 'board' | 'steps') {
    const c = call.current;
    if (!c?.ready) return;
    setActivity('Preparing board');
    try {
      await request(BRIDGE + '/ask', { token: c.token, action }, c.controller.signal);
    } catch {
      if (call.current === c) {
        setActivity('Listening');
        add('The board is busy. Try again after the current explanation.');
      }
    }
  }

  function startText() {
    if (call.current || textSession.current || blocked) return;
    pauseLecture();
    follow.current = true;
    textSession.current = new AbortController();
    textSlide.current = scene.id;
    setLines([]);
    setActivity('Live Teacher');
    setStatus('text');
  }

  async function sendMessage(text: string) {
    const c = call.current;
    const session = textSession.current;
    const page = current.current;
    const id = crypto.randomUUID();
    const line: Line = { id, who: 'You', text };
    follow.current = true;
    if (c?.ready && c.token) {
      c.typed.set(id, text);
      if (c.typed.size > 10) c.typed.delete([...c.typed.keys()][0]);
      setLines((prev) => [...prev.slice(-99), line]);
      window.clearTimeout(c.idleTimer);
      setActivity('Working on your question');
      try {
        await request(
          BRIDGE + '/message',
          { token: c.token, scene: page.scene.id, text },
          AbortSignal.any([c.controller.signal, AbortSignal.timeout(18000)]),
        );
      } catch (error) {
        if (call.current !== c) return;
        c.typed.delete(id);
        setLines((prev) => prev.filter((entry) => entry.id !== id));
        if (error instanceof Error && error.name === 'CallEnded') return fail(c, error);
        setActivity('Listening');
        throw new Error('Could not send to the live call. Try again or use Text.');
      }
      return;
    }
    if (!session) throw new Error('Start Live Teacher to send a message.');
    const answerId = crypto.randomUUID();
    const history = lines
      .filter((entry) => entry.who !== 'Classroom' && entry.text.trim())
      .slice(-12)
      .map((entry) => ({
        role: entry.who === 'You' ? 'user' : 'assistant',
        content: entry.text.slice(0, 3000),
      }));
    setActivity('Thinking…');
    setLines((prev) => [...prev.slice(-98), line, { id: answerId, who: 'Teacher', text: '' }]);
    let answer = '';
    try {
      const response = await fetch('/api/live-teacher/text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          history,
          lesson: lessonText(page.scene, page.course, page.actionIndex),
        }),
        signal: AbortSignal.any([session.signal, AbortSignal.timeout(90000)]),
        redirect: 'error',
        cache: 'no-store',
      });
      if (response.status === 401)
        throw new Error('Sign in to the classroom again to send messages.');
      if (!response.ok || !response.body) throw new Error();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (session.signal.aborted) return;
        if (done) break;
        if (!answer) setActivity('Replying…');
        answer += value;
        const next = answer;
        setLines((prev) =>
          prev.map((entry) => (entry.id === answerId ? { ...entry, text: next } : entry)),
        );
      }
      if (!answer.trim()) throw new Error();
    } catch (error) {
      if (session.signal.aborted) return;
      if (!answer.trim())
        setLines((prev) => prev.filter((entry) => entry.id !== id && entry.id !== answerId));
      throw new Error(
        error instanceof Error && error.message.startsWith('Sign in')
          ? error.message
          : 'The teacher could not finish replying. Try again.',
      );
    } finally {
      if (!session.signal.aborted) setActivity('Live Teacher');
    }
  }

  async function start() {
    if (call.current || textSession.current || blocked) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
      toast.error('Use a browser with a microphone and WebRTC.');
      return;
    }
    pauseLecture();
    const pc = new RTCPeerConnection();
    const audio = new Audio();
    audio.autoplay = true;
    const c: Call = {
      pc,
      audio,
      controller: new AbortController(),
      actions: new Map(),
      cursor: 0,
      lastHeard: 0,
      typed: new Map(),
    };
    setLines([]);
    follow.current = true;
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
          void followTools(c);
        }
        if (
          event.type === 'turn.created' ||
          event.type === 'turn.delta' ||
          event.type === 'turn.done'
        ) {
          c.lastHeard = Date.now();
          transcript(event);
        }
        if (event.type === 'delegation.created') setActivity('Working on your question');
        if (event.type === 'error')
          add('Live reported a problem. You can keep talking while connected.');
        if (['session.closed', 'session.ended'].includes(event.type))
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
  const buttons =
    status === 'idle' ? (
      <div className="flex items-center gap-1.5" role="group" aria-label="Live Teacher">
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
        <button
          type="button"
          className={`${button} px-3 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950 dark:text-indigo-200 disabled:opacity-40`}
          onClick={startText}
          disabled={blocked}
          title={
            blocked
              ? 'Finish the current discussion first'
              : 'Message Live Teacher without a microphone'
          }
          aria-label="Text Live Teacher"
        >
          <MessageSquare size={15} />
          <span className="hidden sm:inline">Text</span>
        </button>
      </div>
    ) : status === 'text' ? (
      <button
        type="button"
        className={`${button} px-3 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-950 dark:text-indigo-200`}
        onClick={stop}
        aria-label="End teacher chat"
        title="End teacher chat"
      >
        <X size={16} />
        <span className="hidden sm:inline">End chat</span>
      </button>
    ) : (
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
  const mini =
    'shrink-0 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700';
  return (
    <>
      {controls ? (
        createPortal(buttons, controls)
      ) : status === 'idle' ? (
        <div className="absolute top-3 right-5 z-30">{buttons}</div>
      ) : null}
      {status !== 'idle' && (
        <section
          aria-label="Live lesson"
          className={`shrink-0 flex flex-col border-t border-slate-200 dark:border-slate-700 bg-white text-slate-800 dark:bg-gray-900 dark:text-white px-3 sm:px-4 pb-2 ${expanded ? 'h-[58%]' : 'h-[clamp(160px,35vh,280px)]'}`}
        >
          <div className="flex gap-2 items-center py-2 overflow-x-auto">
            {status === 'text' ? (
              <MessageSquare size={16} className="shrink-0 text-indigo-600" />
            ) : (
              <AudioLines size={16} className="shrink-0 text-emerald-600" />
            )}
            <span role="status" className="mr-auto min-w-20 truncate text-xs font-semibold">
              {status === 'connecting' ? 'Connecting…' : activity}
            </span>
            {(status === 'live' || status === 'text') && (
              <>
                <button
                  className={mini}
                  title="Previous slide"
                  aria-label="Previous slide"
                  onClick={() => {
                    if (!move(-1)) add('This is the first page.');
                  }}
                >
                  ←
                </button>
                <button
                  className={mini}
                  title="Next slide"
                  aria-label="Next slide"
                  onClick={() => {
                    if (!move(1)) add('This is the last available page.');
                  }}
                >
                  →
                </button>
                {status === 'live' && (
                  <>
                    <button className={mini} onClick={() => void ask('board')}>
                      Draw it
                    </button>
                    <button className={mini} onClick={() => void ask('steps')}>
                      Show steps
                    </button>
                  </>
                )}
                <button
                  className={mini}
                  onClick={() => setExpanded(!expanded)}
                  aria-expanded={expanded}
                >
                  {expanded ? 'Collapse' : 'Expand'}
                </button>
              </>
            )}
            {!controls && buttons}
          </div>
          <div
            ref={log}
            role="log"
            aria-label="Live transcript and classroom actions"
            onScroll={(e) => {
              const div = e.currentTarget;
              follow.current = div.scrollHeight - div.scrollTop - div.clientHeight < 48;
            }}
            className="flex-1 min-h-0 overflow-y-auto space-y-2 pb-2 text-sm leading-relaxed select-text"
          >
            {lines.map((line) => (
              <div key={line.id} className="flex items-baseline gap-3">
                <span
                  className={`w-[70px] text-xs font-semibold shrink-0 ${line.who === 'Teacher' ? 'text-indigo-600 dark:text-indigo-300' : line.who === 'You' ? 'text-emerald-700 dark:text-emerald-300' : 'text-slate-500 dark:text-slate-400'}`}
                >
                  {line.who}
                </span>
                <div className="whitespace-pre-wrap [overflow-wrap:anywhere] min-w-0">
                  {line.text || (line.who === 'Teacher' ? '…' : '')}
                  {!!line.steps?.length && (
                    <ol className="list-decimal pl-5">
                      {line.steps.map((step, i) => (
                        <li key={i}>{step}</li>
                      ))}
                    </ol>
                  )}
                </div>
              </div>
            ))}
            {!lines.length && (
              <p className="text-xs text-slate-500">
                {status === 'text'
                  ? 'Ask a question about this page. Your teacher will reply here.'
                  : status === 'connecting'
                    ? 'Allow microphone access to start your lesson.'
                    : 'Ask a question by typing or speaking.'}
              </p>
            )}
          </div>
          {(status === 'live' || status === 'text') && (
            <TeacherComposer onSend={sendMessage} autoFocus={status === 'text'} />
          )}
        </section>
      )}
    </>
  );
}
