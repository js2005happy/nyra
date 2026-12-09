// tests/node/test-telegram-connector-token.test.ts — 第 5 批：Telegram 连接器 token。
// 全部用本地假 authd（unix socket）与假 fetch，不联网、不用真 token、
// 不把任何凭证值写进断言之外的输出。
import { test, expect } from "bun:test";
import { createServer, type Server } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  describeTelegramToken,
  fetchConnectorSurrogate,
  resolveTelegramTokenAsync,
  telegramTokenSourceFromConfig,
} from "../../src/bot/telegramToken.ts";
import { TelegramAdapter } from "../../src/bot/channels/telegram.ts";

function tempHome(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

interface FakeAuthd {
  socketPath: string;
  close: () => Promise<void>;
}

async function startFakeAuthd(body: unknown, status = 200): Promise<FakeAuthd> {
  const dir = mkdtempSync(join(tmpdir(), "nyra-fake-authd-"));
  const socketPath = join(dir, "authd.sock");
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  const server: Server = createServer((socket) => {
    socket.on("data", () => {
      socket.end(
        `HTTP/1.1 ${status} OK\r\nContent-Type: application/json\r\n` +
        `Content-Length: ${Buffer.byteLength(payload)}\r\nConnection: close\r\n\r\n${payload}`,
      );
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => resolve());
  });
  return {
    socketPath,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

const GOOD_BODY = {
  credentials: [
    {
      name: "access_token",
      surrogate: "hsurr:test-surrogate-123",
      placement: { url_path_segment: "/bot{}" },
    },
  ],
};

test("fetchConnectorSurrogate：正常返回 surrogate", async () => {
  const fake = await startFakeAuthd(GOOD_BODY);
  try {
    const s = await fetchConnectorSurrogate("custom.telegram", { socketPath: fake.socketPath });
    expect(s).toBe("hsurr:test-surrogate-123");
  } finally {
    await fake.close();
  }
});

test("fetchConnectorSurrogate：placement 不是 url_path_segment 就拒绝", async () => {
  const fake = await startFakeAuthd({
    credentials: [
      { name: "access_token", surrogate: "hsurr:test-surrogate-123", placement: { header: "Authorization" } },
    ],
  });
  try {
    await expect(
      fetchConnectorSurrogate("custom.telegram", { socketPath: fake.socketPath }),
    ).rejects.toThrow(/url_path_segment/);
  } finally {
    await fake.close();
  }
});

test("fetchConnectorSurrogate：没有 access_token 条目就拒绝", async () => {
  const fake = await startFakeAuthd({ credentials: [{ name: "other", surrogate: "hsurr:x" }] });
  try {
    await expect(
      fetchConnectorSurrogate("custom.telegram", { socketPath: fake.socketPath }),
    ).rejects.toThrow(/access_token/);
  } finally {
    await fake.close();
  }
});

test("fetchConnectorSurrogate：authd 不可用时报错、不含凭证值", async () => {
  await expect(
    fetchConnectorSurrogate("custom.telegram", {
      socketPath: join(tmpdir(), "nyra-no-such-authd.sock"),
      timeoutMs: 2000,
    }),
  ).rejects.toThrow(/拿不到连接器凭证/);
});

test("resolveTelegramTokenAsync：connector 配置时走 authd 交换", async () => {
  const home = tempHome("nyra-b5-token-");
  const fake = await startFakeAuthd(GOOD_BODY);
  const prev = process.env.JARVIS_AUTHD_SOCK;
  process.env.JARVIS_AUTHD_SOCK = fake.socketPath;
  try {
    const r = await resolveTelegramTokenAsync(home, { bot: { telegram: { token_source: "connector" } } });
    expect(r.token).toBe("hsurr:test-surrogate-123");
    expect(r.source).toBe("connector");
  } finally {
    if (prev === undefined) delete process.env.JARVIS_AUTHD_SOCK;
    else process.env.JARVIS_AUTHD_SOCK = prev;
    await fake.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test("resolveTelegramTokenAsync：没配 connector 时走原来的三来源（环境变量）", async () => {
  const home = tempHome("nyra-b5-token-");
  const prev = process.env.TELEGRAM_BOT_TOKEN;
  process.env.TELEGRAM_BOT_TOKEN = "env-token-xyz";
  try {
    const r = await resolveTelegramTokenAsync(home, {});
    expect(r.token).toBe("env-token-xyz");
    expect(r.source).toBe("env");
  } finally {
    if (prev === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = prev;
    rmSync(home, { recursive: true, force: true });
  }
});

test("describeTelegramToken：connector 来源只说已配置，不回显、不拿 surrogate", () => {
  const home = tempHome("nyra-b5-token-");
  try {
    const d = describeTelegramToken(home, { bot: { telegram: { token_source: "connector" } } });
    expect(d.present).toBe(true);
    expect(d.source).toBe("connector");
    expect(d.detail).toContain("连接器");
    expect(d.detail).not.toContain("hsurr");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("telegramTokenSourceFromConfig：只认字面 “connector”", () => {
  expect(telegramTokenSourceFromConfig({ bot: { telegram: { token_source: "connector" } } })).toBe("connector");
  expect(telegramTokenSourceFromConfig({ bot: { telegram: { token_source: "Connector" } } })).toBe(null);
  expect(telegramTokenSourceFromConfig({ bot: { telegram: { token_source: true } } })).toBe(null);
  expect(telegramTokenSourceFromConfig({})).toBe(null);
});

test("适配器 URL：surrogate 不经 percent-encoding 直接进路径", async () => {
  const seen: string[] = [];
  const fetchImpl = (async (url: string | URL): Promise<Response> => {
    seen.push(String(url));
    return new Response(JSON.stringify({ ok: true, result: { id: 9246772896, username: "crazy_nyra_bot" } }), { status: 200 });
  }) as unknown as typeof fetch;
  const adapter = new TelegramAdapter({ token: "hsurr:fake:token:abc", fetchImpl });
  const me = await adapter.getMe();
  expect(me.id).toBe(9246772896);
  expect(seen.length).toBe(1);
  // 关键坑：":" 不能编成 %3A，否则出口代理认不出 surrogate、Telegram 回 404。
  expect(seen[0]).toContain("/bothsurr:fake:token:abc/getMe");
  expect(seen[0]).not.toContain("%3A");
});
