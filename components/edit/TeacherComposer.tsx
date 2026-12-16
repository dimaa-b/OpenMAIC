'use client';

import { useEffect, useRef, useState } from 'react';
import { ArrowUp, LoaderCircle } from 'lucide-react';

export function TeacherComposer({
  onSend,
  autoFocus,
}: {
  onSend: (text: string) => Promise<void>;
  autoFocus: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const pending = useRef(false);
  useEffect(() => {
    if (autoFocus) input.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  async function submit() {
    const text = draft.trim();
    if (pending.current || !text) return;
    pending.current = true;
    setError('');
    setSending(true);
    setDraft('');
    input.current?.focus({ preventScroll: true });
    try {
      await onSend(text);
    } catch (err) {
      setDraft((value) => value || text);
      setError(err instanceof Error ? err.message : 'Could not send. Try again.');
    } finally {
      setSending(false);
      pending.current = false;
    }
  }

  return (
    <form
      className="shrink-0 pt-1"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {error && (
        <p className="pb-1 text-xs text-rose-600 dark:text-rose-300" role="alert">
          {error}
        </p>
      )}
      <div className="flex items-end gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-1.5 pl-3.5 focus-within:border-indigo-400 focus-within:ring-2 focus-within:ring-indigo-500/15 dark:border-slate-700 dark:bg-slate-800">
        <textarea
          ref={input}
          rows={1}
          maxLength={2000}
          aria-label="Message Live Teacher"
          placeholder="Ask your teacher about this page…"
          className="min-w-0 flex-1 resize-none bg-transparent py-1.5 text-base leading-5 outline-none placeholder:text-slate-500 sm:text-sm dark:placeholder:text-slate-400 [field-sizing:content] max-h-20"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229
            ) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <button
          type="submit"
          disabled={!draft.trim() || sending}
          title="Send to teacher (Enter)"
          aria-label="Send to teacher"
          className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-indigo-600 text-white transition-colors hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-500 dark:disabled:bg-slate-700 dark:disabled:text-slate-400"
        >
          {sending ? <LoaderCircle className="animate-spin" size={16} /> : <ArrowUp size={18} />}
        </button>
      </div>
    </form>
  );
}
