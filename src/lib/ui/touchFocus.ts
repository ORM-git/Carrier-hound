/**
 * Owner rule (7 Dec): on a phone nothing may focus a search box on its own. Focusing a text input opens the
 * keyboard and, on iOS, can zoom the page; the user should only get that by tapping the box.
 *
 * isTouchPrimary() is true when the main pointer is coarse (phones and tablets). Where matchMedia does not
 * exist (jsdom, old browsers) it is false, so desktop and keyboard behavior is unchanged.
 */
export function isTouchPrimary(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  } catch {
    return false;
  }
}

/**
 * Focus the search input on desktop. On a touch device, keep focus inside the dialog instead (fallback element,
 * for screen readers and the focus trap) and leave the keyboard closed.
 */
export function focusSearchUnlessTouch(input: HTMLElement | null | undefined, fallback?: HTMLElement | null): void {
  if (isTouchPrimary()) {
    fallback?.focus?.();
    return;
  }
  input?.focus();
}
