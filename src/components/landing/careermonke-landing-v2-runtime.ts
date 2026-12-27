/* CareerMonke landing v2 runtime - exact behavior port of the owner's landing HTML <script> (Dec 4 2026).
   Faithful logic, DOM APIs only (zero HTML-string sinks per token/XSS guards), deterministic seeded PRNG, no random API.
   Ships with desktop pinned features disabled, exactly like his `if(true||...)` in setPin(). */

import { parseTickerResponse, type TickerItemParsed } from "@/lib/api/clientSchemas";
import { isOfficialLogoPath } from "@/lib/companies/officialLogoAssets";


const SVG_NS = "http://www.w3.org/2000/svg";

function el(tag: string, cls?: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.setAttribute("class", cls);
  if (text !== undefined) e.textContent = text;
  return e;
}

function svgUse(href: string, cls?: string): SVGSVGElement {
  const s = document.createElementNS(SVG_NS, "svg");
  if (cls) s.setAttribute("class", cls);
  const u = document.createElementNS(SVG_NS, "use");
  u.setAttribute("href", href);
  s.appendChild(u);
  return s;
}

export function initCareerMonkeLandingV2(): () => void {
  const D = document;
  const root = D.documentElement;
  root.classList.add("js");
  /* The hero reveal must not depend on the rest of this function finishing. `loaded` used to be the very
     last thing init did, so one throw anywhere below, or a rAF that never landed because the tab was in the
     background, left the headline, the subtitle and the whole job-card deck at opacity 0 until a reload: an
     empty blue block above the "We have a job for you" numbers. Owner report, 11 Dec. This fallback reveals
     the hero (and puts any counter still showing its zeroed placeholder back to its real value) if the
     honest path has not run; start() below sets `revealed` first, so the honest path always wins. */
  let revealed = false;
  const armedAt = Date.now();
  const fallbackReveal = () => {
    if (revealed) return;
    /* Never before the honest path has had its moment (fonts.ready capped at 900ms, then one frame), so this
       can neither flash the hero in early nor fight start()'s count-up: an early reveal would rewrite the
       counters that init zeroes, and start() would then animate them back down to 0 and up again. */
    if (Date.now() - armedAt < 1000) return;
    revealed = true;
    root.classList.add("loaded");
    (Array.from(D.querySelectorAll("[data-to]")) as HTMLElement[]).forEach((el) => {
      const suf = el.dataset.suf || "";
      if (el.textContent === "0" + suf) el.textContent = (el.dataset.to || "0") + suf;
    });
  };
  const fallbackTimer = window.setTimeout(fallbackReveal, 1500);
  let wasHidden = false;
  const onVisibility = () => {
    if (D.visibilityState === "hidden") {
      wasHidden = true;
      return;
    }
    if (wasHidden) fallbackReveal();
  };
  D.addEventListener("visibilitychange", onVisibility);
  /* pageshow fires on every load, so it only acts when the page came back from bfcache, which is the one case
     a timer cannot cover. On a normal load it would run before start() and cause the flash this exists to stop. */
  const onPageShow = (e: PageTransitionEvent) => {
    if (e.persisted) fallbackReveal();
  };
  window.addEventListener("pageshow", onPageShow);
  const disarm = () => {
    window.clearTimeout(fallbackTimer);
    D.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pageshow", onPageShow);
  };
  /* Nothing below may take the whole page down with it: a failure inside the runtime reveals the hero and
     leaves the rest of the page as the server sent it, instead of an effect that throws on mount. */
  let cleanup: (() => void) | null = null;
  try {
    cleanup = runLanding(() => { revealed = true; });
  } catch (err) {
    console.warn("landing init failed part-way; revealing the hero instead of leaving it blank", err);
  }
  /* Whichever cleanup is returned disarms the fallback: after an unmount nothing may put `loaded` back on
     <html> or rewrite counters on a page the component has left. */
  if (cleanup) {
    const inner = cleanup;
    return () => {
      inner();
      disarm();
    };
  }
  return () => {
    root.classList.remove("js", "loaded");
    disarm();
  };
}

/** The owner's landing script. Split out of initCareerMonkeLandingV2 so one throw cannot escape it. */
function runLanding(markRevealed: () => void): () => void {
  const D = document;
  const root = D.documentElement;
  root.classList.add("js");
  /* jsdom-safe: browser-only APIs degrade to no-ops outside real browsers (behavior identical in Chrome/Safari) */
  const mm = typeof matchMedia === "function" ? matchMedia : null;
  const reduce = mm ? mm("(prefers-reduced-motion: reduce)").matches : false;
  const fine = mm ? mm("(pointer: fine)").matches : false;
  const RO: typeof ResizeObserver | undefined = typeof ResizeObserver === "undefined" ? undefined : ResizeObserver;
  const IO: typeof IntersectionObserver | undefined = typeof IntersectionObserver === "undefined" ? undefined : IntersectionObserver;
  const noopObs = { observe() {}, unobserve() {}, disconnect() {} };

  let dead = false;

  /* idempotent under React StrictMode double-mount: reset runtime-built DOM before rebuilding */
  const pinBoxReset = D.getElementById("pins");
  if (pinBoxReset) pinBoxReset.textContent = "";
  const tlReset = D.getElementById("tl");
  if (tlReset) tlReset.querySelectorAll('.tset[aria-hidden="true"]').forEach((k) => k.remove());

  const offs: Array<() => void> = [];
  const on = (t: EventTarget, n: string, fn: EventListener, opts?: AddEventListenerOptions | boolean) => {
    t.addEventListener(n, fn, opts);
    offs.push(() => t.removeEventListener(n, fn, opts));
  };
  const timeouts = new Set<number>();
  const later = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timeouts.delete(id);
      if (!dead) fn();
    }, ms);
    timeouts.add(id);
    return id;
  };
  const rafs = new Set<number>();
  const raf = (fn: (t: number) => void) => {
    const id = requestAnimationFrame((t) => {
      rafs.delete(id);
      if (!dead) fn(t);
    });
    rafs.add(id);
    return id;
  };

  /* faq */
  D.querySelectorAll(".qa-b").forEach((b) =>
    on(b, "click", () => {
      const qa = b.parentElement as HTMLElement;
      const open = qa.classList.contains("open");
      D.querySelectorAll(".qa.open").forEach((o) => {
        o.classList.remove("open");
        o.querySelector(".qa-b")!.setAttribute("aria-expanded", "false");
      });
      if (!open) {
        qa.classList.add("open");
        b.setAttribute("aria-expanded", "true");
      }
    })
  );

  /* map pins (the city-map demo block is optional: owner removed it from the page on 4 Dec) */
  const mapRoot = D.getElementById("map");
  let mapObs: { observe(e: Element): void; disconnect(): void } = noopObs;
  const initMap = () => {
  const map = mapRoot as HTMLElement;
  /* map pins sit on dry land, placed in map coordinates so phones and desktops agree */
  const mapSvg = map.querySelector("svg.base") as SVGSVGElement;
  const thames = mapSvg.querySelector("#thames") as unknown as SVGPathElement;
  const pinBox = D.getElementById("pins")!;
  const pan = D.getElementById("mapPan")!;
  const freshVB: Array<[number, number, string]> = [
    [150, 135, "hv"],
    [262, 120, "rv"],
    [405, 122, "hr"],
    [300, 250, "rv"],
    [493, 290, "h"],
  ];
  const riverPts: Array<[number, number]> = [];
  {
    const L = thames.getTotalLength();
    for (let i = 0; i <= 140; i++) {
      const q = thames.getPointAtLength((L * i) / 140);
      riverPts.push([q.x, q.y]);
    }
  }
  const nearRiver = (x: number, y: number, d: number) => riverPts.some((q) => Math.hypot(q[0] - x, q[1] - y) < d);
  const dotsVB: Array<[number, number, string]> = (() => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const out: Array<[number, number, string]> = [];
    let g = 0;
    while (out.length < 32 && g++ < 6000) {
      const x = 20 + rnd() * 560,
        y = 20 + rnd() * 540;
      if (nearRiver(x, y, 24)) continue;
      if (out.concat(freshVB).some((q) => Math.hypot(q[0] - x, q[1] - y) < 34)) continue;
      const r = rnd();
      out.push([x, y, r < 0.38 ? "h" : r < 0.72 ? "r" : r < 0.86 ? "v" : "hv"]);
    }
    return out;
  })();
  dotsVB.forEach(([, , t]) => {
    const s = el("span", "pin");
    s.setAttribute("data-t", t);
    pinBox.appendChild(s);
  });
  freshVB.forEach(([, , t], k) => {
    const mk = el("span", "mk");
    mk.setAttribute("data-t", t);
    mk.style.setProperty("--d", String(k));
    const mkb = el("span", "mk-b");
    const s = svgUse("#monke");
    s.setAttribute("viewBox", "-3 3 54 42");
    s.setAttribute("aria-hidden", "true");
    mkb.appendChild(s);
    mk.appendChild(mkb);
    pinBox.appendChild(mk);
  });
  const pinEls = Array.from(pinBox.children) as HTMLElement[];
  const allVB = dotsVB.concat(freshVB);
  let Z = 1.5,
    bx: [number, number] = [0, 0],
    by: [number, number] = [0, 0],
    tx = -14,
    ty = 44;
  function setPan(x: number, y: number) {
    tx = clampP(x, bx);
    ty = clampP(y, by);
    pan.style.transform = `translate3d(${tx.toFixed(1)}px,${ty.toFixed(1)}px,0)`;
  }
  function layPins() {
    const W = map.clientWidth,
      H = map.clientHeight,
      s2 = Math.max(W, H) / 600,
      ox = (W - 600 * s2) / 2,
      oy = (H - 600 * s2) / 2,
      zx = 0.52 * W,
      zy = 0.38 * H;
    Z = parseFloat(getComputedStyle(map).getPropertyValue("--z")) || 1.5;
    pinEls.forEach((el, i) => {
      const [vx, vy] = allVB[i];
      el.style.left = (zx + (ox + vx * s2 - zx) * Z).toFixed(1) + "px";
      el.style.top = (zy + (oy + vy * s2 - zy) * Z).toFixed(1) + "px";
    });
    const L = zx + (ox - zx) * Z,
      R = zx + (ox + 600 * s2 - zx) * Z,
      T = zy + (oy - zy) * Z,
      B = zy + (oy + 600 * s2 - zy) * Z;
    bx = [W - R, -L];
    by = [H - B - 0, -T];
    setPan(tx, ty);
  }
  const clampP = (v: number, [lo, hi]: [number, number]) => Math.min(hi, Math.max(lo, v));
  {
    let id: number | null = null,
      sx = 0,
      sy = 0,
      stx = 0,
      sty = 0,
      lx = 0,
      ly = 0,
      lt = 0,
      vx = 0,
      vy = 0,
      glideRaf = 0;
    const off = (e: Event) => (e.target as HTMLElement).closest(".map-card");
    on(map, "pointerdown", (e) => {
      const pe = e as PointerEvent;
      if (off(e) || !map.classList.contains("in")) return;
      cancelAnimationFrame(glideRaf);
      id = pe.pointerId;
      sx = lx = pe.clientX;
      sy = ly = pe.clientY;
      stx = tx;
      sty = ty;
      lt = performance.now();
      vx = vy = 0;
      map.setPointerCapture(id);
      map.classList.add("drag");
    });
    on(map, "pointermove", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerId !== id) return;
      const now = performance.now(),
        dt = Math.max(1, now - lt);
      vx = (pe.clientX - lx) / dt;
      vy = (pe.clientY - ly) / dt;
      lx = pe.clientX;
      ly = pe.clientY;
      lt = now;
      setPan(stx + pe.clientX - sx, pe.pointerType === "touch" ? sty : sty + pe.clientY - sy);
      if (Math.abs(pe.clientX - sx) > 6) map.classList.add("moved");
    });
    const end = (e: Event) => {
      const pe = e as PointerEvent;
      if (pe.pointerId !== id) return;
      id = null;
      map.classList.remove("drag");
      if (reduce) return;
      if (pe.pointerType === "touch") vy = 0;
      const glide = () => {
        vx *= 0.92;
        vy *= 0.92;
        setPan(tx + vx * 16, ty + vy * 16);
        if (Math.abs(vx) + Math.abs(vy) > 0.02) glideRaf = raf(glide);
      };
      glideRaf = raf(glide);
    };
    on(map, "pointerup", end);
    on(map, "pointercancel", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerId === id) {
        id = null;
        map.classList.remove("drag");
      }
    });
    on(map, "keydown", (e) => {
      const ke = e as KeyboardEvent;
      const k = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] }[ke.key];
      if (!k) return;
      e.preventDefault();
      map.classList.add("moved");
      setPan(tx + k[0], ty + k[1]);
    });
    /* a small nudge once the map zooms in, so people see it moves */
    on(map, "enter", () => {
      if (reduce) return;
      later(() => {
        if (map.classList.contains("moved")) return;
        pan.style.transition = "transform .9s cubic-bezier(.3,.7,.2,1)";
        setPan(tx - 18, ty);
        later(() => {
          setPan(tx + 18, ty);
          later(() => (pan.style.transition = ""), 950);
        }, 950);
      }, 2600);
    });
  }
  let mapW = 0,
    mapH = 0;
  mapObs = RO ? new ResizeObserver((es) => {
    const r = es[0].contentRect;
    if (Math.abs(r.width - mapW) > 0.5 || Math.abs(r.height - mapH) > 0.5) {
      mapW = r.width;
      mapH = r.height;
      layPins();
    }
  }) : noopObs;
  mapObs.observe(map);
  layPins();
  D.querySelectorAll(".map-card .chip").forEach((ch) =>
    on(ch, "click", () => {
      const onNow = ch.getAttribute("aria-pressed") !== "true";
      D.querySelectorAll(".map-card .chip").forEach((o) => o.setAttribute("aria-pressed", "false"));
      ch.setAttribute("aria-pressed", String(onNow));
      map.classList.toggle("filtered", onNow);
      map.querySelectorAll(".pin,.mk").forEach((p) => {
        const hit = onNow && (p.getAttribute("data-t") || "").includes(ch.getAttribute("data-f") || "");
        p.classList.toggle("hit", hit);
      });
    })
  );

  };
  if (mapRoot) initMap();
  /* in-view */
  const demos = D.getElementById("demos")!,
    feats = Array.from(demos.querySelectorAll(".demo")) as HTMLElement[];
  let pinned = false,
    step = -1;
  function show(el: Element) {
    if (el.classList.contains("in")) return;
    el.classList.add("in");
    el.dispatchEvent(new Event("enter"));
    seen.unobserve(el);
  }
  const seen = IO
    ? new IntersectionObserver(
        (es) => {
          for (const e of es) {
            if (e.isIntersecting && !(pinned && (e.target as HTMLElement).closest(".demo:not(.now)"))) show(e.target);
          }
        },
        { threshold: 0.3 }
      )
    : noopObs;
  D.querySelectorAll("[data-in]").forEach((el) => seen.observe(el));

  /* pinned features on desktop only; a plain stacked list on phones, with reduced motion, or on very short screens.
     NOTE: owner's HTML ships this disabled (his literal `if(true||...)`), so the stacked list is the shipped behavior. */
  function setStep(n: number) {
    if (n === step) return;
    const old = step;
    step = n;
    (demos.firstElementChild as HTMLElement).dataset.step = String(n);
    feats.forEach((f, i) => {
      f.classList.toggle("mv", old >= 0 && (i === n || i === old));
      f.classList.toggle("past", i < n);
      f.classList.toggle("now", i === n);
    });
    if (old >= 0) {
      const f = feats[n];
      [f, ...Array.from(f.querySelectorAll("[data-in]"))].forEach((el) => {
        if (el.hasAttribute("data-in")) show(el);
      });
    }
  }
  const navH = () => parseFloat(getComputedStyle(root).getPropertyValue("--nav"));
  const stepPx = () => Math.max(1, (demos.offsetHeight - (demos.firstElementChild as HTMLElement).offsetHeight) / feats.length);
  function followScroll() {
    if (!pinned) return;
    const gone = navH() - demos.getBoundingClientRect().top;
    setStep(Math.max(0, Math.min(feats.length - 1, Math.floor(gone / stepPx()))));
  }
  function setPin() {
    demos.classList.remove("pin-on");
    pinned = false;
    // eslint-disable-next-line no-constant-condition
    if (true || reduce || !matchMedia("(min-width:900px)").matches) {
      feats.forEach((f) => f.classList.remove("mv", "past", "now"));
      return;
    }
    // eslint-disable-next-line no-unreachable
    demos.classList.add("pin-on");
    const room = (demos.firstElementChild as HTMLElement).clientHeight,
      need = Math.max(...feats.map((f) => (f.querySelector(".slot-in") as HTMLElement).offsetHeight)) + 48;
    if (need > room || room < 560) {
      demos.classList.remove("pin-on");
      return;
    }
    pinned = true;
    const s = step;
    step = -1;
    feats.forEach((f) => f.classList.remove("mv", "past", "now"));
    setStep(Math.max(0, s));
    followScroll();
  }
  setPin();
  on(window, "scroll", () => raf(followScroll), { passive: true });
  let pinW = innerWidth,
    pinH = innerHeight;
  on(window, "resize", () => {
    if (innerWidth !== pinW || Math.abs(innerHeight - pinH) > 120) {
      pinW = innerWidth;
      pinH = innerHeight;
      setPin();
    }
  });
  D.fonts && D.fonts.ready.then(() => !dead && setPin());
  /* keyboard focus on a hidden feature scrolls to its step */
  on(demos, "focusin", (e) => {
    const i = feats.indexOf((e.target as HTMLElement).closest(".demo") as HTMLElement);
    if (pinned && i >= 0 && i !== step)
      scrollTo({ top: scrollY + demos.getBoundingClientRect().top - navH() + stepPx() * (i + 0.4), behavior: "instant" as ScrollBehavior });
  });

  /* nav turns white after the hero */
  const nav = D.getElementById("nav")!;
  const heroTop = D.getElementById("top")!,
    navFrom = [28, 65, 186];
  let navTick = false;
  function paintNav() {
    const p = Math.max(0, Math.min(1, scrollY / (heroTop.offsetHeight * 0.75)));
    const c = navFrom.map((v) => Math.round(v + (255 - v) * p));
    nav.style.backgroundColor = `rgb(${c[0]},${c[1]},${c[2]})`;
    nav.classList.toggle("light", p > 0.35);
    nav.classList.toggle("edge", p > 0.98);
    navTick = false;
  }
  on(window, "scroll", () => {
    if (!navTick) {
      navTick = true;
      raf(paintNav);
    }
  }, { passive: true });
  paintNav();

  /* count-up stats */
  function countUp(el: HTMLElement) {
    const to = +(el.dataset.to || "0"),
      suf = el.dataset.suf || "";
    if (reduce) {
      el.textContent = to + suf;
      return;
    }
    const t0 = performance.now(),
      dur = 1200;
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / dur),
        e = 1 - Math.pow(1 - k, 3);
      el.textContent = Math.round(to * e) + suf;
      if (k < 1) raf(tick);
    };
    raf(tick);
  }
  const statEls = Array.from(D.querySelectorAll("[data-to]")) as HTMLElement[];
  if (!reduce) statEls.forEach((el) => (el.textContent = "0" + (el.dataset.suf || "")));

  /* the big X follows the pointer, and spins when tapped */
  const bigX = D.getElementById("bigX")!,
    hero = D.getElementById("top")!;
  if (!reduce && fine) {
    on(hero, "pointermove", (e) => {
      const pe = e as PointerEvent;
      const r = hero.getBoundingClientRect(),
        nx = (pe.clientX - r.left) / r.width - 0.5,
        ny = (pe.clientY - r.top) / r.height - 0.5;
      bigX.style.setProperty("--xt", `${(nx * 12).toFixed(1)}px ${(ny * 10).toFixed(1)}px`);
    });
    on(hero, "pointerleave", () => {
      bigX.style.setProperty("--xt", "0 0");
    });
  }
  on(bigX, "click", () => {
    if (reduce) return;
    bigX.animate([{ rotate: "0deg" }, { rotate: "360deg" }], { duration: 700, easing: "cubic-bezier(.2,.7,.2,1)" });
  });

  /* save a job: the heart turns red and pops */
  D.querySelectorAll(".c-like").forEach((btn) =>
    on(btn, "click", () => {
      const onNow = !btn.classList.contains("on");
      btn.classList.toggle("on", onNow);
      btn.setAttribute("aria-pressed", String(onNow));
      if (!onNow || reduce) return;
      (btn as HTMLElement).animate(
        [{ transform: "scale(1)" }, { transform: "scale(1.25)", offset: 0.35 }, { transform: "scale(.92)", offset: 0.7 }, { transform: "scale(1)" }],
        { duration: 480, easing: "ease-out" }
      );
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2,
          d = el("i", "burst");
        btn.appendChild(d);
        d.animate(
          [
            { transform: "translate(0,0) scale(1)", opacity: 1 },
            { transform: `translate(${(Math.cos(a) * 28).toFixed(1)}px,${(Math.sin(a) * 28).toFixed(1)}px) scale(.2)`, opacity: 0 },
          ],
          { duration: 520, easing: "cubic-bezier(.2,.7,.2,1)" }
        ).onfinish = () => d.remove();
      }
    })
  );

  /* comparison faces react when tapped */
  const fOld = D.querySelector(".vs-face.old") as HTMLElement,
    fNew = D.querySelector(".vs-face.new") as HTMLElement;
  on(fOld, "click", () => {
    if (reduce) return;
    (fOld.firstElementChild as HTMLElement).animate(
      [{ transform: "none" }, { transform: "translateX(-5px) rotate(-5deg)" }, { transform: "translateX(5px) rotate(5deg)" }, { transform: "translateX(-3px)" }, { transform: "none" }],
      { duration: 520, easing: "ease-out" }
    );
  });
  on(fNew, "click", () => {
    if (reduce) return;
    (fNew.firstElementChild as HTMLElement).animate(
      [{ transform: "none" }, { transform: "translateY(-5px) scale(1.1)" }, { transform: "none" }],
      { duration: 420, easing: "ease-out" }
    );
    for (let i = 0; i < 7; i++) {
      const a = -Math.PI / 2 + (i - 3) * 0.42,
        h = document.createElementNS(SVG_NS, "svg");
      h.setAttribute("viewBox", "0 0 12 11");
      h.setAttribute("class", "vs-pop");
      const p = document.createElementNS(SVG_NS, "path");
      p.setAttribute("fill", "currentColor");
      p.setAttribute("d", "M0 3.5C0 1.6 1.5 0 3.4 0c1.1 0 2 .5 2.6 1.3C6.6.5 7.5 0 8.6 0 10.5 0 12 1.6 12 3.5 12 7 6 11 6 11S0 7 0 3.5z");
      h.appendChild(p);
      fNew.appendChild(h);
      h.animate(
        [
          { transform: "translate(0,0) scale(.4)", opacity: 1 },
          { transform: `translate(${(Math.cos(a) * 48).toFixed(1)}px,${(Math.sin(a) * 48).toFixed(1)}px) scale(1)`, opacity: 0 },
        ],
        { duration: 800, easing: "cubic-bezier(.2,.7,.2,1)" }
      ).onfinish = () => h.remove();
    }
  });

  /* scan demo */
  const scan = D.getElementById("scan")!,
    rows = Array.from(scan.querySelectorAll(".srow")) as HTMLElement[];
  let scanning = false;
  function settle(r: HTMLElement) {
    const ok = r.dataset.ok === "1";
    r.classList.add(ok ? "is-ok" : "is-drop");
    r.querySelector(".s-stat span")!.textContent = ok ? "Verified" : "Dropped";
  }
  const kept = () => [...rows.filter((r) => r.dataset.ok === "1"), ...rows.filter((r) => r.dataset.ok !== "1")];
  function place(order: HTMLElement[], animate: boolean) {
    const first = new Map(order.map((r) => [r, r.getBoundingClientRect().top]));
    order.forEach((r) => scan.appendChild(r));
    if (!animate || reduce) return;
    order.forEach((r) => {
      const dy = first.get(r)! - r.getBoundingClientRect().top;
      if (Math.abs(dy) > 1)
        r.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }], { duration: 700, easing: "cubic-bezier(.2,.7,.2,1)" });
    });
  }
  /* feature demos replay for as long as they are on screen (reduced motion keeps them still) */
  const vis = new Map<Element, boolean>();
  const watchVis = (e: Element) => {
    vis.set(e, false);
    if (!IO) return;
    const o = new IntersectionObserver((es) => {
      const was = vis.get(e);
      vis.set(e, es[es.length - 1].isIntersecting);
      if (!was && vis.get(e)) e.dispatchEvent(new Event("revisit"));
    }, { threshold: 0.3 });
    o.observe(e);
    offs.push(() => o.disconnect());
  };
  const restartCss = (e: Element) => {
    if (typeof e.getAnimations !== "function") return;
    e.getAnimations({ subtree: true }).forEach((an) => {
      if ((an as CSSAnimation).animationName) {
        an.cancel();
        an.play();
      }
    });
  };
  let scanTimer = 0;
  function loopScan() {
    if (reduce || dead) return;
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = window.setTimeout(() => {
      scanTimer = 0;
      if (!vis.get(scanBox)) return;
      if (!scanning) runScan();
      else loopScan();
    }, 2400);
  }
  function runScan() {
    if (scanning) return;
    scanning = true;
    const moved = scan.lastElementChild !== rows[rows.length - 1];
    rows.forEach((r) => {
      r.classList.remove("is-ok", "is-drop", "erasing", "erased");
      r.querySelector(".s-stat span")!.textContent = "Checking";
    });
    place(rows, true);
    if (reduce) {
      rows.forEach(settle);
      rows.forEach((r) => {
        if (r.dataset.ok !== "1") r.classList.add("erased");
      });
      place(kept(), false);
      scanning = false;
      return;
    }
    later(() => {
      scan.style.setProperty("--h", scan.offsetHeight + "px");
      scan.classList.remove("run");
      void scan.offsetWidth;
      scan.classList.add("run");
      rows.forEach((r, i) => later(() => settle(r), 380 + i * 430));
      later(() => {
        scan.classList.remove("run");
        const gone = rows.filter((r) => r.dataset.ok !== "1");
        gone.forEach((r) => r.classList.add("erasing"));
        later(() => {
          gone.forEach((r) => {
            r.classList.remove("erasing");
            r.classList.add("erased");
          });
          place(kept(), true);
          later(() => {
            scanning = false;
            loopScan();
          }, 750);
        }, 1000);
      }, 2550);
    }, moved ? 550 : 0);
  }
  const scanBox = D.getElementById("scanDemo")!;
  watchVis(scanBox);
  on(scanBox, "enter", runScan);
  on(scanBox, "revisit", () => {
    if (!scanning && scanBox.classList.contains("in")) runScan();
  });
  offs.push(() => {
    if (scanTimer) clearTimeout(scanTimer);
  });
  /* comparison face pop replays while on screen */
  const vsBox = D.querySelector(".vs") as HTMLElement | null;
  if (vsBox && !reduce) {
    watchVis(vsBox);
    const iv = window.setInterval(() => {
      if (!dead && vis.get(vsBox) && vsBox.classList.contains("in")) restartCss(vsBox);
    }, 7000);
    offs.push(() => clearInterval(iv));
  }

  /* match card demo (owner V41, 5 Dec): ring fills + count-ups replay in a loop while on screen */
  const matchBox = D.getElementById("matchDemo")!;
  const mcNums = Array.from(matchBox.querySelectorAll("[data-n]")) as HTMLElement[];
  const mcSet = (el: HTMLElement, v: number) => {
    const t = el.childNodes[0];
    if (t) t.nodeValue = String(v);
  };
  const mcCount = (el: HTMLElement) => {
    const to = +(el.dataset.n || "0"),
      d = +(el.dataset.d || "0");
    later(() => {
      const t0 = performance.now(),
        dur = 1200;
      const tick = (t: number) => {
        /* clamp both ends: a throttled frame's timestamp can predate t0 (negative k showed negative %) */
        const k = Math.max(0, Math.min(1, (t - t0) / dur)),
          e = 1 - Math.pow(1 - k, 3);
        mcSet(el, Math.round(to * e));
        if (k < 1) raf(tick);
      };
      raf(tick);
    }, d);
  };
  const mcRings = Array.from(matchBox.querySelectorAll(".pr")) as SVGElement[];
  const MC_RING_FULL = "326.7"; /* r=52 circumference; the empty ring (owner CSS: stroke-dasharray 326.7) */
  function replayMc() {
    /* Reset instantly (transition off): the rings' own transition-delay would swallow a plain class toggle. */
    mcRings.forEach((c) => {
      c.style.setProperty("transition", "none");
      c.style.setProperty("stroke-dashoffset", MC_RING_FULL);
    });
    mcNums.forEach((el) => mcSet(el, 0));
    void matchBox.offsetWidth;
    later(() => {
      mcRings.forEach((c) => {
        c.style.removeProperty("stroke-dashoffset");
        c.style.removeProperty("transition");
      });
      mcNums.forEach(mcCount);
    }, 60);
  }
  watchVis(matchBox);
  if (!reduce) {
    mcNums.forEach((el) => mcSet(el, 0));
    on(matchBox, "enter", () => mcNums.forEach(mcCount));
    const iv = window.setInterval(() => {
      if (dead || !vis.get(matchBox) || !matchBox.classList.contains("in")) return;
      replayMc();
    }, 6000);
    offs.push(() => clearInterval(iv));
  }

  /* reviews drift by themselves; a finger, mouse or focus stops them and they can be swiped or dragged */
  const tl = D.getElementById("tl") as HTMLElement,
    tset = tl.firstElementChild as HTMLElement;
  for (let i = 0; i < 5; i++) {
    const k = tset.cloneNode(true) as HTMLElement;
    k.setAttribute("aria-hidden", "true");
    tl.appendChild(k);
  }
  {
    let pos = 0,
      held = false,
      over = false,
      seenNow = false,
      wait = 0,
      last = 0,
      moving = false,
      dragX: number | null = null,
      dragS = 0;
    const setW = () => tset.offsetWidth,
      home = () => {
        const w = setW();
        pos = w + (((tl.scrollLeft % w) + w) % w);
        tl.scrollLeft = pos;
      };
    const rest = () => {
      wait = performance.now() + 1800;
    };
    const tick = (now: number) => {
      const dt = Math.min(50, now - last);
      last = now;
      if (seenNow && !held && !over && !reduce && now > wait) {
        if (!moving) {
          home();
          moving = true;
        }
        pos += dt * 0.045;
        const w = setW();
        if (pos >= 2 * w) pos -= w;
        tl.scrollLeft = pos;
      } else moving = false;
      if (seenNow) raf(tick);
    };
    const tSeen = IO
      ? new IntersectionObserver((es) => {
          const onNow = es[0].isIntersecting;
          if (onNow && !seenNow) {
            seenNow = true;
            last = performance.now();
            raf(tick);
          } else if (!onNow) seenNow = false;
        })
      : noopObs;
    tSeen.observe(tl);
    offs.push(() => tSeen.disconnect());
    on(tl, "touchstart", () => {
      held = true;
    }, { passive: true });
    for (const n of ["touchend", "touchcancel"])
      on(tl, n, () => {
        held = false;
        rest();
      }, { passive: true });
    /* keep waiting while a swipe is still gliding */
    on(tl, "scroll", () => {
      if (!moving) rest();
    }, { passive: true });
    on(tl, "wheel", rest, { passive: true });
    on(tl, "pointerenter", (e) => {
      if ((e as PointerEvent).pointerType === "mouse") over = true;
    });
    on(tl, "pointerleave", (e) => {
      if ((e as PointerEvent).pointerType === "mouse" && dragX === null) over = false;
    });
    on(tl, "pointerdown", (e) => {
      const pe = e as PointerEvent;
      if (pe.pointerType !== "mouse" || pe.button) return;
      dragX = pe.clientX;
      dragS = tl.scrollLeft;
      held = true;
      tl.setPointerCapture(pe.pointerId);
      tl.classList.add("drag");
    });
    on(tl, "pointermove", (e) => {
      if (dragX !== null) tl.scrollLeft = dragS - ((e as PointerEvent).clientX - dragX);
    });
    for (const n of ["pointerup", "pointercancel"])
      on(tl, n, () => {
        if (dragX === null) return;
        dragX = null;
        held = false;
        over = tl.matches(":hover");
        tl.classList.remove("drag");
        rest();
      });
    on(tl, "focus", () => {
      if (tl.matches(":focus-visible")) held = true;
    });
    on(tl, "blur", () => {
      held = false;
    });
    on(tl, "keydown", (e) => {
      const ke = e as KeyboardEvent;
      const d = { ArrowLeft: -1, ArrowRight: 1 }[ke.key];
      if (!d) return;
      e.preventDefault();
      tl.scrollBy({ left: d * ((tset.children[0] as HTMLElement).offsetWidth + 16), behavior: reduce ? "auto" : "smooth" });
    });
    tl.scrollLeft = setW();
  }

  /* the final X turns as you scroll past it */
  const cta = D.querySelector(".cta") as HTMLElement,
    ctaX = D.getElementById("ctaX")!;
  if (!reduce) {
    let ticking = false;
    on(window, "scroll", () => {
      if (ticking) return;
      ticking = true;
      raf(() => {
        const r = cta.getBoundingClientRect(),
          p = 1 - r.bottom / (innerHeight + r.height);
        ctaX.style.setProperty("--cx", (-34 + Math.max(0, Math.min(1, p)) * 44).toFixed(2) + "deg");
        ticking = false;
      });
    }, { passive: true });
  }

  /* Live jobs in the jobs tape (owner direction, Dec 4): new jobs the way the site ticker shows
     them, inside the existing tape, no separate strip. Source /api/ticker, the site ticker's own
     feed. His static demo chips stay until live rows land and return whenever the feed has
     nothing current to show. */
  const jobsTape = D.querySelector(".tape.t2 .tape-track") as HTMLElement | null;
  let tapeIv = 0;
  let tapeCtrl: AbortController | null = null;
  if (jobsTape && typeof fetch === "function" && typeof AbortController === "function") {
    const staticKids = Array.from(jobsTape.childNodes) as HTMLElement[];
    const safeTapeLogo = (raw: string | null): string | null => {
      /* same acceptance rules as the site ticker (LiveLandingTicker.safeTickerLogo) */
      if (!raw) return null;
      if (isOfficialLogoPath(raw)) return raw;
      try {
        const url = new URL(raw);
        return url.protocol === "https:" && url.hostname.endsWith(".supabase.co") &&
          !url.username && !url.password && url.pathname.includes("/company-logos/") ? url.href : null;
      } catch {
        return null;
      }
    };
    const tapeRelTime = (posted: string): string => {
      /* same wording as the site ticker (formatRelativeTime) */
      const t = Date.parse(posted);
      if (!Number.isFinite(t)) return "just now";
      const diffMin = Math.floor((Date.now() - t) / 60000);
      if (diffMin < 1) return "just now";
      if (diffMin < 60) return `${diffMin} minute${diffMin === 1 ? "" : "s"} ago`;
      const diffHours = Math.floor(diffMin / 60);
      if (diffHours < 24) return `${diffHours} hour${diffHours === 1 ? "" : "s"} ago`;
      const diffDays = Math.floor(diffHours / 24);
      return `${diffDays} day${diffDays === 1 ? "" : "s"} ago`;
    };
    const chip = (job: TickerItemParsed): HTMLElement => {
      const item = el("span", "ti tj");
      const tile = el("b", "tj-t");
      const letter = () => {
        tile.textContent = (job.company.trim()[0] || "?").toUpperCase();
      };
      const logo = safeTapeLogo(job.logo_url);
      if (logo) {
        const img = new Image();
        img.alt = "";
        img.className = "lg";
        img.style.objectFit = "contain";
        img.referrerPolicy = "no-referrer";
        img.onerror = letter;
        img.src = logo;
        tile.appendChild(img);
      } else letter();
      item.appendChild(tile);
      item.appendChild(D.createTextNode(job.title + " "));
      item.appendChild(el("span", "tj-c", "\u00b7 " + job.company));
      item.appendChild(el("em", "tnum", tapeRelTime(job.posted_at)));
      return item;
    };
    const loadTape = async () => {
      if (dead || document.visibilityState === "hidden") return;
      tapeCtrl = new AbortController();
      const to = window.setTimeout(() => tapeCtrl?.abort(), 10000);
      try {
        const res = await fetch("/api/ticker", { cache: "no-cache", signal: tapeCtrl.signal });
        if (!res.ok) throw new Error("ticker unavailable");
        const rows = parseTickerResponse(await res.json())
          .filter((j) => j.company.trim() && j.title.trim() && Number.isFinite(Date.parse(j.posted_at)) && Date.parse(j.posted_at) <= Date.now() + 300000)
          .slice(0, 14);
        if (dead) return;
        if (rows.length >= 5) {
          const half = rows.map(chip);
          jobsTape.replaceChildren(...half, ...half.map((c) => c.cloneNode(true) as HTMLElement));
        } else {
          jobsTape.replaceChildren(...staticKids);
        }
      } catch {
        /* feed down or aborted: his static chips stay */
      } finally {
        window.clearTimeout(to);
      }
    };
    loadTape();
    tapeIv = window.setInterval(loadTape, 5 * 60 * 1000);
  }

  /* ---------- sticky View Jobs bar (owner 2026-12-05: stays visible at the founder section too) ---------- */
  const STICKY_SHOW_AFTER = "#compare"; // show-point switch: e.g. "#founder" to start the bar later
  const sb = D.querySelector<HTMLElement>(".sb");
  const sbAfter = D.querySelector(STICKY_SHOW_AFTER);
  if (sb && sbAfter) {
    const sbCheck = () => {
      const past = sbAfter.getBoundingClientRect().top < window.innerHeight * 0.5;
      sb.classList.toggle("on", past);
    };
    on(window, "scroll", sbCheck, { passive: true });
    on(window, "resize", sbCheck);
    sbCheck();
  }

  /* ---------- owner 2026-12-04: whole hero preview deck navigates to the View Jobs destination ---------- */
  const deck = D.querySelector<HTMLElement>(".deck-zone");
  const deckHref = D.querySelector(".hero-cta a.btn")?.getAttribute("href");
  if (deck && deckHref) {
    on(deck, "click", () => {
      window.location.assign(deckHref);
    });
  }

  /* load moment */
  const start = () => {
    markRevealed();
    root.classList.add("loaded");
    statEls.forEach(countUp);
  };
  Promise.race([D.fonts ? D.fonts.ready : Promise.resolve(), new Promise<void>((r) => setTimeout(r, 900))]).then(() => raf(start));

  return () => {
    dead = true;
    if (tapeIv) clearInterval(tapeIv);
    tapeCtrl?.abort();
    offs.forEach((f) => f());
    timeouts.forEach((id) => clearTimeout(id));
    rafs.forEach((id) => cancelAnimationFrame(id));
    seen.disconnect();
    mapObs.disconnect();
    root.classList.remove("js", "loaded");
  };
}
