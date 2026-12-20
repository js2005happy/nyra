// 第157批守卫：命令后端（docker/ssh）spawn 前策略 assert（156 批残余）。
// 注入 runner，不调真 docker、不拨真 ssh。
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SANDBOX_CAPABILITY_MATRIX, SandboxPolicyError, defaultSandboxPolicy,
  sandboxCapabilityMatrixMarkdown, type SandboxPolicyDeclaration,
} from "../../src/sandboxPolicy.ts";
import {
  loadCommandBackendConfig, runBackendCommand, runDockerCommand, runSshCommand,
  saveCommandBackendConfig, type ProcessRunner,
} from "../../src/commandBackends.ts";
import { executeTool, newToolContext } from "../../src/tools.ts";

const restrictive: SandboxPolicyDeclaration = defaultSandboxPolicy("workspace-write", false);
const gpuDeny: SandboxPolicyDeclaration = { ...restrictive, gpu: "deny" };
const allAllow: SandboxPolicyDeclaration = {
  network: "allow", files: "unrestricted", credentials: "ambient", process: "host", gpu: "unspecified",
};

function fakeRunner(seen: string[][]): ProcessRunner {
  return async (argv) => { seen.push([...argv]); return { code: 0, stdout: "ok", stderr: "" }; };
}

describe("batch157 command backend sandbox policy", () => {
  test("矩阵含 docker/ssh 两行，ssh 五维全 none，docker gpu none", () => {
    expect(SANDBOX_CAPABILITY_MATRIX.docker.network.enforcement).toBe("kernel");
    expect(SANDBOX_CAPABILITY_MATRIX.docker.gpu.enforcement).toBe("none");
    expect(SANDBOX_CAPABILITY_MATRIX.docker.network.verification).toBe("unverified");
    for (const dim of ["network", "files", "credentials", "process", "gpu"] as const) {
      expect(SANDBOX_CAPABILITY_MATRIX.ssh[dim].enforcement).toBe("none");
    }
    expect(sandboxCapabilityMatrixMarkdown()).toContain("| docker |");
    expect(sandboxCapabilityMatrixMarkdown()).toContain("| ssh |");
  });

  test("docker：显式 gpu=deny 拒绝且 runner 不启动；非显式不阻断", async () => {
    const seen: string[][] = [];
    await expect(runDockerCommand("echo hi", {
      workdir: "/tmp/wd", runner: fakeRunner(seen), policy: gpuDeny, policyExplicit: true,
    })).rejects.toBeInstanceOf(SandboxPolicyError);
    expect(seen.length).toBe(0);
    const r = await runDockerCommand("echo hi", {
      workdir: "/tmp/wd", runner: fakeRunner(seen), policy: gpuDeny, policyExplicit: false,
    });
    expect(r.stdout).toBe("ok");
    expect(seen.length).toBe(1);
    // 显式限制声明 docker 可兑现（gpu 未声明）时放行。
    const r2 = await runDockerCommand("echo hi", {
      workdir: "/tmp/wd", runner: fakeRunner(seen), policy: restrictive, policyExplicit: true,
    });
    expect(r2.stdout).toBe("ok");
  });

  test("docker extraArgs 扩权扫描：--network host/-v/-e 拒绝且不回显值，--network none 放行", async () => {
    const seen: string[][] = [];
    for (const extraArgs of [["--network", "host"], ["--network=host"], ["-v", "/:/host"], ["--privileged"], ["--gpus", "all"]]) {
      await expect(runDockerCommand("echo hi", {
        workdir: "/tmp/wd", runner: fakeRunner(seen), extraArgs,
        policy: gpuDeny, policyExplicit: true,
      })).rejects.toThrow(/扩权旗标|无法兑现/);
    }
    // -e 值含密钥字样：错误只报旗标名，不回显值。
    const err = await runDockerCommand("echo hi", {
      workdir: "/tmp/wd", runner: fakeRunner(seen), extraArgs: ["-e", "TOKEN=supersecretvalue"],
      policy: restrictive, policyExplicit: true,
    }).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("-e");
    expect((err as Error).message).not.toContain("supersecretvalue");
    expect(seen.length).toBe(0);
    const r = await runDockerCommand("echo hi", {
      workdir: "/tmp/wd", runner: fakeRunner(seen), extraArgs: ["--network", "none", "--cpus", "2"],
      policy: restrictive, policyExplicit: true,
    });
    expect(r.stdout).toBe("ok");
    // 非显式声明时 extraArgs 按机主配置原样放行（既有语义）。
    const r2 = await runDockerCommand("echo hi", {
      workdir: "/tmp/wd", runner: fakeRunner(seen), extraArgs: ["--network", "host"],
      policy: restrictive, policyExplicit: false,
    });
    expect(r2.stdout).toBe("ok");
  });

  test("ssh：显式限制声明拒绝且 runner 不启动；全放行声明与非显式放行", async () => {
    const seen: string[][] = [];
    await expect(runSshCommand("echo hi", {
      host: "u@h", runner: fakeRunner(seen), policy: restrictive, policyExplicit: true,
    })).rejects.toBeInstanceOf(SandboxPolicyError);
    expect(seen.length).toBe(0);
    expect((await runSshCommand("echo hi", {
      host: "u@h", runner: fakeRunner(seen), policy: allAllow, policyExplicit: true,
    })).stdout).toBe("ok");
    expect((await runSshCommand("echo hi", {
      host: "u@h", runner: fakeRunner(seen), policy: restrictive, policyExplicit: false,
    })).stdout).toBe("ok");
  });

  test("runBackendCommand 透传：配置 extraArgs 扩权 + 显式声明拒绝；ssh 显式拒绝", async () => {
    const home = mkdtempSync(join(tmpdir(), "nyra-b157-"));
    try {
      const cfg = loadCommandBackendConfig(home);
      cfg.docker.extra_args = ["--network", "host"];
      cfg.ssh.host = "u@example.com";
      saveCommandBackendConfig(home, cfg);
      const seen: string[][] = [];
      await expect(runBackendCommand("docker", "echo hi", {
        home, workdir: "/tmp/wd", deps: { dockerRunner: fakeRunner(seen) },
        policy: restrictive, policyExplicit: true,
      })).rejects.toThrow("扩权旗标");
      await expect(runBackendCommand("ssh", "echo hi", {
        home, workdir: "/tmp/wd", deps: { sshRunner: fakeRunner(seen) },
        policy: restrictive, policyExplicit: true,
      })).rejects.toBeInstanceOf(SandboxPolicyError);
      expect(seen.length).toBe(0);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  test("toolShell 分发：ctx.sandbox.policy 显式 gpu=deny 时 docker 不启动；注入后端同口径", async () => {
    const prev = process.env["NYRA_SANDBOX_POLICY"];
    delete process.env["NYRA_SANDBOX_POLICY"];
    const wd = mkdtempSync(join(tmpdir(), "nyra-b157-wd-"));
    const home = mkdtempSync(join(tmpdir(), "nyra-b157-home-"));
    try {
      const seen: string[][] = [];
      const ctx = newToolContext({
        workdir: wd, home, mode: "full", interactive: false,
        commandBackend: "docker",
        commandBackendDeps: { dockerRunner: fakeRunner(seen) },
        sandbox: { backend: "local", mode: "workspace-write", allowNet: false, policy: { gpu: "deny" } },
      });
      const out = await executeTool("shell", { command: "echo hi", timeout: 10 }, ctx);
      expect(out).toContain("错误");
      expect(out).toContain("gpu");
      expect(seen.length).toBe(0);
      // 无显式声明时 docker 照常跑。
      const ctx2 = newToolContext({
        workdir: wd, home, mode: "full", interactive: false,
        commandBackend: "docker",
        commandBackendDeps: { dockerRunner: fakeRunner(seen) },
        sandbox: { backend: "local", mode: "workspace-write", allowNet: false },
      });
      expect(await executeTool("shell", { command: "echo hi", timeout: 10 }, ctx2)).toContain("ok");
      expect(seen.length).toBe(1);
      // 注入后端 + 显式限制声明：按 none 校验拒绝，runCommand 不调用。
      let called = 0;
      const ctx3 = newToolContext({
        workdir: wd, home, mode: "full", interactive: false,
        backend: { name: "fake", runCommand: () => { called++; return "ran"; } },
        sandbox: { backend: "local", mode: "workspace-write", allowNet: false, policy: { network: "deny" } },
      });
      const out3 = await executeTool("shell", { command: "echo hi", timeout: 10 }, ctx3);
      expect(out3).toContain("错误");
      expect(called).toBe(0);
    } finally {
      if (prev === undefined) delete process.env["NYRA_SANDBOX_POLICY"];
      else process.env["NYRA_SANDBOX_POLICY"] = prev;
      rmSync(wd, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });
});
