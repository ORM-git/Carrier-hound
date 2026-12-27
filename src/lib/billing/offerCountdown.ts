/**
 * The claimed-offer countdown, as the pricing page's timer bar and result sheet show it.
 *
 * The window is ten minutes (owner, 14 Dec 2026: "wohi rakho"), so in practice this always renders the
 * minutes:seconds a short window has always shown. The hours branch stays because the same formatter serves any
 * longer window: above an hour a plain minutes:seconds clock would sit at "60:00" and read as broken, so it
 * shows hours and minutes there. Both the bar's two big numbers and the sheet's one-line sentence come from
 * here so they can never disagree.
 */
export interface OfferCountdown {
  /** Big first number: hours while an hour or more is left, minutes under that. */
  primary: string;
  primaryUnit: "hr" | "min";
  /** Big second number: minutes with hours, seconds under an hour. */
  secondary: string;
  secondaryUnit: "min" | "sec";
  /** One-line text for "Offer expires in ...". */
  text: string;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function offerCountdown(msLeft: number): OfferCountdown {
  const secondsLeft = Number.isFinite(msLeft) ? Math.max(0, Math.floor(msLeft / 1000)) : 0;
  const hours = Math.floor(secondsLeft / 3600);
  const minutes = Math.floor(secondsLeft / 60) % 60;
  const seconds = secondsLeft % 60;
  if (hours >= 1) {
    return {
      primary: String(hours),
      primaryUnit: "hr",
      secondary: pad(minutes),
      secondaryUnit: "min",
      text: `${hours}h ${pad(minutes)}m`,
    };
  }
  return {
    primary: pad(minutes),
    primaryUnit: "min",
    secondary: pad(seconds),
    secondaryUnit: "sec",
    text: `${pad(minutes)}:${pad(seconds)}`,
  };
}
