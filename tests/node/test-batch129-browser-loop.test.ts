// tests/node/test-batch129-browser-loop.test.ts — 第 129 批：浏览器闭环。
// 假 CDP transport（自动应答 + 手推事件），不连真浏览器：弹窗处置、
// 下载捕获+落盘校验、文件上传、iframe 定位/求值、trace 记录与校验。
import { test, expect } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import {
  CDPBrowser, verifyBrowserTrace, type CDPTransport,
} from "../../src/cdpBrowser.ts";

const WS_URL = "ws://127.0.0.1:9222/devtools/browser/XYZ";

class FakeTransport implements CDPTransport {
  sent: Array<Record<string, unknown>> = [];
  private queue: string[] = [];
  private waiters: Array<{ resolve: (v: string) => void; reject: (e: Error) => void }> = [];
  private failure: Error | null = null;
  /** method → result（或抛错对象 {__error}）。 */
  replies = new Map<string, unknown>();

  sendText(text: string): void {
    const msg = JSON.parse(text) as Record<string, unknown>;
    this.sent.push(msg);
    const method = String(msg["method"]);
    if (this.replies.has(method)) {
      const r = this.replies.get(method);
      queueMicrotask(() => this.push(
        r !== null && typeof r === "object" && "__error" in (r as object)
          ? { id: msg["id"], error: { message: (r as Record<string, unknown>)["__error"] } }
          : { id: msg["id"], result: r ?? {} },
      ));
    }
  }
  recvText(timeoutMs?: number): Promise<string> {
    const q = this.queue.shift();
    if (q !== undefined) return Promise.resolve(q);
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      const w = { resolve, reject };
      this.waiters.push(w);
      if (timeoutMs !== undefined) {
        const t = setTimeout(() => {
          this.waiters = this.waiters.filter((x) => x !== w);
          reject(new Error("等待消息超时"));
        }, timeoutMs) as unknown as { unref?: () => void };
        t.unref?.();
      }
    });
  }
  push(message: unknown): void {
    const text = JSON.stringify(message);
    const w = this.waiters.shift();
    if (w) w.resolve(text); else this.queue.push(text);
  }
  close(): void {
    this.failure = new Error("连接已关闭");
    for (const w of this.waiters.splice(0)) w.reject(this.failure);
  }
  methods(): string[] { return this.sent.map((m) => String(m["method"])); }
  paramsOf(method: string): Record<string, unknown> {
    return (this.sent.find((m) => m["method"] === method)?.["params"] ?? {}) as Record<string, unknown>;
  }
}

function browserWith(t: FakeTransport): CDPBrowser {
  return new CDPBrowser(WS_URL, { transport: t, timeoutMs: 10_000 }); // CI 并行负载下 1s 调用超时误报（第440批）
}
async function flush(n = 5): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
}

test("Batch129.test_dialog_auto_handle_accept_and_dismiss", async () => {
  const t = new FakeTransport();
  t.replies.set("Page.enable", {});
  t.replies.set("Page.handleJavaScriptDialog", {});
  const b = browserWith(t);
  const h = await b.handleDialogs({ accept: false });
  t.push({ method: "Page.javascriptDialogOpening", params: { type: "confirm", message: "确定吗？" } });
  await flush();
  expect(h.seen).toEqual([{ type: "confirm", message: "确定吗？", accepted: false }]);
  expect(t.paramsOf("Page.handleJavaScriptDialog")).toEqual({ accept: false });
  h.stop();
  t.push({ method: "Page.javascriptDialogOpening", params: { type: "alert", message: "x" } });
  await flush();
  expect(h.seen.length).toBe(1); // stop 后不再处置
  b.close();
});

test("Batch129.test_download_capture_and_disk_verify", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b129-dl-"));
  const t = new FakeTransport();
  t.replies.set("Browser.setDownloadBehavior", {});
  const b = browserWith(t);
  await b.enableDownloads(dir);
  expect(t.paramsOf("Browser.setDownloadBehavior")).toEqual({
    behavior: "allow", downloadPath: dir, eventsEnabled: true,
  });
  const payload = Buffer.from("hello-download");
  writeFileSync(join(dir, "report.csv"), payload);
  t.push({ method: "Browser.downloadWillBegin", params: { guid: "g1", url: "https://x.test/report.csv", suggestedFilename: "../../report.csv" } });
  t.push({ method: "Browser.downloadProgress", params: { guid: "g1", state: "completed", receivedBytes: payload.length, totalBytes: payload.length } });
  const rec = await b.waitForDownload(2000);
  expect(rec.state).toBe("completed");
  expect(rec.filePath).toBe(join(dir, "report.csv")); // basename 防穿越
  expect(rec.sizeBytes).toBe(payload.length);
  expect(rec.sha256).toBe(createHash("sha256").update(payload).digest("hex"));
  b.close();
});

test("Batch129.test_download_canceled_and_missing_file_fail_closed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b129-dl2-"));
  const t = new FakeTransport();
  t.replies.set("Browser.setDownloadBehavior", {});
  const b = browserWith(t);
  await expect(b.waitForDownload(10)).rejects.toThrow("还没开下载捕获");
  await b.enableDownloads(dir);
  t.push({ method: "Browser.downloadWillBegin", params: { guid: "g2", url: "https://x.test/a.bin", suggestedFilename: "a.bin" } });
  t.push({ method: "Browser.downloadProgress", params: { guid: "g2", state: "completed", receivedBytes: 3, totalBytes: 3 } });
  await expect(b.waitForDownload(2000)).rejects.toThrow("不在下载目录");
  await expect(b.enableDownloads(join(dir, "nope"))).rejects.toThrow("下载目录不存在");
  b.close();
});

test("Batch129.test_upload_files_validates_and_sets_input", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-b129-up-"));
  const f1 = join(dir, "a.txt");
  writeFileSync(f1, "hi");
  const t = new FakeTransport();
  t.replies.set("DOM.enable", {});
  t.replies.set("DOM.getDocument", { root: { nodeId: 1 } });
  t.replies.set("DOM.querySelector", { nodeId: 42 });
  t.replies.set("DOM.setFileInputFiles", {});
  const b = browserWith(t);
  const msg = await b.uploadFiles("input[type=file]", [f1]);
  expect(msg).toContain("已上传 1 个文件");
  expect(t.paramsOf("DOM.setFileInputFiles")).toEqual({ files: [f1], nodeId: 42 });
  await expect(b.uploadFiles("input", [])).rejects.toThrow("为空");
  await expect(b.uploadFiles("input", [join(dir, "missing.txt")])).rejects.toThrow("不存在");
  await expect(b.uploadFiles("input", [dir])).rejects.toThrow("不是普通文件");
  t.replies.set("DOM.querySelector", { nodeId: 0 });
  await expect(b.uploadFiles("#nope", [f1])).rejects.toThrow("未找到元素");
  b.close();
});

test("Batch129.test_frames_list_and_evaluate_in_iframe", async () => {
  const t = new FakeTransport();
  t.replies.set("Page.enable", {});
  t.replies.set("Page.getFrameTree", {
    frameTree: {
      frame: { id: "main", url: "https://x.test/", name: "" },
      childFrames: [
        { frame: { id: "f1", url: "https://x.test/inner", name: "inner" },
          childFrames: [{ frame: { id: "f2", url: "https://y.test/", name: "" } }] },
      ],
    },
  });
  t.replies.set("Page.createIsolatedWorld", { executionContextId: 7 });
  t.replies.set("Runtime.evaluate", { result: { value: "inner-title" } });
  const b = browserWith(t);
  const frames = await b.listFrames();
  expect(frames.map((f) => f.id)).toEqual(["main", "f1", "f2"]);
  expect(frames[1]?.parentId).toBe("main");
  expect(frames[2]?.parentId).toBe("f1");
  expect(await b.evaluateInFrame("f1", "document.title")).toBe("inner-title");
  expect(t.paramsOf("Runtime.evaluate")["contextId"]).toBe(7);
  b.close();
});

test("Batch129.test_trace_records_calls_events_without_param_values", async () => {
  const t = new FakeTransport();
  t.replies.set("Page.enable", {});
  t.replies.set("Runtime.evaluate", { result: { value: 1 } });
  const b = browserWith(t);
  await b.call("Page.enable");
  await b.evaluate("secret-expression-xyz");
  t.push({ method: "Page.loadEventFired", params: { timestamp: 1 } });
  await flush();
  const entries = b.traceEntries();
  expect(entries.length).toBeGreaterThanOrEqual(3);
  expect(verifyBrowserTrace(entries)).toEqual({ ok: true, problems: [] });
  const text = JSON.stringify(entries);
  expect(text).not.toContain("secret-expression-xyz"); // 只记键名不记值
  expect(entries.some((e) => e.kind === "event" && e.method === "Page.loadEventFired")).toBe(true);
  expect(entries.every((e) => e.ok)).toBe(true);
  // 校验器抓断号与坏形状
  const broken = entries.map((e) => ({ ...e }));
  broken[1]!.seq = 99;
  expect(verifyBrowserTrace(broken).ok).toBe(false);
  b.close();
});
