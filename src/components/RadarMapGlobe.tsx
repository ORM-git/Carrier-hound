"use client";

import { useEffect, useRef, useState } from "react";
import type mapboxgl from "mapbox-gl";

type RadarCity = { id: string; name: string; coordinates: [number, number]; totalCount: number };

const TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;
// Must match the mapbox-gl devDependency (used for types only).
const MAPBOX_CDN = "https://api.mapbox.com/mapbox-gl-js/v3.37.0/mapbox-gl";

// Mapbox GL is ~1.9 MB, over the 421 KB per-chunk budget, so load it from Mapbox's CDN only on /radar.
let mapboxLoad: Promise<typeof mapboxgl> | null = null;
function loadMapbox(): Promise<typeof mapboxgl> {
  mapboxLoad ??= new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = `${MAPBOX_CDN}.css`;
    document.head.appendChild(css);
    const script = document.createElement("script");
    script.src = `${MAPBOX_CDN}.js`;
    script.async = true;
    script.onload = () => resolve((window as unknown as { mapboxgl: typeof mapboxgl }).mapboxgl);
    script.onerror = () => {
      mapboxLoad = null;
      script.remove();
      reject(new Error("mapbox-gl failed to load"));
    };
    document.head.appendChild(script);
  });
  return mapboxLoad;
}

// Light Mapbox globe in a starry sky, with city job counts clustered into bubbles.
export default function RadarMapGlobe() {
  const el = useRef<HTMLDivElement>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const spinning = useRef(true);
  const [error, setError] = useState<string | null>(
    TOKEN ? null : "Map unavailable: NEXT_PUBLIC_MAPBOX_TOKEN is not set."
  );
  const [stats, setStats] = useState<{ total: number; cities: RadarCity[] } | null>(null);

  useEffect(() => {
    if (!TOKEN || !el.current) return;
    const container = el.current;
    const ctrl = new AbortController();
    loadMapbox()
      .then((gl) => !ctrl.signal.aborted && init(gl))
      .catch(() => !ctrl.signal.aborted && setError("Couldn't load the map."));

    function init(gl: typeof mapboxgl) {
      gl.accessToken = TOKEN as string;
      const map = new gl.Map({
        container,
        style: "mapbox://styles/mapbox/light-v11",
        projection: "globe",
        center: [78, 22],
        zoom: 1.2,
      });
      mapRef.current = map;
      map.addControl(new gl.NavigationControl({ showCompass: false }), "bottom-right");

      // Slow spin until the user touches the globe; off for reduced-motion users.
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) spinning.current = false;
      const spin = () => {
        if (!spinning.current || map.getZoom() > 3) return;
        const c = map.getCenter();
        map.easeTo({ center: [c.lng - 4, c.lat], duration: 1000, easing: (t) => t });
      };
      const stop = () => (spinning.current = false);
      map.on("mousedown", stop);
      map.on("touchstart", stop);
      map.on("wheel", stop);
      map.on("moveend", spin);

      map.on("style.load", () => {
        // Brand palette from src/styles/tokens.css: blue #2563EB, navy #090E34.
        map.setFog({
          color: "rgb(219, 234, 254)",
          "high-color": "rgb(37, 99, 235)",
          "space-color": "rgb(9, 14, 52)",
          "star-intensity": 0.6,
          "horizon-blend": 0.06,
        });
        if (map.getLayer("water")) map.setPaintProperty("water", "fill-color", "#BFDBFE");
      });

      map.on("load", async () => {
        try {
          const res = await fetch("/api/radar", { signal: ctrl.signal });
          if (!res.ok) throw new Error(`radar ${res.status}`);
          const { cities = [], header } = (await res.json()) as {
            cities?: RadarCity[];
            header?: { totalActive?: number };
          };
          setStats({
            total: header?.totalActive ?? cities.reduce((n, c) => n + c.totalCount, 0),
            cities: [...cities].sort((a, b) => b.totalCount - a.totalCount),
          });
          spin();
          map.addSource("cities", {
            type: "geojson",
            cluster: true,
            clusterRadius: 80,
            clusterProperties: { jobs: ["+", ["get", "jobs"]] },
            data: {
              type: "FeatureCollection",
              features: cities.map((c) => ({
                type: "Feature",
                geometry: { type: "Point", coordinates: c.coordinates },
                properties: { jobs: c.totalCount, name: c.name },
              })),
            },
          });
          const big = [">=", ["get", "jobs"], 10];
          const radius: mapboxgl.ExpressionSpecification = [
            "step",
            ["get", "jobs"],
            13,
            10,
            20,
            100,
            26,
            1000,
            32,
          ];
          map.addLayer({
            id: "bubble-glow",
            type: "circle",
            source: "cities",
            paint: {
              "circle-color": "#2563EB",
              "circle-opacity": 0.25,
              "circle-blur": 0.6,
              "circle-radius": ["+", radius, 10],
            },
          });
          map.addLayer({
            id: "bubbles",
            type: "circle",
            source: "cities",
            paint: {
              "circle-color": [
                "step",
                ["get", "jobs"],
                "#ffffff",
                10,
                "#3B82F6",
                100,
                "#2563EB",
                1000,
                "#1E40AF",
              ],
              "circle-radius": radius,
              "circle-stroke-width": 2,
              "circle-stroke-color": ["case", big, "#ffffff", "#2563EB"],
            },
          });
          map.addLayer({
            id: "bubble-labels",
            type: "symbol",
            source: "cities",
            layout: {
              "text-field": [
                "case",
                big,
                ["concat", ["to-string", ["get", "jobs"]], "\nJOBS"],
                ["to-string", ["get", "jobs"]],
              ],
              "text-font": ["DIN Pro Bold", "Arial Unicode MS Bold"],
              "text-size": ["case", big, 11, 11],
              "text-allow-overlap": true,
            },
            paint: { "text-color": ["case", big, "#ffffff", "#1E40AF"] },
          });
          // Click a cluster to zoom into it.
          map.on("click", "bubbles", (e) => {
            const f = e.features?.[0];
            const id = f?.properties?.cluster_id;
            if (id == null || f?.geometry.type !== "Point") return;
            const center = f.geometry.coordinates as [number, number];
            (map.getSource("cities") as mapboxgl.GeoJSONSource).getClusterExpansionZoom(
              id,
              (err, zoom) => {
                if (!err && zoom != null) map.easeTo({ center, zoom });
              }
            );
          });
          map.on("mouseenter", "bubbles", () => (map.getCanvas().style.cursor = "pointer"));
          map.on("mouseleave", "bubbles", () => (map.getCanvas().style.cursor = ""));
        } catch {
          if (!ctrl.signal.aborted) setError("Couldn't load radar data.");
        }
      });
    }

    return () => {
      ctrl.abort();
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  const flyTo = (c: RadarCity) => {
    spinning.current = false;
    mapRef.current?.flyTo({ center: c.coordinates, zoom: 5 });
  };
  const panel =
    "rounded-2xl border border-white/10 bg-[#090E34]/70 backdrop-blur-md text-white shadow-lg shadow-blue-900/30";

  return (
    <div className="relative w-full h-[calc(100vh-56px)] min-h-[540px] bg-[#090E34] overflow-hidden">
      <div ref={el} className="absolute inset-0" aria-label="Job radar globe" role="region" />
      {/* Brand aura around the globe + darker edges; decorative only. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 50% 50%, transparent 38%, rgba(37,99,235,0.22) 58%, rgba(9,14,52,0.9) 100%)",
        }}
      />

      {stats && (
        <>
          <div className={`absolute top-4 left-4 px-5 py-4 ${panel}`}>
            <p className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-widest text-blue-300">
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-safe:animate-ping" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-400" />
              </span>
              Job Radar · Live
            </p>
            <p className="mt-1 text-3xl font-bold tabular-nums">{stats.total.toLocaleString()}</p>
            <p className="text-xs text-slate-300">open jobs across {stats.cities.length} cities</p>
          </div>

          <div className={`absolute top-4 right-4 hidden md:block w-60 p-4 ${panel}`}>
            <p className="mb-2 text-[11px] font-semibold uppercase tracking-widest text-blue-300">
              Top cities
            </p>
            <ol className="space-y-1">
              {stats.cities.slice(0, 6).map((c, i) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => flyTo(c)}
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
                  >
                    <span className="w-4 text-xs text-slate-400 tabular-nums">{i + 1}</span>
                    <span className="flex-1 truncate">{c.name}</span>
                    <span className="rounded-full bg-blue-600/80 px-2 py-0.5 text-xs font-semibold tabular-nums">
                      {c.totalCount.toLocaleString()}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </div>

          <div className={`absolute bottom-4 left-4 px-4 py-3 ${panel}`}>
            <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-widest text-blue-300">
              Jobs per area
            </p>
            <ul className="flex items-center gap-3 text-xs text-slate-200">
              {[
                ["#ffffff", "1–9"],
                ["#3B82F6", "10+"],
                ["#2563EB", "100+"],
                ["#1E40AF", "1k+"],
              ].map(([color, label]) => (
                <li key={label} className="flex items-center gap-1.5">
                  <span
                    className="h-3 w-3 rounded-full border border-white/60"
                    style={{ background: color }}
                  />
                  {label}
                </li>
              ))}
            </ul>
          </div>
        </>
      )}

      {error && (
        <p
          role="alert"
          className="absolute inset-0 flex items-center justify-center text-sm text-slate-300"
        >
          {error}
        </p>
      )}
    </div>
  );
}
