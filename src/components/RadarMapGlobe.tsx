"use client";

import { useEffect, useRef, useState } from "react";
import mapboxgl from "mapbox-gl";
import "mapbox-gl/dist/mapbox-gl.css";

type RadarCity = { id: string; name: string; coordinates: [number, number]; totalCount: number };

const TOKEN = process.env.NEXT_PUBLIC_MAPBOX_TOKEN;

// Light Mapbox globe in a starry sky, with city job counts clustered into bubbles.
export default function RadarMapGlobe() {
  const el = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(TOKEN ? null : "Map unavailable: NEXT_PUBLIC_MAPBOX_TOKEN is not set.");

  useEffect(() => {
    if (!TOKEN || !el.current) return;
    mapboxgl.accessToken = TOKEN;
    const map = new mapboxgl.Map({
      container: el.current,
      style: "mapbox://styles/mapbox/light-v11",
      projection: "globe",
      center: [78, 22],
      zoom: 1.2,
    });
    map.addControl(new mapboxgl.NavigationControl({ showCompass: false }), "top-right");
    const ctrl = new AbortController();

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
        const { cities = [] } = (await res.json()) as { cities?: RadarCity[] };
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
        const radius: mapboxgl.ExpressionSpecification = ["step", ["get", "jobs"], 13, 10, 20, 100, 26, 1000, 32];
        map.addLayer({
          id: "bubble-glow",
          type: "circle",
          source: "cities",
          paint: { "circle-color": "#2563EB", "circle-opacity": 0.25, "circle-blur": 0.6, "circle-radius": ["+", radius, 10] },
        });
        map.addLayer({
          id: "bubbles",
          type: "circle",
          source: "cities",
          paint: {
            "circle-color": ["step", ["get", "jobs"], "#ffffff", 10, "#3B82F6", 100, "#2563EB", 1000, "#1E40AF"],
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
            "text-field": ["case", big, ["concat", ["to-string", ["get", "jobs"]], "\nJOBS"], ["to-string", ["get", "jobs"]]],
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
          (map.getSource("cities") as mapboxgl.GeoJSONSource).getClusterExpansionZoom(id, (err, zoom) => {
            if (!err && zoom != null) map.easeTo({ center, zoom });
          });
        });
        map.on("mouseenter", "bubbles", () => (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", "bubbles", () => (map.getCanvas().style.cursor = ""));
      } catch {
        if (!ctrl.signal.aborted) setError("Couldn't load radar data.");
      }
    });

    return () => {
      ctrl.abort();
      map.remove();
    };
  }, []);

  return (
    <div className="relative w-full h-[calc(100vh-56px)] min-h-[540px] bg-[#090E34]">
      <div ref={el} className="absolute inset-0" aria-label="Job radar globe" role="region" />
      {error && (
        <p role="alert" className="absolute inset-0 flex items-center justify-center text-sm text-slate-300">
          {error}
        </p>
      )}
    </div>
  );
}
