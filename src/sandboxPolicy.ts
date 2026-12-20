// src/sandboxPolicy.ts — 第133/155批统一沙箱策略层（叶模块零依赖）：五维声明+能力矩阵+缺口校验+声明解析（config 对象/CLI 串，严格拒绝未知），兑现不了 fail-closed。GPU 无后端管、Windows 真机未验，如实记矩阵。

export type SandboxPolicyLevel = "bwrap" | "seatbelt" | "jobobject" | "tool-level" | "docker" | "ssh" | "e2b" | "none";
export type SandboxPolicyMode = "read-only" | "workspace-write" | "danger-full-access";

export interface SandboxPolicyDeclaration {
    network: "deny" | "allow";
    files: "read-only" | "workspace-write" | "unrestricted";
    credentials: "none" | "explicit-env" | "broker" | "ambient";
    process: "isolated" | "limited" | "host";
    gpu: "deny" | "allow" | "unspecified";
}

export type SandboxPolicyDimension = keyof SandboxPolicyDeclaration;

export type SandboxEnforcement = "kernel" | "tool" | "none";
export type SandboxVerification = "verified" | "ci-only" | "unverified";

export interface SandboxCapability {
  enforcement: SandboxEnforcement;
  verification: SandboxVerification;
  note: string;
}

export type SandboxCapabilityRow = Record<SandboxPolicyDimension, SandboxCapability>;

const cap = (enforcement: SandboxEnforcement, verification: SandboxVerification, note: string): SandboxCapability =>
  Object.freeze({ enforcement, verification, note });

export const SANDBOX_CAPABILITY_MATRIX: Readonly<Record<SandboxPolicyLevel, SandboxCapabilityRow>> = Object.freeze({
  bwrap: Object.freeze({
    network: cap("kernel", "verified", "--unshare-net 断网"),
    files: cap("kernel", "verified", "工作区 bind、系统 ro-bind"),
    credentials: cap("tool", "verified", "环境白名单+显式变量"),
    process: cap("kernel", "verified", "独立 pid ns + --die-with-parent"),
    gpu: cap("none", "unverified", "不管 GPU 设备"),
  }),
  seatbelt: Object.freeze({
    network: cap("kernel", "ci-only", "SBPL 默认只放 localhost"),
    files: cap("kernel", "ci-only", "SBPL 只放工作区+临时目录写"),
    credentials: cap("tool", "ci-only", "子进程环境白名单+显式变量"),
    process: cap("kernel", "ci-only", "SBPL process 最小集"),
    gpu: cap("none", "unverified", "SBPL 不管 GPU 设备"),
  }),
  jobobject: Object.freeze({
    network: cap("tool", "ci-only", "命令名黑名单（可绕）；真机未验"),
    files: cap("tool", "ci-only", "不管文件靠 containment；真机未验"),
    credentials: cap("tool", "ci-only", "子进程环境白名单+显式变量"),
    process: cap("kernel", "ci-only", "随作业死+进程上限；真机未验"),
    gpu: cap("none", "unverified", "不管 GPU 设备"),
  }),
  "tool-level": Object.freeze({
    network: cap("tool", "verified", "工具级拦联网工具"),
    files: cap("tool", "verified", "containment+黑名单+审批"),
    credentials: cap("tool", "verified", "子进程环境白名单+显式变量"),
    process: cap("none", "verified", "宿主机进程面，无隔离"),
    gpu: cap("none", "unverified", "不管 GPU 设备"),
  }),
  // 第157批：docker 真机未验记 unverified；ssh 远端裸跑五维全 none。
  docker: Object.freeze({
    network: cap("kernel", "unverified", "--network none 断网；extraArgs 扩权扫描"),
    files: cap("kernel", "unverified", "只 bind 工作区（read-only 时 :ro）"),
    credentials: cap("tool", "unverified", "子进程环境白名单；extraArgs -e 扫描"),
    process: cap("kernel", "unverified", "容器进程隔离"),
    gpu: cap("none", "unverified", "不管 GPU 设备"),
  }),
  ssh: Object.freeze({
    network: cap("none", "unverified", "远端主机网络，不管"),
    files: cap("none", "unverified", "远端主机文件面，不管"),
    credentials: cap("none", "unverified", "远端 ambient 凭据，不管"),
    process: cap("none", "unverified", "远端主机进程面，无隔离"),
    gpu: cap("none", "unverified", "不管 GPU 设备"),
  }),
  e2b: Object.freeze({
    network: cap("none", "unverified", "执行未接线"),
    files: cap("none", "unverified", "执行未接线"),
    credentials: cap("none", "unverified", "执行未接线"),
    process: cap("none", "unverified", "执行未接线"),
    gpu: cap("none", "unverified", "不管 GPU 设备"),
  }),
  none: Object.freeze({
    network: cap("none", "unverified", "沙箱未生效"),
    files: cap("none", "unverified", "沙箱未生效"),
    credentials: cap("none", "unverified", "沙箱未生效"),
    process: cap("none", "unverified", "沙箱未生效"),
    gpu: cap("none", "unverified", "沙箱未生效"),
  }),
});

export const SANDBOX_POLICY_DIMENSIONS: readonly SandboxPolicyDimension[] =
  ["network", "files", "credentials", "process", "gpu"];

export function defaultSandboxPolicy(mode: SandboxPolicyMode, allowNet: boolean): SandboxPolicyDeclaration {
  if (mode === "danger-full-access") {
    return { network: "allow", files: "unrestricted", credentials: "ambient", process: "host", gpu: "unspecified" };
  }
  return {
    network: allowNet ? "allow" : "deny",
    files: mode,
    credentials: "explicit-env",
    process: "isolated",
    gpu: "unspecified",
  };
}

function isRestrictive(dim: SandboxPolicyDimension, decl: SandboxPolicyDeclaration): boolean {
  switch (dim) {
    case "network": return decl.network === "deny";
    case "files": return decl.files !== "unrestricted";
    case "credentials": return decl.credentials !== "ambient";
    case "process": return decl.process !== "host";
    case "gpu": return decl.gpu === "deny";
  }
}

export interface SandboxPolicyGap {
  dimension: SandboxPolicyDimension;
  requested: string;
  enforcement: SandboxEnforcement;
  verification: SandboxVerification;
  message: string;
}

export interface SandboxPolicyValidation {
  ok: boolean;
  level: SandboxPolicyLevel;
  gaps: SandboxPolicyGap[];
}

export function validateSandboxPolicy(
  decl: SandboxPolicyDeclaration,
  level: SandboxPolicyLevel,
  opts?: { requireKernel?: boolean },
): SandboxPolicyValidation {
  const row = SANDBOX_CAPABILITY_MATRIX[level];
  const gaps: SandboxPolicyGap[] = [];
  for (const dim of SANDBOX_POLICY_DIMENSIONS) {
    if (!isRestrictive(dim, decl)) continue;
    const c = row[dim];
    if (c.enforcement === "none") {
      gaps.push({
        dimension: dim, requested: decl[dim], enforcement: c.enforcement, verification: c.verification,
        message: `${dim} 声明 ${decl[dim]}，但后端 ${level} 完全不管这一维（${c.note}）`,
      });
    } else if (opts?.requireKernel === true && c.enforcement === "tool") {
      gaps.push({
        dimension: dim, requested: decl[dim], enforcement: c.enforcement, verification: c.verification,
        message: `${dim} 声明 ${decl[dim]} 且要求内核级强制，但后端 ${level} 只有工具级规则（${c.note}）`,
      });
    }
  }
  return { ok: gaps.length === 0, level, gaps };
}

export class SandboxPolicyError extends Error {
  readonly gaps: SandboxPolicyGap[];
  constructor(level: SandboxPolicyLevel, gaps: SandboxPolicyGap[]) {
    super(`沙箱策略无法兑现（后端 ${level}，fail-closed，不静默降级）：${gaps.map((g) => g.message).join("；")}`);
    this.name = "SandboxPolicyError";
    this.gaps = gaps;
  }
}

export function assertSandboxPolicy(
  decl: SandboxPolicyDeclaration,
  level: SandboxPolicyLevel,
  opts?: { requireKernel?: boolean },
): SandboxPolicyValidation {
  const v = validateSandboxPolicy(decl, level, opts);
  if (!v.ok) throw new SandboxPolicyError(level, v.gaps);
  return v;
}

export function describeSandboxPolicy(
  decl: SandboxPolicyDeclaration,
  level: SandboxPolicyLevel,
  opts?: { requireKernel?: boolean },
): string {
  const v = validateSandboxPolicy(decl, level, opts);
  const head = `策略 network=${decl.network} files=${decl.files} credentials=${decl.credentials} process=${decl.process} gpu=${decl.gpu}`;
  if (v.ok) return `${head}；后端 ${level} 可兑现`;
  return `${head}；后端 ${level} 有 ${v.gaps.length} 处缺口：${v.gaps.map((g) => g.dimension).join("/")}`;
}

export function sandboxCapabilityMatrixMarkdown(): string {
  const levels: SandboxPolicyLevel[] = ["bwrap", "seatbelt", "jobobject", "tool-level", "docker", "ssh", "e2b"];
  const lines = [
    "| 后端 | network | files | credentials | process | gpu |",
    "|---|---|---|---|---|---|",
  ];
  for (const level of levels) {
    const row = SANDBOX_CAPABILITY_MATRIX[level];
    const cells = SANDBOX_POLICY_DIMENSIONS.map((d) => `${row[d].enforcement}（${row[d].verification}）`);
    lines.push(`| ${level} | ${cells.join(" | ")} |`);
  }
  return lines.join("\n");
}

export const SANDBOX_POLICY_VALUES: Readonly<Record<SandboxPolicyDimension, readonly string[]>> = Object.freeze({
  network: ["deny", "allow"],
  files: ["read-only", "workspace-write", "unrestricted"],
  credentials: ["none", "explicit-env", "broker", "ambient"],
  process: ["isolated", "limited", "host"],
  gpu: ["deny", "allow", "unspecified"],
});

/** 第155批：严格解析用户自选声明（config.sandbox_policy 对象），未知键/非法值/非字符串一律抛错，不静默忽略；未给维度沿用 base。 */
export function parseSandboxPolicyDeclaration(raw: unknown, base: SandboxPolicyDeclaration): SandboxPolicyDeclaration {
  if (raw === undefined || raw === null) return { ...base };
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("sandbox_policy 须为对象，如 {\"network\":\"deny\",\"gpu\":\"deny\"}");
  const out: Record<string, string> = { ...base };
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(SANDBOX_POLICY_DIMENSIONS as readonly string[]).includes(k)) {
      throw new Error(`sandbox_policy 未知维度 ${k}（可选：${SANDBOX_POLICY_DIMENSIONS.join("/")}）`);
    }
    const allowed = SANDBOX_POLICY_VALUES[k as SandboxPolicyDimension];
    if (typeof v !== "string" || !allowed.includes(v)) {
      throw new Error(`sandbox_policy.${k} 非法值 ${JSON.stringify(v)}（可选：${allowed.join("/")}）`);
    }
    out[k] = v;
  }
  return out as unknown as SandboxPolicyDeclaration;
}

/** 第155批：CLI/环境变量串形如 network=deny,gpu=deny；空串沿用 base，重复维度/缺等号明示抛错。 */
export function parseSandboxPolicySpec(spec: string, base: SandboxPolicyDeclaration): SandboxPolicyDeclaration {
  const trimmed = spec.trim();
  if (!trimmed) return { ...base };
  const obj: Record<string, string> = {};
  for (const part of trimmed.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) throw new Error(`sandbox policy 片段非法：${part}（须为 维度=值）`);
    const k = part.slice(0, eq).trim();
    if (k in obj) throw new Error(`sandbox policy 维度重复：${k}`);
    obj[k] = part.slice(eq + 1).trim();
  }
  return parseSandboxPolicyDeclaration(obj, base);
}
