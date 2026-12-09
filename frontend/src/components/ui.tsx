import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { Select } from "@base-ui/react/select";
import { Switch } from "@base-ui/react/switch";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Radio } from "@base-ui/react/radio";
import { Check, ChevronsUpDown, Copy, CheckCheck } from "lucide-react";
import { useToast } from "./Toast";

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

type Variant = "primary" | "secondary" | "ghost" | "soft";

const VARIANTS: Record<Variant, string> = {
  primary:
    "gp-action bg-action text-on-accent border border-transparent hover:bg-action-hover disabled:cursor-not-allowed disabled:bg-inset disabled:text-ink-3 disabled:border-line",
  secondary:
    "bg-card text-ink border border-control hover:bg-inset disabled:cursor-not-allowed disabled:text-ink-3",
  soft: "bg-accent-soft text-ink border border-transparent hover:border-control",
  ghost: "bg-transparent text-ink-2 border border-transparent hover:bg-inset hover:text-ink",
};

export interface ButtonProps extends ComponentProps<"button"> {
  variant?: Variant;
  icon?: ReactNode;
  compact?: boolean;
}

export function Button({ variant = "secondary", icon, compact, className, children, type = "button", ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx(
        "gp-press inline-flex min-h-11 min-w-11 cursor-pointer select-none items-center justify-center gap-2 rounded-m text-sm font-semibold leading-tight",
        // Leading icon side sits 2px tighter than the text side so icon plus label read optically centered.
        icon && children ? (compact ? "pl-2.5 pr-3" : "pl-3.5 pr-4") : compact ? "px-3" : "px-4",
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
}

export function Card({ className, children, ...rest }: Omit<ComponentProps<"section">, "ref">) {
  return (
    <section className={cx("surface-matte rounded-l", className)} {...rest}>
      {children}
    </section>
  );
}

export function CardHeader({
  title,
  eyebrow,
  description,
  actions,
  id,
}: {
  title: ReactNode;
  eyebrow?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  id?: string;
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-line px-4 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
      <div className="min-w-0 sm:flex-1">
        {eyebrow ? <p className="font-code text-[0.6875rem] leading-4 text-ink-3">{eyebrow}</p> : null}
        <h2 id={id} className="font-head text-[0.9375rem] font-semibold leading-snug text-ink">
          {title}
        </h2>
        {description ? <p className="mt-0.5 text-[0.8125rem] leading-snug text-ink-2">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2 sm:justify-end">{actions}</div> : null}
    </div>
  );
}

export type Tone = "pass" | "warn" | "block" | "neutral" | "accent";

const TONES: Record<Tone, string> = {
  pass: "bg-pass-bg text-pass",
  warn: "bg-warn-bg text-warn",
  block: "bg-block-bg text-block",
  neutral: "bg-inset text-ink-2",
  accent: "bg-accent-soft text-ink",
};

const DOTS: Record<Tone, string> = {
  pass: "bg-pass",
  warn: "bg-warn",
  block: "bg-block",
  neutral: "bg-ink-3",
  accent: "bg-accent-ink",
};

export function Pill({
  tone = "neutral",
  children,
  dot,
  className,
  ...rest
}: { tone?: Tone; children: ReactNode; dot?: boolean; className?: string } & ComponentProps<"span">) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 whitespace-nowrap rounded-s px-1.5 py-0.5 text-xs font-semibold leading-4 tabular-nums",
        TONES[tone],
        className,
      )}
      {...rest}
    >
      {dot ? <span aria-hidden="true" className={cx("size-1.5 shrink-0 rounded-[1px]", DOTS[tone])} /> : null}
      {children}
    </span>
  );
}

export function StatusDot({ tone, className }: { tone: Tone; className?: string }) {
  return <span aria-hidden="true" className={cx("inline-block size-2 shrink-0 rounded-[1px]", DOTS[tone], className)} />;
}

/** One readout cell inside the telemetry ticker strip (hairlines come from the strip's gap-px grid). */
export function TickerCell({
  label,
  value,
  hint,
  tone,
  testId,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  hint?: ReactNode;
  tone?: Tone;
  testId?: string;
  className?: string;
}) {
  return (
    <div className={cx("min-w-0 bg-card px-3 py-2.5 sm:px-4", className)} data-testid={testId}>
      <p className="flex items-center gap-1.5 truncate text-xs font-medium text-ink-3">
        {tone && tone !== "neutral" ? <StatusDot tone={tone} className="size-1.5" /> : null}
        {label}
      </p>
      <p
        className={cx(
          "gp-readout mt-0.5 truncate text-base font-medium leading-6 md:text-[1.0625rem]",
          tone === "pass" ? "text-pass" : tone === "warn" ? "text-warn" : tone === "block" ? "text-block" : "text-ink",
        )}
      >
        {value}
      </p>
      {hint ? <p className="text-[0.6875rem] leading-4 break-words text-ink-3 tabular-nums">{hint}</p> : null}
    </div>
  );
}

export interface SelectOption<V extends string> {
  value: V;
  label: string;
  hint?: string;
}

export function UiSelect<V extends string>({
  value,
  onChange,
  options,
  label,
  hideLabel,
  className,
  testId,
  triggerClassName,
}: {
  value: V;
  onChange: (v: V) => void;
  options: Array<SelectOption<V>>;
  label: string;
  hideLabel?: boolean;
  className?: string;
  testId?: string;
  triggerClassName?: string;
}) {
  return (
    <div className={cx("flex min-w-0 flex-col gap-1", className)}>
      <Select.Root
        items={options.map((o) => ({ value: o.value, label: o.label }))}
        value={value}
        onValueChange={(v) => {
          if (v !== null) onChange(v as V);
        }}
      >
        <Select.Label className={hideLabel ? "sr-only" : "gp-label"}>{label}</Select.Label>
        <Select.Trigger
          data-testid={testId}
          className={cx(
            "gp-press flex min-h-11 w-full min-w-11 cursor-pointer items-center justify-between gap-2 rounded-m border border-control bg-card px-3 text-left text-sm font-medium text-ink hover:bg-inset lg:min-h-10",
            triggerClassName,
          )}
        >
          <Select.Value className="min-w-0 truncate" />
          <Select.Icon className="shrink-0 text-ink-3">
            <ChevronsUpDown size={16} aria-hidden="true" />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Positioner className="z-50" sideOffset={4} alignItemWithTrigger={false}>
            <Select.Popup className="gp-pop min-w-[var(--anchor-width)] max-w-[calc(100vw-1.5rem)] origin-[var(--transform-origin)] surface-glass rounded-l border p-1 text-ink outline-none focus-visible:outline-2 focus-visible:outline-ring">
              <Select.List className="max-h-[min(22rem,var(--available-height))] overflow-y-auto">
                {options.map((o) => (
                  <Select.Item
                    key={o.value}
                    value={o.value}
                    className="grid min-h-11 cursor-pointer grid-cols-[1rem_1fr] items-center gap-2 rounded-[2px] px-2.5 py-1.5 text-sm text-ink outline-none select-none data-[highlighted]:bg-accent-soft"
                  >
                    <Select.ItemIndicator className="col-start-1 text-accent-ink">
                      <Check size={14} aria-hidden="true" />
                    </Select.ItemIndicator>
                    <span className="col-start-2 flex min-w-0 flex-col">
                      <Select.ItemText className="truncate font-medium">{o.label}</Select.ItemText>
                      {o.hint ? <span className="truncate text-xs text-ink-3">{o.hint}</span> : null}
                    </span>
                  </Select.Item>
                ))}
              </Select.List>
            </Select.Popup>
          </Select.Positioner>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}

export function UiSwitch({
  checked,
  onChange,
  label,
  description,
  testId,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  description?: string;
  testId?: string;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-m border border-line bg-card px-3 py-1">
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink">{label}</span>
        {description ? <span className="block text-xs text-ink-3">{description}</span> : null}
      </span>
      <Switch.Root
        checked={checked}
        onCheckedChange={(v) => onChange(v)}
        data-testid={testId}
        className="gp-press relative inline-flex h-11 w-12 shrink-0 cursor-pointer items-center rounded-m p-0 outline-offset-2"
      >
        <span
          aria-hidden="true"
          className={cx(
            "absolute inset-x-1 top-1/2 h-5 -translate-y-1/2 rounded-s border transition-colors",
            checked ? "border-transparent bg-action" : "border-control bg-inset",
          )}
        />
        <Switch.Thumb
          className={cx(
            "relative z-10 ml-1.5 h-3.5 w-4 rounded-[2px] transition-transform duration-150",
            checked ? "translate-x-4 bg-on-accent" : "translate-x-0 bg-ink-3",
          )}
        />
      </Switch.Root>
    </label>
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall back below */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.width = "1px";
    ta.style.height = "1px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function CopyButton({ text, label, testId }: { text: string; label: string; testId?: string }) {
  const [done, setDone] = useState(false);
  const toast = useToast();
  return (
    <Button
      compact
      variant="secondary"
      data-testid={testId}
      aria-label={label}
      icon={done ? <CheckCheck size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
      onClick={async () => {
        const ok = await copyText(text);
        setDone(true);
        window.setTimeout(() => setDone(false), 1600);
        toast.push(ok ? `${label}: copied to clipboard` : `${label}: select the text to copy manually`, ok ? "pass" : "warn");
      }}
    >
      <span>{done ? "Copied" : "Copy"}</span>
    </Button>
  );
}

export function Meter({
  value,
  max = 1,
  tone = "accent",
  label,
}: {
  value: number;
  max?: number;
  tone?: Tone;
  label: string;
}) {
  const pct = Math.max(0, Math.min(1, max === 0 ? 0 : value / max));
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={Number(value.toFixed(4))}
      className="h-1.5 w-full overflow-hidden rounded-[1px] bg-inset"
    >
      <div className={cx("h-full", DOTS[tone])} style={{ width: `${(pct * 100).toFixed(2)}%` }} />
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="rounded-l border border-line bg-card px-4 py-6 text-center text-sm text-ink-2">{children}</p>;
}

export function CodeBlock({ code, label, testId }: { code: string; label: string; testId?: string }) {
  return (
    <pre
      aria-label={label}
      data-testid={testId}
      tabIndex={0}
      className="gp-scroll-x max-h-96 rounded-m border border-line bg-inset p-3 font-code text-[0.75rem] leading-relaxed text-ink tabular-nums"
    >
      <code>{code}</code>
    </pre>
  );
}

/** Segmented single-choice control on Base UI RadioGroup (keyboard arrows, roving focus, 44px targets). */
export function Segmented<V extends string | number>({
  value,
  onChange,
  options,
  label,
  testId,
  className,
}: {
  value: V;
  onChange: (v: V) => void;
  options: Array<{ value: V; label: string }>;
  label: string;
  testId?: string;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={cx("flex min-w-0 flex-col gap-1", className)}>
      <span id={id} className="gp-label">
        {label}
      </span>
      <RadioGroup
        aria-labelledby={id}
        value={value}
        onValueChange={(v) => onChange(v as V)}
        data-testid={testId}
        className="gp-seg-track grid auto-cols-fr grid-flow-col"
      >
        {options.map((o) => (
          <Radio.Root
            key={String(o.value)}
            value={o.value}
            data-testid={testId ? `${testId}-${o.value}` : undefined}
            className={cx(
              "gp-press gp-seg-item gp-readout relative inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center bg-transparent text-sm text-ink-2 hover:bg-card hover:text-ink data-[checked]:bg-accent-soft data-[checked]:font-semibold data-[checked]:text-ink lg:min-h-10",
            )}
          >
            {o.label}
            <Radio.Indicator className="absolute inset-x-3 bottom-1 h-0.5 rounded-[1px] bg-accent" />
          </Radio.Root>
        ))}
      </RadioGroup>
    </div>
  );
}
