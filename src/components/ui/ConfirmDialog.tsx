'use client';
import React, {useEffect, useId, useRef} from 'react';

/**
 * Row 249: the destructive controls on these surfaces asked for confirmation through `window.confirm`. A native
 * dialog is not part of the page, so nothing in a session replay shows it opening; it blocks the main thread, so no
 * event is recorded while it is up; and a browser that has been told to suppress dialogs ("prevent this page from
 * creating additional dialogs", or an embedded webview) answers false at once, which makes the control genuinely do
 * nothing. The press was also invisible in analytics, because a native confirm cannot be observed.
 *
 * This is the same single confirmation step, in the page: same words, one confirm, one cancel, Escape to dismiss.
 * Nothing else about the flow changes.
 */
export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Red confirm button for an irreversible action. */
  destructive?: boolean;
  /** Disables both controls while the action runs. */
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testId?: string;
}

export default function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  busy = false,
  onConfirm,
  onCancel,
  testId,
}: ConfirmDialogProps) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const messageId = useId();

  useEffect(() => {
    if (!open) return;
    const focusTimer = setTimeout(() => confirmRef.current?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCancel();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/50 p-4">
      {/*
        The backdrop is a real control, not a div with a click listener. Moving the handler here from the panel
        cleared one a11y violation and created another (jsx-a11y/click-events-have-key-events and
        no-static-element-interactions), so it is a full-bleed button behind the panel: it takes the click, the
        keyboard and the label, and the panel sits above it in the paint order as a later sibling.
      */}
      <button
        type="button"
        aria-label="Dismiss dialog"
        onClick={onCancel}
        data-testid={testId ? `${testId}-backdrop` : undefined}
        className="absolute inset-0 h-full w-full cursor-default"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={messageId}
        data-testid={testId}
        className="relative w-full max-w-md rounded-2xl bg-white p-5 shadow-xl"
      >
        <h2 id={titleId} className="text-base font-bold text-slate-900">
          {title}
        </h2>
        <p id={messageId} className="mt-2 text-sm text-slate-600">
          {message}
        </p>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="min-h-[44px] rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-50"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            disabled={busy}
            data-testid={testId ? `${testId}-confirm` : undefined}
            className={`min-h-[44px] rounded-xl px-4 py-2 text-sm font-bold text-white disabled:opacity-60 ${
              destructive ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'
            }`}
          >
            {busy ? 'Working...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
