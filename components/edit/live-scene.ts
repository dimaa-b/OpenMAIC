import type { Scene } from '@/lib/types/stage';

// Read only text from an inert copy of the lesson. Interactive activities are
// sandboxed documents; never execute the widget, fetch its URL or send its code.
function contentText(html: string): string {
  if (!html || html.length > 2_000_000) return '';
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content
    .querySelectorAll(
      'script,style,template,noscript,iframe,object,embed,svg,canvas,title,head,[hidden],[aria-hidden="true"]',
    )
    .forEach((el) => el.remove());
  template.content
    .querySelectorAll('p,br,li,button,div,section,td,h1,h2,h3,h4')
    .forEach((el) => el.after(' '));
  return (template.content.textContent ?? '').replace(/\s+/g, ' ').trim();
}

// Shared by the initial teaching cue and the read-page tool.
export function sceneText(scene: Scene): string {
  const { content } = scene;
  switch (content.type) {
    case 'slide':
      return content.canvas.elements
        .flatMap((el) => (el.type === 'text' ? [contentText(el.content)] : []))
        .join(' ')
        .slice(0, 2400);
    case 'interactive':
      return [
        'Interactive exercise. Explain how to try it. Ask the learner what they selected when that matters.',
        contentText(content.html ?? ''),
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, 2400);
    case 'quiz':
      return [
        'Quiz. Give a hint first and let the learner try it.',
        ...content.questions.map((q) =>
          [q.question, ...(q.options ?? []).map((option) => option.label)]
            .map(contentText)
            .join(' · '),
        ),
      ]
        .join('\n')
        .slice(0, 2400);
    case 'pbl':
      return ['Project exercise.', content.projectV2?.title, content.projectV2?.description]
        .filter(Boolean)
        .join('\n')
        .slice(0, 2400);
  }
}

export function lessonText(scene: Scene, course: string, actionIndex: number) {
  const actions = scene.actions ?? [];
  const remaining = actions
    .slice(actionIndex)
    .flatMap((a) => (a.type === 'speech' ? [a.text] : []));
  const notes = remaining.length
    ? remaining
    : actions.flatMap((a) => (a.type === 'speech' ? [a.text] : []));
  return (
    [
      course.slice(0, 200),
      scene.title?.slice(0, 300),
      sceneText(scene),
      notes.length ? 'Lesson notes: ' + notes.join(' ').slice(0, 5500) : '',
    ]
      .filter(Boolean)
      .join('\n') || 'Ask the student what they want to explore on this page.'
  );
}
