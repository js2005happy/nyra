import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = join(ROOT, "mobile", "scripts", "check-apk-cert.sh");
const PREFIX = "d3cd8c92";
const VALID_SHA = PREFIX + "0".repeat(56);
const tempDirs: string[] = [];

function runVerifier(output: string) {
  const dir = mkdtempSync(join(tmpdir(), "nyra-apk-cert-"));
  tempDirs.push(dir);
  const file = join(dir, "apksigner.txt");
  writeFileSync(file, output, "utf8");
  return spawnSync("bash", [SCRIPT, file, PREFIX], { encoding: "utf8" });
}

function signer(dn: string, sha: string, label = "Signer #1") {
  return [
    `${label} certificate DN: ${dn}`,
    `${label} certificate SHA-256 digest: ${sha}`,
  ].join("\n");
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("APK certificate verifier accepts standard Signer #1 output and colon-separated SHA-256", () => {
  const result = runVerifier(signer("CN=Nyra", VALID_SHA.match(/../g)!.join(":").toUpperCase()));
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(VALID_SHA);
});

test("APK certificate verifier accepts V2 Signer output", () => {
  const result = runVerifier(signer("CN=Nyra", VALID_SHA, "V2 Signer"));
  expect(result.status).toBe(0);
});

test("APK certificate verifier rejects a debug certificate subject", () => {
  const result = runVerifier(signer("CN=Android Debug", VALID_SHA));
  expect(result.status).not.toBe(0);
});

test("APK certificate verifier rejects a fingerprint with the wrong prefix", () => {
  const wrongSha = "aaaaaaaa" + "0".repeat(56);
  const result = runVerifier(signer("CN=Nyra", wrongSha));
  expect(result.status).not.toBe(0);
});

test("APK certificate verifier rejects an additional unrelated signer", () => {
  const output = [
    signer("CN=Nyra", VALID_SHA, "Signer #1"),
    signer("CN=Other", VALID_SHA.replace(/^d3cd8c92/, "d3cd8c92"), "Signer #2"),
  ].join("\n");
  const result = runVerifier(output);
  expect(result.status).not.toBe(0);
});

test("APK certificate verifier rejects empty apksigner output", () => {
  const result = runVerifier("");
  expect(result.status).not.toBe(0);
});

test("APK certificate verifier rejects malformed SHA-256 values", () => {
  const result = runVerifier(signer("CN=Nyra", "d3cd8c92:not-a-digest"));
  expect(result.status).not.toBe(0);
});
