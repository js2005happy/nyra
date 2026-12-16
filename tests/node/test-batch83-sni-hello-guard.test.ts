// tests/node/test-batch83-sni-hello-guard.test.ts — 第 83 批子任务 B 守卫：
// batch72 TLS ClientHello 真带 SNI 测试在 windows CI 挂满 30000ms。
// 根因口径：测试直调 pinnedHttpRequest 不带取消信号，收尾依赖服务端
// destroy 的 RST 在客户端冒泡成 error（windows/Bun 握手期不保证），
// 且首 chunk 即断言、server.close 回调无界。生产路径恒有
// AbortSignal.timeout（net.ts），实现不缺超时。本守卫锁住修后口径：
// 等完整 TLS record、主动 abort、每步有界竞速、SNI 断言不放松；
// 同时锁实现侧 servername/rejectUnauthorized 不回潮。
import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..", "..");
const read = (rel: string) => readFileSync(join(root, rel), "utf-8");

function sniTestSegment(): string {
  const text = read("tests/node/test-batch72-net-pin.test.ts");
  const start = text.indexOf('test("batch72: TLS ClientHello 真带 SNI=原主机名"');
  expect(start).toBeGreaterThanOrEqual(0);
  const next = text.indexOf('\ntest("batch72:', start + 1);
  expect(next).toBeGreaterThan(start);
  return text.slice(start, next);
}

test("Batch83SniGuard.test_hello_wait_is_complete_record_and_bounded", () => {
  const seg = sniTestSegment();
  // 等完整 TLS record（5 字节头 + readUInt16BE(3) 正文长度），非首 chunk。
  expect(seg).toContain("readUInt16BE(3)");
  expect(seg).toContain("helloBytes");
  // 每步有界竞速带诊断，不挂满 CI 超时；单测超时分级 20s。
  expect(seg.match(/Promise\.race\(/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
  expect(seg).toContain("deadline(10_000");
  expect(seg).toContain("deadline(5_000");
  expect(seg).toContain("}, 20_000);");
});

test("Batch83SniGuard.test_client_aborted_actively_not_rst_dependent", () => {
  const seg = sniTestSegment();
  expect(seg).toContain("new AbortController()");
  expect(seg).toContain("signal: ac.signal");
  expect(seg).toContain('ac.abort(new Error("sni-captured"))');
  // 服务端 socket 全程跟踪并 destroy，close 回调有界等。
  expect(seg).toContain("sockets.add(sock)");
  expect(seg).toContain("sock.destroy()");
});

test("Batch83SniGuard.test_sni_assertion_not_relaxed", () => {
  const seg = sniTestSegment();
  expect(seg).toContain("expect(record[0]).toBe(0x16)");
  expect(seg).toContain("expect(record[5]).toBe(0x01)");
  expect(seg).toContain('record.includes(Buffer.from("pin.test"))');
  // 钉 IP 仍是回环字面量、主机名仍是原主机名（SNI 与钉 IP 同测）。
  expect(seg).toContain("https://pin.test:");
  expect(seg).toContain('{ address: "127.0.0.1", family: 4 }');
});

test("Batch83SniGuard.test_implementation_sni_and_cert_check_intact", () => {
  const netPin = read("src/netPin.ts");
  expect(netPin).toContain("servername: hostname");
  expect(netPin).toContain("rejectUnauthorized: true");
  expect(netPin).not.toContain("rejectUnauthorized: false");
  expect(read("src/net.ts")).not.toContain("rejectUnauthorized: false");
  // 生产路径恒给 pinnedHttpRequest 带超时信号，实现侧不缺超时。
  expect(read("src/net.ts")).toContain("AbortSignal.timeout(timeoutMs)");
});
