/**
 * Whether the write payload carries posted_at at all.
 *
 * A job whose source publishes no posting date (comeet today) is flagged posted_at_from_first_seen:
 * its best available date is the row's own first_seen_at, which the database sets on insert. Sending
 * an explicit null would bypass the column's DEFAULT now() and sink the job to the bottom of a feed
 * ordered by posted_at; sending a clock value from here would make an application-invented timestamp
 * look like a fact the source gave us, and on update it would overwrite the stored date every run.
 *
 * So the key is omitted, and the same INSERT statement that defaults first_seen_at defaults
 * posted_at to the same instant. On update the key's absence leaves the stored value alone.
 */
export interface PostedAtWriteInput {
  /** Already normalised by the caller. */
  postedAt: string | null | undefined;
  fromFirstSeen: boolean | undefined;
}

export function postedAtWriteColumns({ postedAt, fromFirstSeen }: PostedAtWriteInput): { posted_at?: string | null } {
  if (fromFirstSeen === true && postedAt == null) return {};
  return { posted_at: postedAt ?? null };
}
