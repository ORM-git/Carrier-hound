"use client";

// Owner's "We have a job for you!" section (his HTML, 8 Dec 2026), including his count-up script.
import React, { useEffect, useRef } from "react";
import "@/styles/cm-jobhub.css";

const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

export default function CmJobHub() {
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const els = Array.from(root.current?.querySelectorAll<HTMLElement>("[data-count]") ?? []);
    if (!els.length || typeof IntersectionObserver === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const frames = new Set<number>();
    // No blanket zeroing at mount: a counter that is never animated (section never reaches 60% visibility,
    // a restored scroll position, an observer that never fires) used to sit at 0 forever. Zero it at the
    // moment its count-up starts, and leave the real number in place otherwise.
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => {
        if (!e.isIntersecting) return;
        io.unobserve(e.target);
        const el = e.target as HTMLElement;
        // An element without the attribute is not a counter at all: Number(null) is 0, which would zero it.
        if (!el.hasAttribute("data-count")) return;
        const to = Number(el.getAttribute("data-count"));
        if (!Number.isFinite(to)) return;
        el.textContent = "0";
        let t0: number | null = null;
        const step = (t: number) => {
          if (t0 === null) t0 = t;
          const p = Math.min((t - t0) / 1400, 1);
          el.textContent = fmt(to * (1 - Math.pow(1 - p, 3)));
          if (p < 1) frames.add(requestAnimationFrame(step));
        };
        frames.add(requestAnimationFrame(step));
      });
    }, { threshold: 0.6 });
    els.forEach((el) => io.observe(el));
    return () => {
      io.disconnect();
      frames.forEach((f) => cancelAnimationFrame(f));
      els.forEach((el) => { el.textContent = fmt(Number(el.getAttribute("data-count"))); });
    };
  }, []);
  return (
    <section className="cm-jobhub" aria-labelledby="cm-jobhub-title" ref={root}>
      <svg className="cm-jobhub__tail" viewBox="0 0 95 47" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0V47L95 0Z" /></svg>
      <div className="cm-jobhub__in">
        <h2 className="cm-jobhub__title" id="cm-jobhub-title">We have a <b>job</b><br /><b>for you!</b></h2>
        <svg className="cm-jobhub__man" viewBox="0 0 52 52" aria-hidden="true">
          <path className="s" d="M25 29 19 38 11 42" />
          <path className="s" d="M25 29 32 37 31 45.5H35.5" />
          <path className="s" d="M33 14 25 29" />
          <path className="s" d="M31.5 17 38 23.5 45 20" />
          <path className="h" d="M11.3 30.1V26.8Q11.3 24.6 14.5 24.6T17.7 26.8V30.1" />
          <rect className="b" x="7.5" y="29.8" width="14" height="9.5" rx="1.8" />
          <rect x="13.3" y="33.3" width="2.4" height="2.4" rx=".5" fill="#E2FD62" />
          <path className="s" d="M31.5 17 23.5 21.5 14.5 25" />
          <circle cx="35" cy="7" r="5.4" fill="#1B2A80" />
          <path className="g" d="M2 49.6H50" />
        </svg>
        <dl className="cm-jobhub__stats">
          <div className="cm-jobhub__stat">
            <dt>Jobs Scanned<span className="sr-only">: 4,800,000</span></dt>
            <dd aria-hidden="true" data-count="4800000">4,800,000</dd>
          </div>
          <div className="cm-jobhub__stat">
            <dt>Jobs Added Today<span className="sr-only">: 410,000</span></dt>
            <dd aria-hidden="true" data-count="410000">410,000</dd>
          </div>
        </dl>
      </div>
    </section>
  );
}
