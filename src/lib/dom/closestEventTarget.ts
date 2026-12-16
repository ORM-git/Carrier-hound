/**
 * Reading `closest` off an event target.
 *
 * `event.target` is not always an Element. A keydown or click dispatched on the document - nothing focused, which
 * is the state a page is in until the reader clicks something - arrives with `target === document`, and document
 * has no `closest`. Reading it unguarded threw an unhandled TypeError on the jobs page for two real readers over
 * two weeks (Sentry CAREERMONKE-7, "t.closest is not a function", handler on an EventTarget, mechanism
 * auto.browser.browserapierrors.addEventListener). The cast that hid it was `as HTMLElement | null`, which
 * asserts a runtime type instead of asking for it.
 *
 * Ask the object whether it has the method; never trust the cast. components/radar/cmGlobe/runtime.ts already
 * did this for one read (`e.target.closest && ...`) and missed the read three lines below it.
 */
const TEXT_FIELD_SELECTOR = "input,textarea,select,[contenteditable=true]";

/** The nearest ancestor of `target` matching `selector`, or null when the target cannot be searched at all. */
export function closestEventTarget(target: unknown, selector: string): Element | null {
  const candidate = target as { closest?: unknown } | null | undefined;
  if (!candidate || typeof candidate.closest !== "function") return null;
  return (candidate.closest as (s: string) => Element | null)(selector);
}

/** Whether a keyboard event's target is a field the reader is typing into. */
export function isTextFieldEventTarget(target: unknown): boolean {
  return Boolean(closestEventTarget(target, TEXT_FIELD_SELECTOR));
}
