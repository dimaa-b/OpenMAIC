// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { LiveTeacher } from '@/components/edit/LiveTeacher';
import { executeClassroomTool, releaseBoard, useLiveBoard } from '@/components/edit/live-board';
import { useStageStore } from '@/lib/store/stage';
import { useCanvasStore } from '@/lib/store/canvas';
import type { Scene, Stage } from '@/lib/types/stage';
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
  const received: object[] = [];
  vi.stubGlobal('fetch', async (url: string, opts: RequestInit) => {
    if (url.endsWith('/events'))
      return new Promise<Response>((resolve) => {
        deliver = resolve;
      });
    if (url.endsWith('/result')) received.push(JSON.parse(String(opts.body)));
    return Response.json({ ticket: 'ticket', sdp: 'answer', token: 'token' });
  });
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  await act(async () =>
    root.render(
      createElement(LiveTeacher, {
        scene,
        course: 'Math',
        actionIndex: 0,
        playing: false,
        blocked: false,
        pauseLecture: vi.fn(),
        onActiveChange: vi.fn(),
        controls: null,
        move: () => false,
      }),
    ),
  );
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
  expect(track.stop).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  expect(track.stop).toHaveBeenCalledTimes(1);
});
