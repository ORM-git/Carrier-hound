/**
 * Start the radar's 3D work while the entitlement read is in flight.
 *
 * Measured on production (11 Dec, cold edge, server-side Chrome) before this change: the route pulls 53 JS
 * files / 3.4 MB and 1.2 MB of map textures, and the chain was four deep and fully serial - auth, then pro
 * status, then the three.js chunk (357 KB, the largest script on the route), then the textures once the
 * component had mounted. The chunk ended at 3.7 s and the last route chunk at 6.1 s, and the texture requests
 * only started at ~4.0 s. What the owner saw, "INITIALIZING 3D GLOBE RADAR...", was the dynamic-import
 * placeholder waiting on that chain.
 *
 * Both calls below only warm caches. Mounting is still gated on the access check, so this changes no state
 * and no pixels. They run after the auth answer arrives and before the pro read resolves, and only when the
 * session cache already says Pro: the returning Pro visitor - the one who reloads this page - gets the overlap,
 * while a Free visitor (the majority of signed-in traffic) and a signed-out visitor download neither the chunk
 * nor the texture. With no cached answer the page takes the serial path it always had.
 */

/** The default map style's texture, warmed alongside the chunk so the two arrive in parallel. */
export const PREWARM_TEXTURE = "/globe/earth-radar-boundaries.webp";

/** Requests the 3D chunk. The component still mounts only for a confirmed Pro session. */
export function prewarmGlobeChunk(): Promise<unknown> {
  return import("@/components/JobRadarGlobe");
}

/** Starts the default texture download; a no-op where there is no DOM (tests, SSR). */
export function prewarmGlobeTexture(): void {
  if (typeof Image === "undefined") return;
  const img = new Image();
  img.decoding = "async";
  img.src = PREWARM_TEXTURE;
}
