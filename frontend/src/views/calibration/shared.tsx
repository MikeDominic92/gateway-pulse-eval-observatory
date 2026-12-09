import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

/** Measures an element's content width so SVG charts render 1:1 in CSS pixels (no scaling). */
export function useMeasuredWidth<T extends HTMLElement>(fallback = 360) {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(fallback);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const update = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const w = Math.floor(el.clientWidth);
        if (w > 0) setWidth((prev) => (prev === w ? prev : Math.max(160, w)));
      });
    };
    setWidth(Math.max(160, Math.floor(el.clientWidth) || fallback));
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      window.cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [fallback]);
  return [ref, width] as const;
}

export function niceTicks(max: number, count = 4): { top: number; ticks: number[] } {
  const safe = max > 0 ? max : 1;
  const raw = safe / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const top = Math.ceil(safe / step) * step;
  const ticks: number[] = [];
  for (let v = 0; v <= top + step * 1e-6; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { top, ticks };
}

export function activateOnKey(e: KeyboardEvent, fn: () => void) {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fn();
  }
}
