// tests/node/test-batch72-sync-async-tree.test.ts — 第 72 批子任务 A。
// spawnSync 家族清扫：voice/vision/mediaIngest/videoCall/voiceCall 的
// 生产 async 链路改 async spawn + 进程组杀树 + 信号登记；skills/
// checkScript 同步契约被清单外调用方钉住，补 async 版并验语义对齐。
// 计时断言：两条 elapsed<4500（超时 400ms+宽限 1000ms 整组收尾，
// 构造耗时约 1.4 秒），须登记 test-batch33-timing-assertions 清单
// （本文件两条 test-batch72-sync-async-tree.test.ts:4500）；其余用
// 事件顺序/心跳文件稳定/计数断言，不用墙钟。
import { test, expect } from "bun:test";
import { existsSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  runSubprocessTreeAsync, commandResultOf, defaultAsyncCommandRunner,
  probeAudioDurationAsync, loadAudioFileAsync, localSttAvailableAsync,
  transcribeLocal, DEFAULT_VOICE_CONFIG, type VoiceAudioInput,
} from "../../src/voice.ts";
import {
  extractVideoFramesAsync, prepareVisionInputs, DEFAULT_VISION_CONFIG,
} from "../../src/vision.ts";
import {
  findYtDlpBinaryAsync, probeMediaAsync, fetchSubtitlesAsync, extractAudioAsync,
  DEFAULT_MEDIA_CONFIG,
} from "../../src/mediaIngest.ts";
import { frameSignatureAsync } from "../../src/videoCall.ts";
import { runCheckScriptAsync, validateCheckScriptDef } from "../../src/checkScript.ts";
import {
  expandInlineCommandsAsync, renderSkillAsync, renderSkillsWithinBudgetAsync,
  parseSkillText,
} from "../../src/skills.ts";
import { trackedProcessTrees } from "../../src/procTree.ts";

const BUN = process.execPath;
const PNG_BYTES = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

function tmpDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

/** 起一个忽略 SIGTERM、持续写心跳文件的孙进程，父进程长睡。 */
function hangScript(dir: string): string {
  const script = join(dir, "hang.js");
  writeFileSync(script, [
    'const { spawn } = require("node:child_process");',
    'const grandchild = "process.on(\'SIGTERM\',()=>{}); const fs=require(\'node:fs\'); setInterval(()=>fs.appendFileSync(\'heartbeat.txt\',\'x\'),50);";',
    `spawn(${JSON.stringify(BUN)}, ["-e", grandchild], { stdio: "ignore" });`,
    "setTimeout(() => {}, 30000);",
    "",
  ].join("\n"), "utf-8");
  return script;
}

test("Batch72Sync.test_voice_tree_runner_status_output_and_errors", async () => {
  const ok = await runSubprocessTreeAsync(BUN, ["-e", "console.log('out'); console.error('err')"], {
    timeoutMs: 10000, maxBuffer: 1024 * 1024, label: "batch72-test",
  });
  expect(ok.status).toBe(0);
  expect(ok.stdout).toContain("out");
  expect(ok.stderr).toContain("err");
  expect(ok.error).toBeUndefined();

  const fail = await runSubprocessTreeAsync(BUN, ["-e", "process.exit(3)"], {
    timeoutMs: 10000, maxBuffer: 1024 * 1024, label: "batch72-test",
  });
  expect(fail.status).toBe(3);
  expect(fail.error).toBeUndefined();

  const missing = await runSubprocessTreeAsync("no-such-command-batch72", [], {
    timeoutMs: 10000, maxBuffer: 1024 * 1024, label: "batch72-test",
  });
  expect(missing.status).toBeNull();
  expect(missing.error?.code).toBe("ENOENT");
  // CommandResult 口径：有 error 时丢部分输出、stderr 是错误文案。
  const mapped = commandResultOf(missing);
  expect(mapped.status).toBeNull();
  expect(mapped.stdout).toBe("");
  expect(mapped.stderr.length).toBeGreaterThan(0);

  if (process.platform !== "win32") {
    const signaled = await runSubprocessTreeAsync(BUN, ["-e", "process.kill(process.pid, 'SIGTERM')"], {
      timeoutMs: 10000, maxBuffer: 1024 * 1024, label: "batch72-test",
    });
    expect(signaled.status).toBeNull();
    expect(signaled.signal).toBe("SIGTERM");
    expect(signaled.error).toBeUndefined();
  }

  // stdin 立即 EOF（旧 spawnSync 同口径）。
  const eof = await runSubprocessTreeAsync(BUN, ["-e", "process.stdin.resume(); process.stdin.on('end', () => process.exit(0))"], {
    timeoutMs: 10000, maxBuffer: 1024 * 1024, label: "batch72-test",
  });
  expect(eof.status).toBe(0);
}, 60000);

test("Batch72Sync.test_voice_tree_runner_does_not_block_event_loop_and_registers", async () => {
  const order: string[] = [];
  const pending = runSubprocessTreeAsync(BUN, ["-e", "setTimeout(() => console.log('done'), 600)"], {
    timeoutMs: 10000, maxBuffer: 1024 * 1024, label: "batch72-register-probe",
  }).then((r) => { order.push("child-done"); return r; });
  // 在跑期间登记表里能看到它（信号转发收尸的前提）。
  let registered = false;
  for (let i = 0; i < 100 && !registered; i++) {
    registered = trackedProcessTrees().some((t) => t.label === "batch72-register-probe");
    if (!registered) await new Promise((r) => setTimeout(r, 10));
  }
  expect(registered).toBe(true);
  setTimeout(() => order.push("timer"), 50);
  const result = await pending;
  expect(result.status).toBe(0);
  // 定时器先于子进程完成触发 = 事件循环没被同步阻塞。
  expect(order).toEqual(["timer", "child-done"]);
  expect(trackedProcessTrees().some((t) => t.label === "batch72-register-probe")).toBe(false);
}, 60000);

test("Batch72Sync.test_voice_tree_runner_timeout_kills_term_ignoring_grandchild", async () => {
  if (process.platform === "win32") return;
  const dir = tmpDir("nyra-b72-hang-");
  const script = hangScript(dir);
  const started = performance.now();
  const r = await runSubprocessTreeAsync(BUN, [script], {
    timeoutMs: 400, maxBuffer: 1024 * 1024, label: "batch72-test", cwd: dir,
  });
  const elapsed = performance.now() - started;
  expect(r.status).toBeNull();
  expect(r.error?.code).toBe("ETIMEDOUT");
  expect(elapsed).toBeLessThan(4500);
  const heartbeat = join(dir, "heartbeat.txt");
  expect(existsSync(heartbeat)).toBe(true);
  const size1 = statSync(heartbeat).size;
  await new Promise((res) => setTimeout(res, 700));
  expect(statSync(heartbeat).size).toBe(size1);
}, 60000);

test("Batch72Sync.test_voice_tree_runner_output_cap_enobufs", async () => {
  const r = await runSubprocessTreeAsync(BUN, ["-e", "process.stdout.write('x'.repeat(300000))"], {
    timeoutMs: 10000, maxBuffer: 65536, label: "batch72-test",
  });
  expect(r.status).toBeNull();
  expect(r.error?.code).toBe("ENOBUFS");
  expect(r.stdout.length).toBe(65536);
}, 60000);

test("Batch72Sync.test_voice_async_variants_with_injected_runners", async () => {
  const dir = tmpDir("nyra-b72-voice-");
  const wav = Buffer.alloc(64, 0);
  wav.write("RIFF", 0, "ascii");
  wav.write("WAVE", 8, "ascii");
  writeFileSync(join(dir, "in.wav"), wav);
  const syncRunner = (cmd: string) =>
    cmd === "ffprobe"
      ? { status: 0, stdout: "12.5\n", stderr: "" }
      : { status: 0, stdout: "", stderr: "" };
  expect(await probeAudioDurationAsync(join(dir, "in.wav"), syncRunner)).toBe(12.5);
  const input = await loadAudioFileAsync("in.wav", dir, DEFAULT_VOICE_CONFIG, syncRunner);
  expect(input.kind).toBe("wav");
  expect(input.durationSeconds).toBe(12.5);

  const model = join(dir, "model.bin");
  writeFileSync(model, Buffer.alloc(10));
  const cfg = { ...DEFAULT_VOICE_CONFIG, sttLocalModel: model, sttLocalBinary: "whisper-cli" };
  const asyncRunner = async (cmd: string, args: string[]) => {
    if (args.includes("--help")) return { status: 0, stdout: "whisper", stderr: "" };
    const outIdx = args.indexOf("--output-file");
    if (outIdx >= 0) writeFileSync(`${args[outIdx + 1]}.txt`, "转写文本", "utf-8");
    return { status: 0, stdout: "", stderr: "" };
  };
  expect(await localSttAvailableAsync(cfg, asyncRunner)).toEqual({ binary: "whisper-cli" });
  const voiceInput: VoiceAudioInput = { ...input, durationSeconds: 12.5 };
  const out = await transcribeLocal(voiceInput, cfg, "whisper-cli", asyncRunner);
  expect(out.text).toBe("转写文本");
  expect(out.engine).toBe("whisper.cpp");

  // 默认 async 执行器真跑一条短命令。
  const real = await defaultAsyncCommandRunner(BUN, ["--version"]);
  expect(real.status).toBe(0);
  expect(real.stdout.trim().length).toBeGreaterThan(0);
}, 60000);

test("Batch72Sync.test_vision_and_video_async_variants", async () => {
  const dir = tmpDir("nyra-b72-vision-");
  const videoPath = join(dir, "clip.mp4");
  writeFileSync(videoPath, Buffer.alloc(1024, 0));
  const calls: string[] = [];
  const asyncRunner = async (cmd: string, args: string[]) => {
    calls.push(cmd);
    if (cmd === "ffprobe") return { status: 0, stdout: "30\n", stderr: "" };
    const pattern = args[args.length - 1]!;
    for (let i = 1; i <= 2; i++) {
      writeFileSync(pattern.replace("%03d", String(i).padStart(3, "0")), PNG_BYTES);
    }
    return { status: 0, stdout: "", stderr: "" };
  };
  const frames = await extractVideoFramesAsync(videoPath, DEFAULT_VISION_CONFIG, asyncRunner);
  expect(frames.length).toBe(2);
  expect(calls).toEqual(["ffprobe", "ffmpeg"]);

  // prepareVisionInputs（生产 async 链路）注入同步假实现照常工作。
  const prepared = await prepareVisionInputs({
    images: [], videos: ["clip.mp4"], workdir: dir, config: {},
    runCommand: (cmd: string, args: string[]) => {
      if (cmd === "ffprobe") return { status: 0, stdout: "30\n", stderr: "" };
      const pattern = args[args.length - 1]!;
      writeFileSync(pattern.replace("%03d", "001"), PNG_BYTES);
      return { status: 0, stdout: "", stderr: "" };
    },
  });
  expect(prepared.length).toBe(1);
  expect(prepared[0]!.sourceKind).toBe("video-frame");

  // frameSignatureAsync：假 ffmpeg 写 768 字节签名。
  const png = join(dir, "frame.png");
  writeFileSync(png, PNG_BYTES);
  const sig = await frameSignatureAsync(png, async (_cmd: string, args: string[]) => {
    writeFileSync(args[args.length - 1]!, Buffer.alloc(768, 7));
    return { status: 0, stdout: "", stderr: "" };
  });
  expect(sig?.length).toBe(768);
  const noFfmpeg = await frameSignatureAsync(png, async () => ({ status: null, stdout: "", stderr: "no ffmpeg" }));
  expect(noFfmpeg).toBeNull();
}, 60000);

test("Batch72Sync.test_media_async_variants", async () => {
  const dir = tmpDir("nyra-b72-media-");
  const home = tmpDir("nyra-b72-media-home-");
  expect(await findYtDlpBinaryAsync(home, async () => ({ status: 0, stdout: "2026.01.01", stderr: "" })))
    .toEqual({ path: "yt-dlp", source: "path" });
  expect(await findYtDlpBinaryAsync(home, async () => ({ status: null, stdout: "", stderr: "ENOENT" })))
    .toBeNull();

  const probe = await probeMediaAsync("https://www.youtube.com/watch?v=x", "yt-dlp", async () => ({
    status: 0,
    stdout: JSON.stringify({ title: "标题", duration: 61.4, availability: "public", is_live: false }),
    stderr: "",
  }));
  expect(probe.title).toBe("标题");
  expect(probe.durationSeconds).toBe(61);
  await expect(probeMediaAsync("https://www.youtube.com/watch?v=x", "yt-dlp", async () => ({
    status: 1, stdout: "", stderr: "Sign in to confirm",
  }))).rejects.toThrow(/疑似 DRM\/付费墙/);

  const subs = await fetchSubtitlesAsync(
    "https://www.youtube.com/watch?v=x", "yt-dlp", DEFAULT_MEDIA_CONFIG, dir,
    async (_cmd: string, args: string[]) => {
      const outIdx = args.indexOf("-o");
      writeFileSync(`${args[outIdx + 1]}.zh.vtt`, "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n你好\n", "utf-8");
      return { status: 0, stdout: "", stderr: "" };
    },
  );
  expect(subs).toEqual({ text: "你好", source: "subs" });

  const audioPath = await extractAudioAsync(
    "https://www.youtube.com/watch?v=x", "yt-dlp", DEFAULT_MEDIA_CONFIG, dir,
    async () => {
      writeFileSync(join(dir, "audio.mp3"), Buffer.alloc(2048, 1));
      return { status: 0, stdout: "", stderr: "" };
    },
  );
  expect(audioPath).toBe(join(dir, "audio.mp3"));
}, 60000);

test("Batch72Sync.test_check_script_async_real_and_stubbed", async () => {
  const hit = await runCheckScriptAsync(validateCheckScriptDef({ name: "t", command: "git --version" }));
  expect(hit.outcome).toBe("hit");
  expect(hit.stdout).toContain("git version");

  const def = validateCheckScriptDef({ name: "t", command: "true" });
  const timeout = await runCheckScriptAsync(def, {
    spawnFn: async () => ({ status: null, stdout: "partial", stderr: "", error: { code: "ETIMEDOUT", message: "timed out" } }),
  });
  expect(timeout.outcome).toBe("failed");
  expect(timeout.reason).toContain("超时");
  expect(timeout.stdout).toBe("partial");

  const tampered = { ...def, command: "git log" };
  const refused = await runCheckScriptAsync(tampered, {
    spawnFn: async () => ({ status: 0, stdout: "x", stderr: "" }),
  });
  expect(refused.outcome).toBe("failed");
  expect(refused.reason).toContain("原文不符");

  if (process.platform !== "win32") {
    process.env.NYRA_CHECK_SCRIPT_B72_SECRET = "do-not-leak-b72";
    try {
      const env = await runCheckScriptAsync(validateCheckScriptDef({ name: "t", command: "printenv" }));
      expect(env.outcome).toBe("hit");
      expect(env.stdout).not.toContain("do-not-leak-b72");
    } finally {
      delete process.env.NYRA_CHECK_SCRIPT_B72_SECRET;
    }
  }
}, 60000);

test("Batch72Sync.test_skills_inline_async_semantics", async () => {
  const trusted = { execute: true, trustedRoots: ["/r"] };
  const out = await expandInlineCommandsAsync("分支 !`echo feature-branch` 完", "x", trusted, "/r/s.md");
  expect(out).toBe("分支 feature-branch 完");

  const untrusted = await expandInlineCommandsAsync("!`echo hi`", "x", trusted, "/repo/s.md");
  expect(untrusted).toContain("未执行");
  const plan = await expandInlineCommandsAsync("!`echo hi`", "x", { trustedRoots: ["/r"] }, "/r/s.md");
  expect(plan).toContain("计划模式");
  const blocked = await expandInlineCommandsAsync("!`sudo echo hi`", "x", trusted, "/r/s.md");
  expect(blocked).toContain("已拒绝执行");
  // 第 77 批：内联命令经本机 shell 解释，命令方言随平台——cmd.exe
  // 不认 `;` 分隔与 `>&2` 写法（`echo oops >&2; exit 3` 在 cmd 下
  // 退出码 0、stdout 空，被判「命令无输出」，第 72 批 windows CI
  // 实败），也没有 true。判定口径（非零退出→命令失败+stderr、
  // 零退出无输出→命令无输出）两平台一致，测试命令按平台方言写。
  const failCmd = process.platform === "win32" ? "echo oops 1>&2 & exit 3" : "echo oops >&2; exit 3";
  const failed = await expandInlineCommandsAsync("!`" + failCmd + "`", "x", trusted, "/r/s.md");
  expect(failed).toContain("命令失败");
  expect(failed).toContain("Command failed:");
  expect(failed).toContain("oops");
  const emptyCmd = process.platform === "win32" ? "exit 0" : "true";
  const empty = await expandInlineCommandsAsync("!`" + emptyCmd + "`", "x", trusted, "/r/s.md");
  expect(empty).toContain("命令无输出");

  // 顺序执行：两条命令的副作用顺序与出现顺序一致。
  const dir = tmpDir("nyra-b72-skills-");
  const log = join(dir, "order.txt");
  const ordered = await expandInlineCommandsAsync(
    "!`echo first >> " + log + "` !`echo second >> " + log + "`",
    "x", { ...trusted, workdir: dir }, "/r/s.md",
  );
  expect(ordered).toContain("命令无输出");
  const { readFileSync } = await import("node:fs");
  // cmd 的 echo 写 CRLF 且 `echo first >>` 带尾随空格：按行 trim 后
  // 比顺序，断言仍是「两行且顺序一致」，不放宽成恒真。
  const lines = readFileSync(log, "utf-8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  expect(lines).toEqual(["first", "second"]);

  // renderSkillAsync / 预算版与同步版同文案口径。
  const skill = parseSkillText(
    "---\nname: demo\ndescription: 演示\n---\n分支 !`echo feature-branch`",
    "/r/demo.md",
  );
  const rendered = await renderSkillAsync(skill, trusted);
  expect(rendered).toContain("feature-branch");
  const budgeted = await renderSkillsWithinBudgetAsync([skill], trusted, 100000);
  expect(budgeted.text).toContain("feature-branch");
  expect(budgeted.omittedNames).toEqual([]);
}, 60000);

test("Batch72Sync.test_skills_inline_async_timeout_kills_grandchild", async () => {
  if (process.platform === "win32") return;
  const dir = tmpDir("nyra-b72-skill-hang-");
  const script = hangScript(dir);
  const started = performance.now();
  const out = await expandInlineCommandsAsync(
    "!`" + BUN + " " + script + "`", "x",
    { execute: true, trustedRoots: ["/r"], workdir: dir, timeoutMs: 400 },
    "/r/s.md",
  );
  const elapsed = performance.now() - started;
  expect(out).toContain("命令失败");
  expect(out).toContain("ETIMEDOUT");
  expect(elapsed).toBeLessThan(4500);
  const heartbeat = join(dir, "heartbeat.txt");
  expect(existsSync(heartbeat)).toBe(true);
  const size1 = statSync(heartbeat).size;
  await new Promise((res) => setTimeout(res, 700));
  expect(statSync(heartbeat).size).toBe(size1);
}, 60000);
