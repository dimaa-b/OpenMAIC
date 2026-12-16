// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { lessonText } from '@/components/edit/live-scene';
import { LiveTeacher } from '@/components/edit/LiveTeacher';
import { executeClassroomTool, releaseBoard, useLiveBoard } from '@/components/edit/live-board';
import { useStageStore } from '@/lib/store/stage';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Scene, Stage } from '@/lib/types/stage';
async function typeQuestion(box: HTMLTextAreaElement, question: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      box,
      question,
    );
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function pressEnter(box: HTMLTextAreaElement, options: KeyboardEventInit = {}) {
  await act(async () => {
    box.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }),
    );
  });
}
const scene = {
  id: 'one',
  title: 'Corners',
  actions: [],
  type: 'slide',
  content: {
    type: 'slide',
    canvas: { elements: [{ type: 'text', id: 'box', content: '<p>Triangles</p>' }] },
  },
} as unknown as Scene;
const stage = { id: 'classroom', whiteboard: [{ id: 'saved', elements: [] }] } as unknown as Stage;
const draw = {
  id: 'job',
  slide: scene.id,
  type: 'tool',
  tool: 'classroom_board',
  args: {
    action: 'draw',
    title: 'Count the corners',
    steps: ['Count each once.', 'Three vertices.'],
    marks: [{ kind: 'triangle', color: 'blue', x: 25, y: 30, x2: 200, y2: 180, label: 'Triangle' }],
  },
};
const activity = {
  ...scene,
  id: 'interactive',
  type: 'interactive',
  title: 'Ticket Draws Without Replacement',
  content: {
    type: 'interactive',
    html: '<html><head><style>hiddenStyle</style></head><body><h2>Draw a ticket</h2><p>Five red and three blue</p><script>hiddenCode()</script><div hidden>hiddenAnswer</div></body></html>',
  },
  actions: [{ id: 'start', type: 'speech', text: 'Count the remaining tickets.' }],
} as Scene;
const quiz = {
  ...scene,
  id: 'quiz',
  type: 'quiz',
  content: {
    type: 'quiz',
    questions: [
      {
        id: 'q',
        type: 'single',
        question: 'Which is more likely?',
        options: [
          { value: 'a', label: 'Red' },
          { value: 'b', label: 'Blue' },
        ],
        answer: ['secretKey'],
        analysis: 'hiddenSolution',
      },
    ],
  },
} as Scene;
it('provides exercise context without sending scripts, hidden text or quiz answer keys', () => {
  const prompt = lessonText(activity, 'Math', 1);
  expect(prompt).toContain('Five red and three blue');
  expect(prompt).toContain('Count the remaining tickets.');
  expect(prompt).not.toContain('hidden');
  const questions = lessonText(quiz, 'Math', 0);
  expect(questions).toContain('Which is more likely?');
  expect(questions).toContain('Red');
  expect(questions).not.toMatch(/secretKey|hiddenSolution/);
});
afterEach(() => {
  releaseBoard();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});
it('uses the native board without overwriting the course and rejects late or unrelated commands', async () => {
  useStageStore.setState({ stage, currentSceneId: scene.id, scenes: [scene] });
  const controller = new AbortController();
  const move = vi.fn(() => true);
  const run = (event: Parameters<typeof executeClassroomTool>[0]) =>
    executeClassroomTool(event, scene, controller.signal, move);
  await run(draw);
  expect(useLiveBoard.getState().sheet?.whiteboard.elements.some((e) => e.type === 'shape')).toBe(
    true,
  );
  expect(useCanvasStore.getState().whiteboardOpen).toBe(true);
  expect(useStageStore.getState().stage?.whiteboard).toEqual(stage.whiteboard);
  await run({
    ...draw,
    tool: 'classroom_slide',
    args: { action: 'highlight', phrase: 'triangles' },
  });
  expect(useCanvasStore.getState().spotlightElementId).toBe('box');
  await expect(run({ ...draw, tool: 'other' })).rejects.toThrow();
  await expect(run({ ...draw, slide: 'old' })).rejects.toThrow();
  expect(move).not.toHaveBeenCalled();
});
it('keeps the microphone active through interrupted speech, delegation and a confirmed drawing', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useStageStore.setState({ stage, currentSceneId: scene.id, scenes: [scene] });
  const track = { enabled: true, stop: vi.fn() };
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getUserMedia: async () => ({ getAudioTracks: () => [track], getTracks: () => [track] }),
    },
  });
  vi.stubGlobal(
    'Audio',
    class {
      pause() {}
    },
  );
  const events = { onmessage: (_e: { data: string }) => {} };
  const message = (payload: object) => events.onmessage({ data: JSON.stringify(payload) });
  vi.stubGlobal(
    'RTCPeerConnection',
    class {
      iceGatheringState = 'complete';
      localDescription = { sdp: 'offer' };
      addTrack() {}
      close() {}
      createDataChannel() {
        return events;
      }
      async createOffer() {}
      async setLocalDescription() {}
      async setRemoteDescription() {
        message({ type: 'session.started' });
      }
    },
  );
  let deliver: (payload: Response) => void = () => {};
  const messages: object[] = [];
  const received: object[] = [];
  const taught: { scene: string; lesson: string }[] = [];
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    if (url.endsWith('/events'))
      return new Promise<Response>((resolve) => {
        deliver = resolve;
      });
    if (url.endsWith('/message')) messages.push(JSON.parse(String(opts.body)));
    if (url.endsWith('/teach')) taught.push(JSON.parse(String(opts.body)));
    if (url.endsWith('/result')) received.push(JSON.parse(String(opts.body)));
    return Response.json({ ticket: 'ticket', sdp: 'answer', token: 'token' });
  });
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  const onActiveChange = vi.fn();
  async function show(page: Scene) {
    useStageStore.setState({ stage, currentSceneId: page.id, scenes: [scene, activity, quiz] });
    await act(async () =>
      root.render(
        createElement(LiveTeacher, {
          scene: page,
          course: 'Math',
          actionIndex: 0,
          playing: false,
          blocked: false,
          pauseLecture: vi.fn(),
          onActiveChange,
          controls: null,
          move: () => false,
        }),
      ),
    );
  }
  await show(scene);
  await act(async () => mount.querySelector('button')!.click());
  await act(async () => {
    message({ type: 'turn.created', turn: { id: 'a', role: 'assistant', transcript: 'First' } });
    message({ type: 'turn.delta', turn_id: 'a', delta: ' count' });
    message({ type: 'turn.created', turn: { id: 'b', role: 'user', transcript: 'Draw it' } });
    message({ type: 'delegation.created' });
    deliver(Response.json({ cursor: 2, events: [{ type: 'working' }, draw] }));
  });
  expect(mount.textContent).toContain('First count');
  expect(mount.textContent).toContain('Draw it');
  expect(mount.textContent).toContain('Three vertices.');
  expect(received).toMatchObject([{ id: 'job', success: true }]);
  await show(activity);
  await act(async () =>
    mount.querySelector<HTMLButtonElement>('[aria-label="Mute microphone"]')!.click(),
  );
  const box = mount.querySelector('textarea')!;
  await typeQuestion(box, 'How many blue tickets?');
  await pressEnter(box);
  expect(messages).toEqual([
    { token: 'token', text: 'How many blue tickets?', scene: 'interactive' },
  ]);
  expect(track.enabled).toBe(false);
  expect(mount.textContent).toContain('How many blue tickets?');
  await act(async () => {
    message({
      type: 'turn.done',
      turn: { id: 'typed', role: 'user', transcript: 'How many blue tickets?' },
    });
    message({
      type: 'turn.done',
      turn: { id: 'reply', role: 'assistant', transcript: 'There are three blue tickets.' },
    });
  });
  expect(mount.textContent?.split('How many blue tickets?')).toHaveLength(2);
  expect(mount.textContent).toContain('There are three blue tickets.');
  await show(quiz);
  await show(scene);
  expect(taught.map((entry) => entry.scene)).toEqual(['one', 'interactive', 'quiz', 'one']);
  expect(taught[1].lesson).toContain('Five red and three blue');
  expect(taught[2].lesson).toContain('Which is more likely?');
  expect(mount.textContent).toContain('First count');
  expect(onActiveChange).toHaveBeenLastCalledWith(true);
  expect(track.stop).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  expect(track.stop).toHaveBeenCalledTimes(1);
});

it('allows silent questions and follow-ups across pages without a microphone, and restores a failed draft', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mic = vi.fn();
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: mic } });
  const pause = vi.fn();
  const requests: { lesson: string; text: string; history: object[] }[] = [];
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    expect(url).toBe('/api/live-teacher/text');
    requests.push(JSON.parse(String(opts.body)));
    if (requests.length === 3) return new Response(null, { status: 502 });
    return new Response(
      requests.length === 1 ? 'A triangle has three corners.' : 'The tickets are red and blue.',
    );
  });
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  const render = (page: Scene) =>
    act(async () =>
      root.render(
        createElement(LiveTeacher, {
          scene: page,
          course: 'Math',
          actionIndex: 0,
          playing: false,
          blocked: false,
          pauseLecture: pause,
          controls: null,
          onActiveChange: vi.fn(),
          move: () => false,
        }),
      ),
    );
  await render(scene);
  await act(async () =>
    mount.querySelector<HTMLButtonElement>('[aria-label="Text Live Teacher"]')!.click(),
  );
  const box = mount.querySelector('textarea')!;
  expect(document.activeElement).toBe(box);
  await typeQuestion(box, 'How many corners?');
  await pressEnter(box, { shiftKey: true });
  await pressEnter(box, { isComposing: true });
  expect(requests).toHaveLength(0);
  await pressEnter(box);
  expect(mount.textContent).toContain('three corners');
  expect(requests[0].lesson).toContain('Triangles');
  await render(activity);
  await typeQuestion(box, 'What colors do we have now?');
  await act(async () =>
    mount.querySelector<HTMLButtonElement>('[aria-label="Send to teacher"]')!.click(),
  );
  expect(requests[1].lesson).toContain('Five red and three blue');
  expect(requests[1].history).toEqual([
    { role: 'user', content: 'How many corners?' },
    { role: 'assistant', content: 'A triangle has three corners.' },
  ]);
  expect(mount.textContent).toContain('red and blue');
  await typeQuestion(box, 'Try another example');
  await pressEnter(box);
  expect(box.value).toBe('Try another example');
  expect(mount.querySelector('[role="alert"]')).toBeTruthy();
  expect(pause).toHaveBeenCalledTimes(1);
  expect(mic).not.toHaveBeenCalled();
  await act(async () =>
    mount.querySelector<HTMLButtonElement>('[aria-label="End teacher chat"]')!.click(),
  );
  expect(mount.querySelector('textarea')).toBeNull();
  await act(async () => root.unmount());
});
