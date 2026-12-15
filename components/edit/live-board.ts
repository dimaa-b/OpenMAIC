import { z } from 'zod';
import { sceneText } from './live-scene';
import { create } from 'zustand';
import type { Scene, Whiteboard } from '@/lib/types/stage';
import type { Action } from '@/lib/types/action';
import type { StageStore } from '@/lib/api/stage-api';
import { ActionEngine } from '@/lib/action/engine';
import { useCanvasStore } from '@/lib/store/canvas';
import { useStageStore } from '@/lib/store';

const colors = {
  blue: '#2563eb',
  green: '#078467',
  orange: '#e25b13',
  purple: '#7c3aed',
  ink: '#18233c',
};
const coord = z.number().min(0).max(400);
const mark = z.object({
  kind: z.enum(['rectangle', 'triangle', 'circle', 'line', 'arrow', 'text']),
  x: coord,
  y: coord,
  x2: coord,
  y2: coord,
  label: z.string().max(140),
  color: z.enum(['ink', 'blue', 'purple', 'green', 'orange']),
});
const drawing = z.object({
  action: z.enum(['draw', 'open', 'close', 'clear']),
  title: z.string().max(140),
  steps: z.array(z.string().max(350)).max(5),
  marks: z.array(mark).max(24),
});
const slideAction = z.object({
  action: z.enum(['next', 'previous', 'read', 'highlight']),
  phrase: z.string().max(400),
});
type Sheet = { scene: string; whiteboard: Whiteboard; summary: string };
export const useLiveBoard = create<{ sheet: Sheet | null }>(() => ({ sheet: null }));
export function releaseBoard() {
  if (useLiveBoard.getState().sheet) useCanvasStore.getState().setWhiteboardOpen(false);
  useLiveBoard.setState({ sheet: null });
}
function plain(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
export function boardActions(data: z.infer<typeof drawing>) {
  const items: Action[] = [];
  const id = () => `live-${items.length}`;
  function text(
    content: string,
    x: number,
    y: number,
    w: number,
    h: number,
    size: number,
    color = colors.ink,
  ) {
    if (!content) return;
    items.push({
      id: id(),
      elementId: id(),
      type: 'wb_draw_text',
      content: `<p style="font-size:${size}px;line-height:1.25">${plain(content)}</p>`,
      x,
      y,
      width: w,
      height: h,
      fontSize: size,
      color,
    });
  }
  const { title, steps, marks } = data;
  text(title, 40, 26, 920, 66, title.length > 55 ? 24 : 32, colors.blue);
  const width = marks.length ? 425 : 855;
  const stride = Math.min(112, 430 / Math.max(1, steps.length));
  steps.forEach((step, i) => {
    const y = 105 + i * stride;
    text(`${i + 1}.`, 40, y, 38, 36, 23, colors.blue);
    const size = Math.max(
      15,
      Math.min(
        24,
        Math.floor(Math.sqrt((width * (stride - 6)) / (Math.max(1, step.length) * 0.76))),
      ),
    );
    text(step, 82, y, width, stride - 4, size);
  });
  const offset = steps.length ? 548 : 300;
  for (const m of marks) {
    const left = offset + Math.min(m.x, m.x2),
      top = 106 + Math.min(m.y, m.y2);
    const w = Math.max(3, Math.abs(m.x2 - m.x)),
      h = Math.max(3, Math.abs(m.y2 - m.y));
    const color = colors[m.color];
    if (m.kind === 'line' || m.kind === 'arrow') {
      items.push({
        id: id(),
        elementId: id(),
        type: 'wb_draw_line',
        startX: offset + m.x,
        startY: 106 + m.y,
        endX: offset + m.x2,
        endY: 106 + m.y2,
        width: 3,
        color,
        points: ['', m.kind === 'arrow' ? 'arrow' : ''],
      });
    } else if (m.kind !== 'text') {
      items.push({
        id: id(),
        elementId: id(),
        type: 'wb_draw_shape',
        shape: m.kind,
        x: left,
        y: top,
        width: w,
        height: h,
        fillColor: color,
      });
    }
    if (m.label) {
      const isText = m.kind === 'text';
      const labelWidth = Math.min(990 - left, Math.max(28, w));
      text(
        m.label,
        left,
        isText ? top : top + h + 3,
        labelWidth,
        Math.max(30, isText ? h : 36),
        Math.max(13, Math.min(21, Math.floor((labelWidth * 1.65) / m.label.length))),
        isText ? color : colors.ink,
      );
    }
  }
  return items;
}

// Render through the same native whiteboard actions, but isolate live pages
// from both the saved lecture and the independent discussion board.
async function renderSheet(data: z.infer<typeof drawing>, scene: Scene, signal: AbortSignal) {
  const state = useStageStore.getState();
  if (!state.stage) throw Error('No lesson is open.');
  const tmp: ReturnType<StageStore['getState']> = {
    stage: { ...state.stage, whiteboard: [] },
    scenes: [scene],
    currentSceneId: scene.id,
    mode: 'playback',
  };
  const engine = new ActionEngine({
    getState: () => tmp,
    setState: (patch) => Object.assign(tmp, patch),
    subscribe: () => () => {},
  });
  try {
    for (const action of boardActions(data)) {
      signal.throwIfAborted();
      await engine.execute(action, { silent: true, signal });
    }
    const whiteboard = tmp.stage?.whiteboard?.[0];
    if (!whiteboard?.elements.length) throw Error('No material to display.');
    return whiteboard;
  } finally {
    engine.dispose();
  }
}

export function slideWords(content: string) {
  const template = document.createElement('template');
  template.innerHTML = content;
  return (template.content.textContent || '').replace(/\s+/g, ' ').trim();
}
export type ClassroomEvent = {
  type: string;
  id: string;
  slide: string;
  tool: string;
  args: unknown;
  failed?: boolean;
};
export async function executeClassroomTool(
  e: ClassroomEvent,
  scene: Scene,
  signal: AbortSignal,
  move: (direction: number) => boolean,
) {
  const check = () => {
    signal.throwIfAborted();
    if (e.slide !== scene.id || useStageStore.getState().currentSceneId !== scene.id)
      throw Error('The slide changed.');
  };
  check();
  const canvas = useCanvasStore.getState();
  const before = useLiveBoard.getState().sheet;
  if (e.tool === 'classroom_slide') {
    const { action, phrase } = slideAction.parse(e.args);
    if (action === 'read')
      return {
        label: 'Read the current slide',
        result: JSON.stringify({
          title: scene.title,
          text: sceneText(scene),
          board: before?.summary,
        }),
      };
    if (action === 'highlight') {
      if (scene.content.type !== 'slide')
        throw Error('Spotlight requires a slide. Use the board for this activity.');
      const elements = scene.content.canvas.elements.flatMap((el) =>
        el.type === 'text' ? [{ id: el.id, text: slideWords(el.content) }] : [],
      );
      const term = phrase.trim().toLocaleLowerCase();
      const target = term && elements.find((el) => el.text.toLocaleLowerCase().includes(term));
      if (!target) throw Error('That phrase is not visible on this slide.');
      canvas.setWhiteboardOpen(false);
      const engine = new ActionEngine(useStageStore);
      await engine.execute({ type: 'spotlight', elementId: target.id, id: e.id });
      return { label: `Highlighted “${phrase}”` };
    }
    if (!move(action === 'next' ? 1 : -1)) throw Error('No adjacent lesson page.');
    return {
      label: action === 'next' ? 'Advanced to the next page' : 'Returned to the previous page',
    };
  }
  if (e.tool !== 'classroom_board') throw Error('Unsupported classroom action.');
  const data = drawing.parse(e.args);
  if (data.action === 'close') {
    canvas.setWhiteboardOpen(false);
    return { label: 'Closed the whiteboard' };
  }
  if (data.action === 'clear') {
    releaseBoard();
    return { label: 'Cleared the live page' };
  }
  if (data.action === 'open') {
    canvas.setWhiteboardOpen(true);
    return { label: 'Opened the whiteboard' };
  }
  data.steps = data.steps.map((step, index) =>
    step.replace(new RegExp(`^\\s*${index + 1}[.)]\\s+`), ''),
  );
  const whiteboard = await renderSheet(data, scene, signal);
  check();
  const summary = [data.title, ...data.steps].join('\n');
  useLiveBoard.setState({ sheet: { scene: scene.id, whiteboard, summary } });
  canvas.setWhiteboardOpen(true);
  return {
    label: data.title || 'Drew on the whiteboard',
    steps: data.steps,
    result: `Whiteboard displayed. ${summary}`,
  };
}
