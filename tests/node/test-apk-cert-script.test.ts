import { test, expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const script = join(import.meta.dir, "../../mobile/scripts/check-apk-cert.sh");
const prefix = "d3cd8c92";
function runCheck(output: string) {
  const dir = mkdtempSync(join(tmpdir(), "nyra-apk-cert-"));
  const file = join(dir, "apksigner.txt");
  try {
    writeFileSync(file, output, "utf8");
    return spawnSync("bash", [script, file, prefix], { encoding: "utf8" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("APK certificate checker accepts Signer #1 output", () => {
  const result = runCheck([
    "Signer #1 certificate DN: CN=Nyra, OU=Release",
    "Signer #1 certificate SHA-256 digest: d3cd8c92" + "a".repeat(56),
    "",
  ].join("\n"));
  expect(result.status).toBe(0);
});
test("APK certificate checker accepts V2 Signer output", () => {
  const result = runCheck([
    "V2 Signer: certificate DN: C=CN, O=Nyra, CN=Nyra",
    "V2 Signer: certificate SHA-256 digest: d3cd8c92" + "b".repeat(56),
    "",
  ].join("\n"));
  expect(result.status).toBe(0);
});
test("APK certificate checker rejects a debug signer", () => {
  const result = runCheck([
    "Signer #1 certificate DN: CN=Android Debug, O=Android",
    "Signer #1 certificate SHA-256 digest: d3cd8c92" + "a".repeat(56),
  ].join("\n"));
  expect(result.status).not.toBe(0);
});
test("APK certificate checker rejects a different release fingerprint", () => {
  const result = runCheck([
    "Signer #1 certificate DN: CN=Nyra, OU=Release",
    "Signer #1 certificate SHA-256 digest: 01234567" + "a".repeat(56),
  ].join("\n"));
  expect(result.status).not.toBe(0);
});
test("APK certificate checker rejects an additional unrelated signer", () => {
  const result = runCheck([
    "Signer #1 certificate DN: CN=Nyra, OU=Release",
    "Signer #1 certificate SHA-256 digest: d3cd8c92" + "a".repeat(56),
    "Signer #2 certificate DN: CN=Other, O=Unknown",
    "Signer #2 certificate SHA-256 digest: d3cd8c92" + "b".repeat(56),
  ].join("\n"));
  expect(result.status).not.toBe(0);
});
test("APK certificate checker rejects empty apksigner output", () => {
  const result = runCheck("");
  expect(result.status).not.toBe(0);
});

test("APK certificate checker normalizes colon-separated uppercase SHA-256", () => {
  const digest = ("d3cd8c92" + "a".repeat(56)).match(/../g)!.join(":").toUpperCase();
  const result = runCheck([
    "Signer #1 certificate DN: CN=Nyra, OU=Release",
    `Signer #1 certificate SHA-256 digest: ${digest}`,
  ].join("\n"));
  expect(result.status).toBe(0);
});

test("APK certificate checker rejects malformed or truncated SHA-256", () => {
  const result = runCheck([
    "Signer #1 certificate DN: CN=Nyra, OU=Release",
    "Signer #1 certificate SHA-256 digest: d3cd8c92:not-a-digest",
  ].join("\n"));
  expect(result.status).not.toBe(0);
});


test("APK certificate checker rejects an invalid expected fingerprint prefix", () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-apk-cert-prefix-"));
  const file = join(dir, "apksigner.txt");
  try {
    writeFileSync(file, [
      "Signer #1 certificate DN: CN=Nyra, OU=Release",
      "Signer #1 certificate SHA-256 digest: d3cd8c92" + "a".repeat(56),
    ].join("\n"), "utf8");
    const result = spawnSync("bash", [script, file, "d3cd8c9z"], { encoding: "utf8" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("十六进制");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("APK certificate checker rejects a missing apksigner output file", () => {
  const dir = mkdtempSync(join(tmpdir(), "nyra-apk-cert-missing-"));
  try {
    const missing = join(dir, "missing.txt");
    const result = spawnSync("bash", [script, missing, prefix], { encoding: "utf8" });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("输出为空或文件不存在");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
