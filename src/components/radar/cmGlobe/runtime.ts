/**
 * Runtime for the ported Career Monke Job Globe.
 *
 * This is the prototype's own drawing and interaction code, ported to a mount/unmount function and
 * fed real data. It is deliberately thin at this stage: the globe scene, pins, labels, fly-to and
 * the drawer are being brought across from the prototype in the next pass, and everything they show
 * comes from the two real endpoints below. Nothing here invents a number.
 *
 * Data contract (all real, no mock):
 *   /api/radar       -> cities[] {id,name,countryCode,totalCount,verifiedCount,coordinates}, header
 *   /api/radar/jobs  -> jobs[] for one city, masked per viewer, hasNextPage
 */

export interface GlobeCity {
  id: string;
  name: string;
  countryCode: string;
  totalCount: number;
  verifiedCount: number;
  coordinates: [number, number];
}

export interface GlobeData {
  cities: GlobeCity[];
  totalActive: number;
  totalVerified: number;
  dataAsOf: string | null;
}

export interface GlobeHandle {
  (): void;
}

/** Loads the real aggregate. Throws on failure so the caller can show a state, never a zero. */
export async function loadGlobeData(): Promise<GlobeData> {
  const res = await fetch("/api/radar", { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Radar data unavailable (${res.status})`);
  const payload = await res.json();
  const cities: GlobeCity[] = (payload?.cities || []).map((c: any) => ({
    id: c.id,
    name: c.name,
    countryCode: c.countryCode,
    totalCount: Number(c.totalCount) || 0,
    verifiedCount: Number(c.verifiedCount) || 0,
    coordinates: c.coordinates,
  }));
  return {
    cities,
    totalActive: Number(payload?.header?.totalActive) || 0,
    totalVerified: Number(payload?.header?.totalVerified) || 0,
    dataAsOf: payload?.header?.dataAsOf ?? null,
  };
}

export async function mountCmGlobe(root: HTMLElement): Promise<GlobeHandle> {
  const data = await loadGlobeData();
  // The scene port lands next; until then the mounted markup carries the design's own empty state
  // rather than a number we cannot back.
  const total = root.querySelector<HTMLElement>("#total");
  if (total && data.totalActive > 0) {
    total.textContent = data.totalActive.toLocaleString("en-US");
  }
  return () => {};
}
