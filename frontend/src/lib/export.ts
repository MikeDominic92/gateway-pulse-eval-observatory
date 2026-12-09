// Architecture card export helpers: standalone SVG (resolved colors), composed PNG card,
// and plain-text proof summary. Never logs to the console; every helper returns a boolean.
import { copyText } from "../components/ui";

const SVG_NS = "http://www.w3.org/2000/svg";

let probeCtx: CanvasRenderingContext2D | null = null;

function ctx2d(): CanvasRenderingContext2D | null {
  if (probeCtx) return probeCtx;
  const c = document.createElement("canvas");
  c.width = 1;
  c.height = 1;
  probeCtx = c.getContext("2d", { willReadFrequently: true });
  return probeCtx;
}

const hex2 = (n: number) => n.toString(16).padStart(2, "0");

/** Convert any CSS color the browser understands (oklch, color-mix, ...) into hex + alpha. */
export function colorToHex(color: string): { hex: string; alpha: number } | null {
  const c = color.trim();
  if (!c || c === "none" || c === "transparent") return null;
  const ctx = ctx2d();
  if (!ctx) return null;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = "transparent";
  ctx.fillStyle = c;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  if (a === 0) return null;
  return { hex: "#" + [r, g, b].map(hex2).join(""), alpha: Math.round((a / 255) * 1000) / 1000 };
}

/** Resolve a design token (CSS custom property) to a hex color via a probe element. */
export function resolveToken(name: string, fallback = "black"): string {
  try {
    const probe = document.createElement("span");
    probe.style.color = `var(${name})`;
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    document.body.appendChild(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return colorToHex(resolved)?.hex ?? fallback;
  } catch {
    return fallback;
  }
}

const STYLE_PROPS = [
  "stroke-width",
  "stroke-dasharray",
  "stroke-linecap",
  "stroke-linejoin",
  "opacity",
  "font-family",
  "font-size",
  "font-weight",
  "letter-spacing",
  "text-anchor",
  "dominant-baseline",
  "font-variant-numeric",
] as const;

/** Serialize an on-page SVG into a standalone document with all colors resolved to hex. */
export function serializeArchitectureSvg(svgEl: SVGSVGElement): string {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const origAll = [svgEl, ...Array.from(svgEl.querySelectorAll("*"))];
  const cloneAll = [clone, ...Array.from(clone.querySelectorAll("*"))];
  const skip = cloneAll.filter(
    (_, i) => origAll[i]?.classList.contains("gp-node-ring") || origAll[i]?.hasAttribute("data-export-skip"),
  );
  origAll.forEach((orig, i) => {
    const el = cloneAll[i];
    if (!el) return;
    const cs = getComputedStyle(orig);
    for (const prop of ["fill", "stroke"] as const) {
      const v = cs.getPropertyValue(prop);
      if (v.startsWith("url(")) {
        el.setAttribute(prop, v.replace(/"/g, ""));
        continue;
      }
      const res = colorToHex(v);
      if (res) {
        el.setAttribute(prop, res.hex);
        if (res.alpha < 1) el.setAttribute(`${prop}-opacity`, String(res.alpha));
      } else {
        el.setAttribute(prop, "none");
      }
    }
    for (const prop of STYLE_PROPS) {
      const v = cs.getPropertyValue(prop);
      if (v && v !== "normal" && v !== "none" && !(prop === "opacity" && v === "1")) el.setAttribute(prop, v);
    }
    el.removeAttribute("style");
    el.removeAttribute("class");
    el.removeAttribute("role");
    el.removeAttribute("tabindex");
    el.removeAttribute("aria-pressed");
    el.removeAttribute("aria-hidden");
    for (const attr of Array.from(el.attributes)) {
      if (attr.name.startsWith("data-") || attr.name.startsWith("on")) el.removeAttribute(attr.name);
    }
  });
  for (const n of skip) n.remove();

  const vb = (svgEl.getAttribute("viewBox") ?? "0 0 1200 300").split(/\s+/).map(Number);
  const [, , w, h] = vb;
  clone.setAttribute("xmlns", SVG_NS);
  clone.setAttribute("width", String(w));
  clone.setAttribute("height", String(h));
  clone.setAttribute("font-family", "Inter, 'Segoe UI', system-ui, sans-serif");
  const bg = document.createElementNS(SVG_NS, "rect");
  bg.setAttribute("x", String(vb[0]));
  bg.setAttribute("y", String(vb[1]));
  bg.setAttribute("width", String(w));
  bg.setAttribute("height", String(h));
  bg.setAttribute("fill", resolveToken("--surface-card", "white"));
  clone.insertBefore(bg, clone.firstChild);
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(clone)}`;
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadArchitectureSvg(svgEl: SVGSVGElement | null, filename = "gatewaypulse-architecture.svg"): boolean {
  try {
    if (!svgEl) return false;
    const text = serializeArchitectureSvg(svgEl);
    triggerDownload(new Blob([text], { type: "image/svg+xml;charset=utf-8" }), filename);
    return true;
  } catch {
    return false;
  }
}

export interface CardExportModel {
  title: string;
  subtitle: string;
  profileLabel: string;
  pills: string[];
  proof: Array<{ value: string; label: string }>;
  footer: string;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export async function exportCardPng(
  svgEl: SVGSVGElement | null,
  model: CardExportModel,
  filename = "gatewaypulse-architecture-card.png",
): Promise<boolean> {
  try {
    if (!svgEl) return false;
    const W = 1400;
    const pad = 48;
    const diagramW = W - pad * 2;
    const vb = (svgEl.getAttribute("viewBox") ?? "0 0 1200 300").split(/\s+/).map(Number);
    const diagramH = Math.round((diagramW * vb[3]) / vb[2]);
    const H = 200 + diagramH + 230;
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = W * scale;
    canvas.height = H * scale;
    const ctx = canvas.getContext("2d");
    if (!ctx) return false;
    ctx.scale(scale, scale);

    const c = {
      canvas: resolveToken("--surface-canvas", "white"),
      card: resolveToken("--surface-card", "white"),
      inset: resolveToken("--surface-inset", "white"),
      ink: resolveToken("--ink-primary", "black"),
      ink2: resolveToken("--ink-secondary", "black"),
      ink3: resolveToken("--ink-muted", "gray"),
      line: resolveToken("--border-subtle", "gray"),
      accentSoft: resolveToken("--accent-primary-soft", "white"),
      accent: resolveToken("--gp-action-bg", "teal"),
      onAccent: resolveToken("--ink-on-accent", "white"),
      passBg: resolveToken("--status-pass-bg", "white"),
      pass: resolveToken("--status-pass-fg", "green"),
    };
    const sans = `"Inter Variable", Inter, "Segoe UI", system-ui, sans-serif`;

    ctx.fillStyle = c.canvas;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = c.card;
    roundRect(ctx, 16, 16, W - 32, H - 32, 18);
    ctx.fill();
    ctx.strokeStyle = c.line;
    ctx.lineWidth = 1;
    ctx.stroke();

    // Masthead
    ctx.fillStyle = c.accent;
    roundRect(ctx, pad, 44, 40, 40, 10);
    ctx.fill();
    ctx.strokeStyle = c.onAccent;
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(pad + 7, 66);
    ctx.lineTo(pad + 13, 66);
    ctx.lineTo(pad + 16, 57);
    ctx.lineTo(pad + 21, 72);
    ctx.lineTo(pad + 25, 64);
    ctx.lineTo(pad + 33, 64);
    ctx.stroke();

    ctx.fillStyle = c.ink;
    ctx.font = `700 30px ${sans}`;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(model.title, pad + 54, 72);
    ctx.fillStyle = c.ink2;
    ctx.font = `500 17px ${sans}`;
    ctx.fillText(model.subtitle, pad, 116);

    let px = pad;
    const pillY = 136;
    ctx.font = `600 13px ${sans}`;
    const pills = [model.profileLabel, ...model.pills];
    pills.forEach((p, i) => {
      const tw = ctx.measureText(p).width + 26;
      ctx.fillStyle = i === 0 ? c.accentSoft : c.passBg;
      roundRect(ctx, px, pillY, tw, 28, 14);
      ctx.fill();
      ctx.fillStyle = i === 0 ? c.ink : c.pass;
      ctx.fillText(p, px + 13, pillY + 19);
      px += tw + 8;
    });

    // Diagram
    const dy = 184;
    ctx.fillStyle = c.inset;
    roundRect(ctx, pad, dy, diagramW, diagramH, 12);
    ctx.fill();
    const svgText = serializeArchitectureSvg(svgEl);
    const url = URL.createObjectURL(new Blob([svgText], { type: "image/svg+xml;charset=utf-8" }));
    const img = await loadImage(url);
    if (img) ctx.drawImage(img, pad, dy, diagramW, diagramH);
    URL.revokeObjectURL(url);

    // Proof band
    const by = dy + diagramH + 36;
    ctx.fillStyle = c.ink3;
    ctx.font = `700 12px ${sans}`;
    ctx.fillText("VERIFIED REAL-WORLD ENGINEERING PROOF", pad, by);
    const cellW = diagramW / model.proof.length;
    model.proof.forEach((p, i) => {
      const x = pad + i * cellW;
      if (i > 0) {
        ctx.strokeStyle = c.line;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, by + 16);
        ctx.lineTo(x, by + 96);
        ctx.stroke();
      }
      ctx.fillStyle = c.ink;
      ctx.font = `700 34px ${sans}`;
      ctx.fillText(p.value, x + (i > 0 ? 20 : 0), by + 58);
      ctx.fillStyle = c.ink2;
      ctx.font = `500 14px ${sans}`;
      ctx.fillText(p.label, x + (i > 0 ? 20 : 0), by + 84);
    });

    ctx.fillStyle = c.ink3;
    ctx.font = `500 12px ${sans}`;
    ctx.fillText(model.footer, pad, H - 40);

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) return false;
    triggerDownload(blob, filename);
    return true;
  } catch {
    return false;
  }
}

export function proofSummaryText(model: CardExportModel): string {
  return [
    `${model.title}: ${model.subtitle}`,
    `Active profile: ${model.profileLabel}`,
    `Verified: ${model.pills.join(" · ")}`,
    "Pipeline: Fault Simulator → Cost Guard & Circuit Breaker → Provider Alpha / Beta / Gamma → SSE & HTTP Trace Collector → 3-Way Fault Isolator + Statistical Eval Calibrator → Repro & Human-Signed Outage Desk",
    "Real-world engineering proof:",
    ...model.proof.map((p) => `  • ${p.value} ${p.label}`),
    model.footer,
  ].join("\n");
}

export async function copyProofSummary(model: CardExportModel): Promise<boolean> {
  return copyText(proofSummaryText(model));
}
