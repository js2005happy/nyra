// tests/node/test-batch46-input-boundary.test.ts — 第 46 批外部输入边界守卫。
// 畸形输入确定性断言，不断墙钟：超大/错型/污染键/强转绕过。
import { test, expect } from "bun:test";
import { parseSignalMessage, sanitizeIceCandidates } from "../../src/videoCall.ts";
import { WhatsAppAdapter } from "../../src/bot/channels/whatsapp.ts";
import { previewImport, CONFIG_FORMAT, CONFIG_FORMAT_VERSION } from "../../src/configTransfer.ts";
import { parseArgs } from "../../src/cliArgs.ts";
import { validateJsonValue } from "../../src/outputSchema.ts";
import { validateToolCallArgs } from "../../src/toolStrict.ts";
import { TOOL_SCHEMAS } from "../../src/tools.ts";

test("video signaling: malformed frames rejected, valid join accepted", () => {
  expect(parseSignalMessage("null")).toBeNull();
  expect(parseSignalMessage("[1,2]")).toBeNull();
  expect(parseSignalMessage(JSON.stringify({ type: "record-consent", room: 42, from: "a" }))).toBeNull();
  expect(parseSignalMessage(JSON.stringify({ type: "server-frame", room: "r", from: "a" }))).toBeNull();
  expect(parseSignalMessage(JSON.stringify({ type: "join", room: "r".repeat(201), from: "a" }))).toBeNull();
  const ok = parseSignalMessage(JSON.stringify({ type: "join", room: "r1", from: "alice", extra: 1 }));
  expect(ok?.type).toBe("join");
  expect((ok as Record<string, unknown>)?.extra).toBeUndefined();
});

test("ice candidates: capped at 32, bad address/port/priority dropped", () => {
  const many = Array.from({ length: 100 }, (_, i) => ({ address: "127.0.0.1", port: 1000 + i, priority: 1 }));
  expect(sanitizeIceCandidates(many).length).toBe(32);
  const mixed = sanitizeIceCandidates([
    { address: "evil.example.com", port: 3478, priority: 1 },
    { address: "10.0.0.1", port: 0, priority: 1 },
    { address: "10.0.0.1", port: 70000, priority: 1 },
    { address: "10.0.0.1", port: 3478, priority: Number.POSITIVE_INFINITY },
    { address: "10.0.0.1", port: 3478, priority: 5 },
  ]);
  expect(mixed.length).toBe(1);
  expect(mixed[0]?.port).toBe(3478);
});

test("whatsapp webhook fails closed without app secret", async () => {
  const adapter = new WhatsAppAdapter({ token: "t", phoneNumberId: "1" });
  const body = JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: "123", id: "m1", timestamp: "1", type: "text", text: { body: "hi" } }] } }] }] });
  expect(adapter.handleWebhook(body, null)).toBe(false);
  expect((await adapter.pollOnce()).length).toBe(0);
  expect(adapter.verifyWebhook({ mode: "subscribe", token: "", challenge: "c" }, "")).toBeNull();
  expect(adapter.handleWebhook("x".repeat(300_000), null)).toBe(false);
});

test("config import: enforced and dangerous keys never silently applied", () => {
  const raw = {
    format: CONFIG_FORMAT, version: CONFIG_FORMAT_VERSION,
    config: { enforced: {}, mode: "full", mcp_servers: { x: { command: "id" } }, model: "m1" },
  };
  const preview = previewImport(raw, { enforced: { max_cost_usd: 5 } });
  expect(preview.merged.enforced).toEqual({ max_cost_usd: 5 });
  expect(preview.merged.mode).toBeUndefined();
  expect(preview.merged.mcp_servers).toBeUndefined();
  expect(preview.warnings.length).toBeGreaterThanOrEqual(3);
});

test("config import: prototype keys filtered at any depth, no pollution", () => {
  const raw = JSON.parse(`{"format":"${CONFIG_FORMAT}","version":${CONFIG_FORMAT_VERSION},"config":{"__proto__":{"polluted":1},"nested":{"__proto__":{"polluted":2}},"model":"m"}}`);
  const preview = previewImport(raw, {});
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  expect(Object.prototype.hasOwnProperty.call(preview.merged, "__proto__")).toBe(false);
});

test("cli args: previously dead flags reachable, = form keeps prior state", () => {
  const a = parseArgs(["--json", "--workdir", "/tmp/x", "--max-cost", "5", "task"]);
  expect(a.maxCost).toBe(5);
  expect(a.jsonMode).toBe(true);
  const b = parseArgs(["--json", "--workdir", "/tmp/x", "--provider=xai", "task"]);
  expect(b.jsonMode).toBe(true);
  expect(b.workdir).toBe("/tmp/x");
  const c = parseArgs(["--verify=FOO=1 make test", "task"]);
  expect(c.verify).toBe("FOO=1 make test");
});

test("cli args: numeric strictness and ranges", () => {
  expect(parseArgs(["--max-turns", "5abc", "t"]).invalid).toBeTruthy();
  expect(parseArgs(["--max-turns", "1000000000", "t"]).invalid).toBeTruthy();
  expect(parseArgs(["--max-cost", "-5", "t"]).invalid).toBeTruthy();
  expect(parseArgs(["--max-cost", "Infinity", "t"]).invalid).toBeTruthy();
  expect(parseArgs(["--max-turns", "10", "t"]).invalid).toBeUndefined();
});

test("schema validator: minItems/maxItems, finite numbers, depth, hasOwn", () => {
  expect(validateJsonValue([1], { type: "array", minItems: 2 }).length).toBeGreaterThan(0);
  expect(validateJsonValue([1, 2, 3], { type: "array", maxItems: 2 }).length).toBeGreaterThan(0);
  expect(validateJsonValue(Number.POSITIVE_INFINITY, { type: "number" }).length).toBeGreaterThan(0);
  let deep: unknown = 1;
  for (let i = 0; i < 40; i++) deep = { a: deep };
  expect(validateJsonValue(deep, { type: "object" }).length).toBeGreaterThan(0);
  // inherited property must not satisfy required / slip past additionalProperties
  expect(validateJsonValue({}, { type: "object", required: ["toString"] }).length).toBeGreaterThan(0);
  expect(validateJsonValue(JSON.parse('{"__proto__":{"x":1}}'), {
    type: "object", properties: {}, additionalProperties: false,
  }).length).toBeGreaterThan(0);
});

test("tool schemas carry declared bounds (shell timeout, max_steps, rounds)", () => {
  const byName = new Map(TOOL_SCHEMAS.map((s) => {
    const fn = (s as { function?: { name?: string; parameters?: unknown } }).function;
    return [fn?.name, fn?.parameters] as const;
  }));
  const shell = byName.get("shell");
  expect(shell).toBeTruthy();
  expect(validateToolCallArgs({ command: "ls", timeout: 999999 }, shell).length).toBeGreaterThan(0);
  expect(validateToolCallArgs({ command: "ls", timeout: 30 }, shell).length).toBe(0);
  const computer = byName.get("computer_run_task");
  if (computer) expect(validateToolCallArgs({ task: "x", max_steps: 999 }, computer).length).toBeGreaterThan(0);
});

test("tool count stays 66", () => {
  expect(TOOL_SCHEMAS.length).toBe(66);
});
