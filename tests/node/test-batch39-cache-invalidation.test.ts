// tests/node/test-batch39-cache-invalidation.test.ts — 进程内缓存失效守卫（第 39 批）。
// 纪律：负结果不缓存（外部状态补齐后下一次即生效）、外部可变文件按签名失效、
// TTL 类用注入时钟；不断墙钟（第 33 批纪律）。
import { test, expect } from "bun:test";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "../../src/agent.ts";
import { GroupStore, parseBot } from "../../src/groups.ts";
import { LspClient } from "../../src/lsp.ts";
import { runPhoneAction, SEEN_PHONE_ACTION_IDS_MAX, type PhoneActionBridge } from "../../src/phoneHub.ts";
import {
  codexAvailable, findCodexBinary, resetCodexCache, setCodexClockForTests,
  CODEX_AVAILABLE_CACHE_TTL_MS, ProviderError,
} from "../../src/providers.ts";
import { ShadowSnapshotStore } from "../../src/shadowSnapshots.ts";
import { Vault } from "../../src/vault.ts";
import { echoProvider } from "./fake-provider.ts";

function tmpHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("codex 二进制：负结果不缓存、override 分开记、文件被删重找", () => {
  const dir = tmpHome("nyra-b39-codex-");
  try {
    resetCodexCache();
    const binA = join(dir, "codex-a");
    const binB = join(dir, "codex-b");
    expect(() => findCodexBinary(binA)).toThrow(ProviderError);
    // 后来装上（文件出现）：同 override 下一次即找到，不必重启/手动 reset。
    writeFileSync(binA, "x", "utf-8");
    expect(findCodexBinary(binA)).toBe(binA);
    // 另一个 override 不吃 A 的缓存。
    expect(() => findCodexBinary(binB)).toThrow(ProviderError);
    writeFileSync(binB, "x", "utf-8");
    expect(findCodexBinary(binB)).toBe(binB);
    // 文件被删：命中复核失败、重找后如实报错。
    rmSync(binA);
    expect(() => findCodexBinary(binA)).toThrow(ProviderError);
  } finally {
    resetCodexCache();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("codexAvailable：TTL 内复用、过期重探登录状态（注入时钟）", () => {
  if (process.platform === "win32") return; // shebang 脚本在 Windows 跑不了
  const dir = tmpHome("nyra-b39-codex-avail-");
  let now = 1_000_000;
  try {
    const stateFile = join(dir, "logged-in");
    writeFileSync(stateFile, "yes", "utf-8");
    const bin = join(dir, "codex");
    writeFileSync(bin, [
      "#!/usr/bin/env node",
      "const fs = require('node:fs');",
      "if (process.argv[2] === '--version') { console.log('codex 0.200.0'); process.exit(0); }",
      "if (process.argv[2] === 'login') {",
      `  const on = fs.readFileSync(${JSON.stringify(stateFile)}, 'utf-8').trim() === 'yes';`,
      "  console.log(on ? 'Logged in' : 'Not logged in');",
      "  process.exit(on ? 0 : 1);",
      "}",
      "process.exit(1);",
      "",
    ].join("\n"), "utf-8");
    chmodSync(bin, 0o755);
    resetCodexCache();
    setCodexClockForTests(() => now);
    expect(codexAvailable(bin)).toBe(true);
    // 外部登出：TTL 内仍是缓存值（窗口写明），过期后重探见新状态。
    writeFileSync(stateFile, "no", "utf-8");
    expect(codexAvailable(bin)).toBe(true);
    now += CODEX_AVAILABLE_CACHE_TTL_MS + 1;
    expect(codexAvailable(bin)).toBe(false);
    // 重新登录同样在过期后被看见（负结果不永久）。
    writeFileSync(stateFile, "yes", "utf-8");
    now += CODEX_AVAILABLE_CACHE_TTL_MS + 1;
    expect(codexAvailable(bin)).toBe(true);
  } finally {
    setCodexClockForTests(null);
    resetCodexCache();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("群 Key：密码箱后来建好，下一次加 Key 即走密码箱（负结果不粘住）", async () => {
  const root = tmpHome("nyra-b39-groups-vault-");
  const pass = "master-pass";
  const saved = process.env.NYRA_VAULT_PASSWORD;
  process.env.NYRA_VAULT_PASSWORD = pass;
  try {
    const store = new GroupStore(join(root, "groups"), { home: root });
    store.create("dev", "开发群", [
      { id: "bot1", name: "One", role: "R", instructions: "Own ideas", provider: "deepseek", api_keys: ["sk-local-111"] },
      { id: "bot2", name: "Two", role: "R", instructions: "Own ideas", provider: "deepseek" },
    ]);
    const roomPath = join(root, "groups", "dev", "room.json");
    let stored = JSON.parse(readFileSync(roomPath, "utf-8")) as { bots: { api_keys_enc: string[] | null }[] };
    expect(stored.bots[0].api_keys_enc?.[0]).toMatch(/^v1:local:/);
    // 同一 store 实例生命周期里把密码箱建好：下一次加 Key 应走密码箱。
    const vault = new Vault(join(root, "vault.json"));
    vault.init(pass);
    await store.addApiKey("dev", "bot1", "sk-vault-222");
    stored = JSON.parse(readFileSync(roomPath, "utf-8")) as { bots: { api_keys_enc: string[] | null }[] };
    expect(stored.bots[0].api_keys_enc?.some((e) => e.startsWith("v1:vault:"))).toBe(true);
    expect(store.resolveBotKeys(parseBot(stored.bots[0]))).toEqual(["sk-local-111", "sk-vault-222"]);
  } finally {
    if (saved === undefined) delete process.env.NYRA_VAULT_PASSWORD;
    else process.env.NYRA_VAULT_PASSWORD = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test("群 Key：groups.key 外部轮换后新 Key 用新钥加密（新实例能解）", async () => {
  const root = tmpHome("nyra-b39-groups-key-");
  const saved = process.env.NYRA_VAULT_PASSWORD;
  delete process.env.NYRA_VAULT_PASSWORD;
  try {
    const store = new GroupStore(join(root, "groups"), { home: root });
    store.create("dev", "开发群", [
      { id: "bot1", name: "One", role: "R", instructions: "Own ideas", provider: "deepseek", api_keys: ["sk-before"] },
      { id: "bot2", name: "Two", role: "R", instructions: "Own ideas", provider: "deepseek" },
    ]);
    // 外部轮换本机密钥（另一进程/用户手动换文件）。
    writeFileSync(join(root, "groups.key"), Buffer.alloc(32, 7));
    await store.addApiKey("dev", "bot1", "sk-after");
    // 新实例只认新钥：sk-after 能解出来才证明旧实例没拿缓存旧钥加密。
    const fresh = new GroupStore(join(root, "groups"), { home: root });
    const stored = JSON.parse(readFileSync(join(root, "groups", "dev", "room.json"), "utf-8")) as { bots: unknown[] };
    const keys = fresh.resolveBotKeys(parseBot(stored.bots[0]));
    expect(keys).toContain("sk-after");
  } finally {
    if (saved !== undefined) process.env.NYRA_VAULT_PASSWORD = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test("LSP 客户端：服务器崩溃后下一次查询重新 spawn，不永久未就绪", async () => {
  const dir = tmpHome("nyra-b39-lsp-");
  const counter = join(dir, "spawns");
  const script = join(dir, "server.js");
  writeFileSync(script, `
const fs = require("node:fs");
const counter = ${JSON.stringify(counter)};
let n = 0;
try { n = parseInt(fs.readFileSync(counter, "utf-8"), 10) || 0; } catch {}
fs.writeFileSync(counter, String(n + 1));
if (n === 0) process.exit(1); // 第一次 spawn 直接崩
let buf = Buffer.alloc(0);
function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), "utf-8");
  process.stdout.write(Buffer.from("Content-Length: " + body.length + "\\r\\n\\r\\n", "utf-8"));
  process.stdout.write(body);
}
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    const idx = buf.indexOf("\\r\\n\\r\\n");
    if (idx < 0) break;
    const m = /content-length:\\s*(\\d+)/i.exec(buf.slice(0, idx).toString("utf-8"));
    if (!m) { buf = buf.slice(idx + 4); continue; }
    const len = parseInt(m[1], 10);
    if (buf.length < idx + 4 + len) break;
    const body = buf.slice(idx + 4, idx + 4 + len).toString("utf-8");
    buf = buf.slice(idx + 4 + len);
    let msg; try { msg = JSON.parse(body); } catch { continue; }
    if (msg.method === "initialize") send({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } });
    else if (msg.method === "textDocument/documentSymbol") {
      send({ jsonrpc: "2.0", id: msg.id, result: [{ name: "Foo", kind: 5, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } }] });
    } else if (msg.id !== undefined) send({ jsonrpc: "2.0", id: msg.id, result: null });
  }
});
`, "utf-8");
  const target = join(dir, "a.ts");
  writeFileSync(target, "export function foo() {}\n", "utf-8");
  const client = new LspClient({ command: process.execPath, args: [script], extensions: [".ts"] });
  try {
    await expect(client.documentSymbols(target)).rejects.toThrow();
    // 同一客户端实例第二次查询：重新 spawn + 握手后成功。
    const symbols = await client.documentSymbols(target);
    expect(symbols.length).toBe(1);
    expect(symbols[0].name).toBe("Foo");
    expect(readFileSync(counter, "utf-8")).toBe("2");
  } finally {
    client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("影子快照：git 探活负结果不缓存，装上后下一次可用", () => {
  const home = tmpHome("nyra-b39-shadow-home-");
  const workdir = tmpHome("nyra-b39-shadow-work-");
  try {
    let available = false;
    let probes = 0;
    const store = new ShadowSnapshotStore(home, workdir, "", {
      gitAvailable: () => { probes += 1; return available; },
    });
    expect(store.gitAvailable()).toBe(false);
    available = true;
    expect(store.gitAvailable()).toBe(true);
    // 正结果缓存：不再探活。
    expect(store.gitAvailable()).toBe(true);
    expect(probes).toBe(2);
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("Agent 严格模式：改 config 下一轮生效（长驻会话不吃陈旧守卫）", async () => {
  const home = tmpHome("nyra-b39-strict-home-");
  const workdir = tmpHome("nyra-b39-strict-work-");
  try {
    writeFileSync(join(home, "config.json"), JSON.stringify({ budget: { strict_unknown_amount: false } }), "utf-8");
    const provider = echoProvider("收到，已完成。", 100);
    const agent = new Agent(provider as never, {
      workdir, home, mode: "full", skillsDirs: [],
      maxCostUsd: 10, pricing: null,
    });
    const text = await agent.run("打个招呼");
    expect(text).toContain("收到");
    // 同一 Agent 实例：用户把严格模式打开，下一轮就该拦。
    writeFileSync(join(home, "config.json"), JSON.stringify({ budget: { strict_unknown_amount: true } }), "utf-8");
    await expect(agent.run("再打个招呼")).rejects.toThrow("金额未知");
  } finally {
    rmSync(home, { recursive: true, force: true });
    rmSync(workdir, { recursive: true, force: true });
  }
});

test("手机幂等集：FIFO 上限有界，最旧 id 被淘汰", async () => {
  const home = tmpHome("nyra-b39-phone-");
  try {
    const seen = new Set<string>();
    for (let i = 0; i < SEEN_PHONE_ACTION_IDS_MAX; i++) seen.add(`old-${i}`);
    const bridge: PhoneActionBridge = {
      async readScreen() {
        return {
          schema_version: 1,
          app: { package: "com.example.demo", name: "演示 App" },
          display: "main", screenWidth: 1080, screenHeight: 2400,
          elements: [
            { id: "android.widget.Button@100,300", text: "打开设置", bounds: { left: 100, top: 300, right: 500, bottom: 400 }, clickable: true, kind: "button" },
          ],
          screenshotSha256: null, at: new Date().toISOString(),
        } as never;
      },
      async runAction() { return { ok: true, summary: "已点" }; },
    };
    const res = await runPhoneAction(home, {
      action_id: "new-1", kind: "tap", app: "com.example.demo",
      target: { element_id: "android.widget.Button@100,300" },
    }, { bridge, seenIds: seen });
    expect(res.kind).toBe("done");
    expect(seen.size).toBe(SEEN_PHONE_ACTION_IDS_MAX);
    expect(seen.has("new-1")).toBe(true);
    expect(seen.has("old-0")).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
