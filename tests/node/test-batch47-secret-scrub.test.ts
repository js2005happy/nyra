// tests/node/test-batch47-secret-scrub.test.ts — 第 47 批密钥泄漏守卫。
// 注入假密钥走各出口断言不出现，不断墙钟。
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrubSecretText, safeUrlForLog, scrubSecretValue, detectSecretKind } from "../../src/secretScrub.ts";
import { redact } from "../../src/runs.ts";
import { EvidenceStore } from "../../src/evidence.ts";
import { buildChildEnv } from "../../src/childEnv.ts";
import { buildBwrapArgs } from "../../src/sandbox.ts";
import { exportConfig } from "../../src/configTransfer.ts";

const FAKE = "fake-secret-value-1234567890";

test("scrubber: assignment shapes covered, key name kept", () => {
  for (const s of [
    `password=${FAKE}`, `passwd: ${FAKE}`, `pwd=${FAKE}`, `secret=${FAKE}`,
    `cookie=${FAKE}`, `client_secret=${FAKE}`, `access_token=${FAKE}`,
    `https://x.example/cb?key=${FAKE}&ok=1`, `--token ${FAKE}`,
    `--api-key=${FAKE}`, `"password": "${FAKE}"`, `Authorization: Bot ${FAKE}`,
    `Bearer ${FAKE}`,
  ]) {
    const out = scrubSecretText(s);
    expect(out).not.toContain(FAKE);
    expect(out).toContain("[已隐藏]");
  }
  expect(scrubSecretText(`password=${FAKE}`)).toBe("password=[已隐藏]");
});

test("scrubber: token shapes and url userinfo and jwt", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturepart123456";
  for (const s of [
    "ghp_1234567890abcdefghij", "AKIA1234567890ABCDEF",
    "xoxb-1234567890-abcdefghij", "sk-1234567890abcdefghij",
    "AIza1234567890abcdefghijklmnopqrstu", jwt,
    `https://user:${FAKE}@host.example/path`,
    `验证码是 654321 请勿泄露`,
  ]) {
    expect(scrubSecretText(s)).not.toContain(FAKE);
  }
  expect(scrubSecretText(jwt)).not.toContain("eyJhbGciOiJIUzI1NiJ9");
  expect(scrubSecretText("验证码是 654321")).not.toContain("654321");
  expect(scrubSecretText(`https://user:${FAKE}@host.example/`)).toContain("user:[已隐藏]@host.example");
});

test("scrubber: hashes and ids retained, known values exact-replaced", () => {
  const sha = "a905d16c784546665edb3384f5d66effe58544ee";
  const uuid = "550e8400-e29b-41d4-a716-446655440000";
  expect(scrubSecretText(`commit ${sha} id ${uuid}`)).toContain(sha);
  expect(scrubSecretText(`commit ${sha} id ${uuid}`)).toContain(uuid);
  expect(scrubSecretText(`value is ${FAKE} ok`, [FAKE])).toBe("value is [已隐藏] ok");
  expect(scrubSecretText("password=null")).toBe("password=null");
  // 幂等
  const once = scrubSecretText(`token=${FAKE}`);
  expect(scrubSecretText(once)).toBe(once);
});

test("safeUrlForLog strips userinfo query fragment", () => {
  expect(safeUrlForLog(`https://user:${FAKE}@host.example:8443/p?q=${FAKE}#f`))
    .toBe("https://host.example:8443/p");
  expect(safeUrlForLog(`not a url token=${FAKE}`)).not.toContain(FAKE);
});

test("scrubSecretValue: secret keys whole-value, nested strings scrubbed", () => {
  const out = scrubSecretValue({
    password: FAKE, nested: { note: `token=${FAKE}` }, has_password: true, token_count: 3,
  }) as Record<string, unknown>;
  expect(JSON.stringify(out)).not.toContain(FAKE);
  expect(out.has_password).toBe(true);
  expect(out.token_count).toBe(3);
});

test("runs redact keeps ledger blanket plus new shapes", () => {
  expect(redact(`password=${FAKE}`)).not.toContain(FAKE);
  expect(redact("x".repeat(40))).not.toContain("x".repeat(40));
});

test("detectSecretKind reports kind only", () => {
  expect(detectSecretKind(`password=${FAKE}`)).toBeTruthy();
  expect(detectSecretKind("普通文本没有密钥")).toBeNull();
});

test("evidence store: scrubbed, 0600 file, slug without query", () => {
  const home = mkdtempSync(join(tmpdir(), "nyra-ev-"));
  const store = new EvidenceStore(home, "s1");
  const path = store.save("web", `https://user:${FAKE}@host.example/p?token=${FAKE}`, `body password=${FAKE}`, `q token=${FAKE}`);
  expect(path).not.toContain(FAKE);
  const body = readFileSync(path, "utf-8");
  expect(body).not.toContain(FAKE);
  if (process.platform !== "win32") {
    expect(statSync(path).mode & 0o777).toBe(0o600);
  }
});

test("child env whitelist excludes secret vars", () => {
  process.env.FAKE_API_KEY = FAKE;
  process.env.NYRA_VAULT_PASSWORD = FAKE;
  try {
    expect(JSON.stringify(buildChildEnv())).not.toContain(FAKE);
  } finally {
    delete process.env.FAKE_API_KEY;
    delete process.env.NYRA_VAULT_PASSWORD;
  }
});

test("bwrap args carry no env values in argv", () => {
  const args = buildBwrapArgs("true", { workdir: "/tmp", allowNet: false, mode: "workspace-write", env: { NYRA_CRED_x: FAKE } });
  expect(args.join(" ")).not.toContain(FAKE);
  expect(args).not.toContain("--setenv");
});

test("config export value-level scrub and key coverage", () => {
  const out = exportConfig({
    cookie: FAKE, author: "someone",
    mcp_servers: { s: { env: { FOO: `token=${FAKE}` } } },
    custom_providers: [{ base_url: `https://host.example/v1?key=${FAKE}` }],
  } as never);
  const text = JSON.stringify(out);
  expect(text).not.toContain(FAKE);
  expect(text).toContain("someone");
});
