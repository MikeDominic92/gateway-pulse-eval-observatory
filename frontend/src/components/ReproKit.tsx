import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, FileJson, Megaphone, SquareTerminal, Code2 } from "lucide-react";
import { copyText, cx } from "./ui";
import { useToast } from "./Toast";
import { buildCurlRepro, buildPythonSnippet, buildStatusUpdate, buildTraceExport, downloadText, type ReproContext } from "../lib/repro";

type ActionId = "curl" | "python" | "status" | "json";

interface Action {
  id: ActionId;
  label: string;
  done: string;
  icon: ReactNode;
  run: (ctx: ReproContext) => Promise<{ ok: boolean; note: string }>;
}

const ACTIONS: Action[] = [
  {
    id: "curl",
    label: "Copy cURL Repro",
    done: "Copied",
    icon: <SquareTerminal size={16} aria-hidden="true" />,
    run: async (ctx) => ({ ok: await copyText(buildCurlRepro(ctx)), note: "cURL repro" }),
  },
  {
    id: "python",
    label: "Copy Python SDK Snippet",
    done: "Copied",
    icon: <Code2 size={16} aria-hidden="true" />,
    run: async (ctx) => ({ ok: await copyText(buildPythonSnippet(ctx)), note: "Python retry and fallback snippet" }),
  },
  {
    id: "status",
    label: "Copy Status Update",
    done: "Copied",
    icon: <Megaphone size={16} aria-hidden="true" />,
    run: async (ctx) => ({ ok: await copyText(buildStatusUpdate(ctx)), note: "Developer status update" }),
  },
  {
    id: "json",
    label: "Export Trace JSON",
    done: "Exported",
    icon: <FileJson size={16} aria-hidden="true" />,
    run: async (ctx) => {
      const out = await buildTraceExport(ctx);
      const ok = downloadText(out.filename, out.json);
      return { ok, note: `${out.filename} with SHA-256 ${out.digest.slice(0, 12)}` };
    },
  },
];

/** Four one-click developer artifacts for a trace. Inline "Copied" feedback, failure falls back to a toast. */
export function ReproKit({ ctx, testIdPrefix, className }: { ctx: ReproContext | null; testIdPrefix: string; className?: string }) {
  const [done, setDone] = useState<ActionId | null>(null);
  const [announce, setAnnounce] = useState("");
  const timer = useRef<number | null>(null);
  const toast = useToast();

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  return (
    <div className={cx("grid grid-cols-2 gap-2", className)} role="group" aria-label="Developer repro kit" data-testid={`${testIdPrefix}`}>
      {ACTIONS.map((a) => {
        const isDone = done === a.id;
        return (
          <button
            key={a.id}
            type="button"
            disabled={!ctx}
            data-testid={`${testIdPrefix}-${a.id}`}
            data-state={isDone ? "done" : "idle"}
            onClick={async () => {
              if (!ctx) return;
              let res: { ok: boolean; note: string };
              try {
                res = await a.run(ctx);
              } catch {
                res = { ok: false, note: a.label };
              }
              if (!res.ok) {
                toast.push(`${a.label}: the browser blocked it. Select the text in the panel and copy manually.`, "warn");
                return;
              }
              setDone(a.id);
              setAnnounce(`${res.note} ${a.done.toLowerCase()}`);
              if (timer.current !== null) window.clearTimeout(timer.current);
              timer.current = window.setTimeout(() => setDone(null), 1800);
            }}
            className={cx(
              "gp-press inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-start gap-2 rounded-m border px-3 text-left text-[0.8125rem] font-semibold leading-tight disabled:cursor-not-allowed disabled:text-ink-3",
              isDone ? "border-transparent bg-pass-bg text-pass" : "border-control bg-card text-ink hover:bg-inset",
            )}
          >
            <span className="shrink-0">{isDone ? <Check size={16} aria-hidden="true" /> : a.icon}</span>
            <span className="min-w-0">{isDone ? a.done : a.label}</span>
          </button>
        );
      })}
      <span className="sr-only" aria-live="polite">
        {announce}
      </span>
    </div>
  );
}
