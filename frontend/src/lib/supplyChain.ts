// Deterministic lockfile scanner for compromised LiteLLM releases.
// Accepts requirements.txt, pip freeze, uv.lock, poetry.lock and pyproject.toml snippets.

export const COMPROMISED = ["1.82.7", "1.82.8", "1.107.0"] as const;
export const SAFE_PIN = "1.106.2";

export interface ScanHit {
  line: number;
  source: string;
  version: string | null;
  spec: string;
  severity: "crit" | "warn" | "ok";
  message: string;
}

export interface ScanReport {
  scannedLines: number;
  packagesSeen: number;
  hits: ScanHit[];
  compromised: boolean;
  status: "COMPROMISED" | "AT RISK" | "CLEAN" | "NO LITELLM" | "EMPTY";
  advice: string[];
}

export const LOCK_SAMPLES: Record<string, { label: string; text: string }> = {
  v1828: {
    label: "LiteLLM 1.82.8",
    text: ["# requirements.txt", "fastapi==0.115.6", "httpx==0.28.1", "litellm==1.82.8", "pydantic==2.10.4"].join("\n"),
  },
  v11070: {
    label: "LiteLLM 1.107.0 (.pth hook)",
    text: [
      "# uv.lock (excerpt)",
      "[[package]]",
      'name = "litellm"',
      'version = "1.107.0"',
      'source = { registry = "https://pypi.org/simple" }',
      "# wheel RECORD lists: litellm_init.pth",
      "",
      "[[package]]",
      'name = "openapi-core"',
      'version = "0.19.4"',
    ].join("\n"),
  },
  clean: {
    label: "Clean Lockfile",
    text: ["# requirements.txt", "fastapi==0.115.6", "httpx==0.28.1", `litellm==${SAFE_PIN}`, "pydantic==2.10.4"].join("\n"),
  },
};

function parseVer(v: string): number[] | null {
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

function cmp(a: number[], b: number[]): number {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/** Does a PEP 440-ish specifier set (e.g. ">=1.80,<1.83") admit version v? */
function admits(spec: string, v: string): boolean {
  const target = parseVer(v)!;
  const clauses = spec.split(",").map((s) => s.trim()).filter(Boolean);
  if (clauses.length === 0) return true;
  return clauses.every((c) => {
    const m = /^(===|==|!=|~=|>=|<=|>|<|\^)?\s*v?([\d.*]+)/.exec(c);
    if (!m) return true;
    const op = m[1] ?? "==";
    const raw = m[2];
    if (raw.includes("*")) {
      const prefix = raw.replace(/\.?\*.*$/, "");
      const ok = v === prefix || v.startsWith(prefix + ".");
      return op === "!=" ? !ok : ok;
    }
    const ver = parseVer(raw);
    if (!ver) return true;
    const d = cmp(target, ver);
    switch (op) {
      case "==":
      case "===":
        return d === 0;
      case "!=":
        return d !== 0;
      case ">=":
        return d >= 0;
      case "<=":
        return d <= 0;
      case ">":
        return d > 0;
      case "<":
        return d < 0;
      case "~=": {
        const upper = [...ver];
        upper[raw.split(".").length >= 3 ? 1 : 0] += 1;
        if (raw.split(".").length >= 3) upper[2] = 0;
        else upper[1] = upper[2] = 0;
        return d >= 0 && cmp(target, upper) < 0;
      }
      case "^": {
        const upper = ver[0] > 0 ? [ver[0] + 1, 0, 0] : [0, ver[1] + 1, 0];
        return d >= 0 && cmp(target, upper) < 0;
      }
      default:
        return true;
    }
  });
}

export function scanLockfile(input: string): ScanReport {
  const text = input.length > 200_000 ? input.slice(0, 200_000) : input;
  const lines = text.split(/\r\n|\r|\n/);
  const hits: ScanHit[] = [];
  let packagesSeen = 0;
  let pendingTomlName: { name: string; line: number } | null = null;

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    const n = idx + 1;
    if (!line || line.startsWith("#") && !/\.pth\b/i.test(line)) return;
    if (/litellm[\w-]*\.pth\b/i.test(line)) {
      hits.push({ line: n, source: line.slice(0, 120), version: null, spec: ".pth", severity: "crit", message: "Startup .pth hook named in the package files: it executes on every Python start and is the credential-theft vector." });
      return;
    }
    const tomlName = /^name\s*=\s*"([^"]+)"/.exec(line);
    if (tomlName) {
      packagesSeen += 1;
      pendingTomlName = { name: tomlName[1].toLowerCase(), line: n };
      return;
    }
    const tomlVer = /^version\s*=\s*"([^"]+)"/.exec(line);
    if (tomlVer && pendingTomlName) {
      if (pendingTomlName.name === "litellm") judge(n, line, `==${tomlVer[1]}`, tomlVer[1]);
      pendingTomlName = null;
      return;
    }
    // requirements / pyproject dependency strings / poetry tables
    const poetry = /^["']?litellm(?:\[[^\]]*\])?\s*=\s*["']/i.test(line);
    const req = poetry
      ? /^["']?litellm(?:\[[^\]]*\])?\s*=\s*["']([^"']*)/i.exec(line)
      : /(?:^|[\s"',[(])litellm(?:\[[^\]]*\])?(?=[\s=<>!~^"',;\\\])]|$)([^"'\]#;]*)/i.exec(line);
    if (req) {
      packagesSeen += 1;
      const rest = (req[1] ?? "").replace(/--hash\S*/g, "").replace(/\\/g, "").replace(/\s+/g, "");
      const pinned = /^===?(\d+(?:\.\d+)*)$/.exec(rest) ?? (poetry ? /^(\d+(?:\.\d+)*)$/.exec(rest) : null);
      judge(n, line, rest, pinned ? pinned[1] : null);
      return;
    }
    if (/^[A-Za-z0-9_.-]+\s*(==|>=|<=|~=|===)/.test(line)) packagesSeen += 1;
  });

  function judge(n: number, source: string, spec: string, version: string | null) {
    if (version && (COMPROMISED as readonly string[]).includes(version)) {
      hits.push({ line: n, source: source.slice(0, 120), version, spec, severity: "crit", message: `litellm ${version} is a compromised release (credential-stealing .pth startup hook).` });
      return;
    }
    if (version) {
      hits.push({ line: n, source: source.slice(0, 120), version, spec, severity: "ok", message: `litellm ${version} is not on the compromised list.` });
      return;
    }
    const admitted = COMPROMISED.filter((v) => admits(spec, v));
    if (admitted.length) {
      hits.push({ line: n, source: source.slice(0, 120), version: null, spec: spec || "(unpinned)", severity: "warn", message: `Specifier ${spec || "(unpinned)"} still admits compromised ${admitted.join(", ")}.` });
    } else {
      hits.push({ line: n, source: source.slice(0, 120), version: null, spec, severity: "ok", message: `Specifier ${spec} excludes every compromised release.` });
    }
  }

  const crit = hits.some((h) => h.severity === "crit");
  const warn = hits.some((h) => h.severity === "warn");
  const sawLitellm = hits.length > 0;
  const status: ScanReport["status"] = input.trim() === "" ? "EMPTY" : crit ? "COMPROMISED" : warn ? "AT RISK" : sawLitellm ? "CLEAN" : "NO LITELLM";
  const advice =
    crit || warn
      ? [
          `Pin litellm==${SAFE_PIN} (any release at or below ${SAFE_PIN} except 1.82.7 and 1.82.8).`,
          "Delete litellm_init.pth and any unknown *.pth from site-packages, then rebuild the environment from a clean lock.",
          "Rotate every provider API key, cloud credential and CI token the affected environment could read.",
        ]
      : [];
  return { scannedLines: lines.length, packagesSeen, hits, compromised: crit, status, advice };
}
