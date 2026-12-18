/**
 * A sentence that has to survive a document replace.
 *
 * The terminal exits replace the document (hardNavigate), which is what makes them reliable - and which also kills
 * anything the page was showing, including a toast. Account deletion is the case that matters: the reader is told
 * "We couldn't confirm the deletion. If your account is gone, signing in again will say so." and then the page is
 * replaced, so the sentence died with it and the reader landed on / signed out, told nothing (review, 18 Dec 2026).
 *
 * sessionStorage is the right carrier: it survives a same-tab document replace, it does not put a sentence about
 * someone's account into a URL they might share, and it dies with the tab.
 */
const FLASH_KEY = "cm_flash_message";

function store(): Storage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.sessionStorage;
  } catch {
    return null; // private mode or storage disabled: the message is a nicety, never a dependency
  }
}

/** Queue one sentence for the next page load in this tab. */
export function setFlashMessage(text: string): void {
  const s = store();
  if (!s || !text) return;
  try {
    s.setItem(FLASH_KEY, text);
  } catch {
    // fail-open: losing the sentence must never block the exit it is queued before
  }
}

/** Read the sentence once and clear it, so a refresh does not repeat it. */
export function consumeFlashMessage(): string | null {
  const s = store();
  if (!s) return null;
  let text: string | null = null;
  try {
    text = s.getItem(FLASH_KEY);
    if (text) s.removeItem(FLASH_KEY);
  } catch {
    return null;
  }
  return text && text.trim() ? text : null;
}
