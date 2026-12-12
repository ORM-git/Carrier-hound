import { getJobRemoteEligibility } from "./service";

/**
 * Remote filter ordering (owner's spec, 11 Dec): one single list, not two sections. With the Remote filter on, rows
 * with confirmed remote data come first and rows whose remote information is unknown follow below them once the
 * confirmed ones run out.
 *
 * This is ordering, not filtering: nothing is hidden, and the partition is stable, so whatever ranking produced the
 * list survives intact inside each group. A row is "confirmed" when the remote scope or eligibility says worldwide
 * or names a country; "unknown" is a row that is remote but whose scope was never stated - which is the only case
 * this can move, because a remote-filtered list has already excluded on-site rows.
 */
type RemoteOrderable = {
  remote?: boolean;
  remoteScope?: string;
  remoteEligibility?: string;
  remote_scope?: string;
  remote_eligibility?: string;
  location?: string;
};

export function hasConfirmedRemoteData(job: RemoteOrderable): boolean {
  const eligibility = getJobRemoteEligibility(job);
  return eligibility === "worldwide" || eligibility === "country_restricted";
}

/** Confirmed-remote rows first, unknown-remote rows after them. Stable; returns the input when there is nothing to move. */
export function sortRemoteConfirmedFirst<T extends RemoteOrderable>(jobs: T[]): T[] {
  const confirmed: T[] = [];
  const unknown: T[] = [];
  for (const job of jobs) (hasConfirmedRemoteData(job) ? confirmed : unknown).push(job);
  return unknown.length === 0 ? jobs : [...confirmed, ...unknown];
}
