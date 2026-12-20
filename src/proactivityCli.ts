// src/proactivityCli.ts — nyra proactivity：主动提醒旋钮与预期回复追踪。
//
//   nyra proactivity status                       看档位、静默时段、待等的回复、上次检查
//   nyra proactivity set --level off|low|default|high [--quiet-start HH:MM] [--quiet-end HH:MM]
//   nyra proactivity check                        现在跑一次主动检查（到点的提醒打出来，无事只留 [quiet] 一行）
//   nyra proactivity expect <谁> <等什么> by <到点时间>
//     例：nyra proactivity expect 供应商 发报价 by 明天 15:00
//   nyra proactivity expect-list                  看还在等的回复（pending/asked）
//   nyra proactivity expect-arrived <id>          标记“来了”（id 可只给前几位）
//   nyra proactivity expect-drop <id>             不等了
//   nyra proactivity devices                      现在查一遍刚上线的设备并按触发器派发
//
// 到点时间只认这几种，认不出就报错、不猜：
//   今天 15:00 / 明天 09:30 / 周五 15:00 / 2026-12-10 15:00 / 15:00（今天这个点，过了就明天）。
import {
  loadProactivityConfig,
  saveProactivityConfig,
  isQuietHours,
  isValidHHMM,
  levelAllows,
  runProactivityCheckAsync,
  addExpectedReplyAsync,
  listExpectedReplies,
  markExpectedArrivedAsync,
  dropExpectedReply,
  parseExpectedDue,
  checkDeviceOnlineTriggersAsync,
  listProactivityChecks,
  PROACTIVITY_LEVELS,
  type ProactivityLevel,
} from "./proactivity.ts";

const LEVEL_TEXT: Record<ProactivityLevel, string> = {
  off: "关",
  low: "低（只报到期的事）",
  default: "默认（到期的事 + 设备上线）",
  high: "高（再加建议卡片）",
};

function printUsage(): void {
  process.stdout.write(
    "用法：nyra proactivity <status|set|check|expect|expect-list|expect-arrived|expect-drop|devices>\n" +
      "  status   看档位、静默时段、待等的回复、上次检查\n" +
      "  set --level off|low|default|high [--quiet-start HH:MM] [--quiet-end HH:MM]\n" +
      "  check    现在跑一次主动检查（到点的提醒打出来，无事只留 [quiet] 一行）\n" +
      "  expect <谁> <等什么> by <到点时间>   例：expect 供应商 发报价 by 明天 15:00\n" +
      "  expect-list  看还在等的回复\n" +
      "  expect-arrived <id>  标记“来了”\n" +
      "  expect-drop <id>     不等了\n" +
      "  devices  现在查一遍刚上线的设备并按触发器派发\n" +
      "到点时间只认：今天/明天/周X HH:MM、YYYY-MM-DD HH:MM、HH:MM，认不出就报错、不猜。\n" +
      "静默时段内不打扰：检查只记账本、不提醒。详见 docs/proactivity.md。\n",
  );
}

function parseFlag(argv: string[], name: string): string | null {
  const idx = argv.indexOf(name);
  if (idx < 0 || idx + 1 >= argv.length) return null;
  return argv[idx + 1] ?? null;
}

export async function handleProactivity(argv: string[], home: string): Promise<number> {
  const action = argv[0];
  if (!action || action === "help" || action === "--help") {
    printUsage();
    return action ? 0 : 2;
  }

  if (action === "status") {
    const cfg = loadProactivityConfig(home);
    const quietNow = isQuietHours(cfg);
    const pending = listExpectedReplies(home).filter((x) => x.status === "pending" || x.status === "asked");
    const last = listProactivityChecks(home, 1)[0];
    process.stdout.write("主动提醒\n");
    process.stdout.write(`  档位：${LEVEL_TEXT[cfg.level]}\n`);
    process.stdout.write(`  静默时段：${cfg.quietStart}–${cfg.quietEnd}（本地时间，时段内不打扰）\n`);
    process.stdout.write(`  现在静默：${quietNow ? "是" : "否"}\n`);
    process.stdout.write(`  待等的回复：${pending.length} 条\n`);
    for (const p of pending.slice(0, 10)) {
      process.stdout.write(`    - ${p.who}的${p.what}（到 ${p.dueAt.slice(0, 16).replace("T", " ")}，${p.status === "asked" ? "已问过一次" : "还没问"}，id ${p.id.slice(0, 8)}）\n`);
    }
    process.stdout.write(`  上次检查：${last ? `${last.at.slice(0, 19).replace("T", " ")} ${last.line}` : "还没跑过"}\n`);
    return 0;
  }

  if (action === "set") {
    const level = parseFlag(argv, "--level");
    const quietStart = parseFlag(argv, "--quiet-start");
    const quietEnd = parseFlag(argv, "--quiet-end");
    const cfg = loadProactivityConfig(home);
    if (level !== null) {
      if (!(PROACTIVITY_LEVELS as string[]).includes(level)) {
        process.stderr.write(`档位只认 off / low / default / high，当前是 ${JSON.stringify(level)}。\n`);
        return 2;
      }
      cfg.level = level as ProactivityLevel;
    }
    if (quietStart !== null) {
      if (!isValidHHMM(quietStart)) {
        process.stderr.write(`静默开始时间只认 HH:MM（如 22:00），当前是 ${JSON.stringify(quietStart)}。\n`);
        return 2;
      }
      cfg.quietStart = quietStart;
    }
    if (quietEnd !== null) {
      if (!isValidHHMM(quietEnd)) {
        process.stderr.write(`静默结束时间只认 HH:MM（如 08:00），当前是 ${JSON.stringify(quietEnd)}。\n`);
        return 2;
      }
      cfg.quietEnd = quietEnd;
    }
    saveProactivityConfig(home, cfg);
    process.stdout.write(`主动提醒：档位 ${LEVEL_TEXT[cfg.level]}，静默时段 ${cfg.quietStart}–${cfg.quietEnd}。\n`);
    return 0;
  }

  if (action === "check") {
    const result = await runProactivityCheckAsync(home);
    if (result.skipped) {
      process.stdout.write(`${result.quietLine ?? "[quiet] 主动提醒已关"}\n`);
      return 0;
    }
    if (result.quiet) {
      process.stdout.write(`${result.quietLine ?? "[quiet] 没什么要提醒的"}\n`);
      return 0;
    }
    for (const n of result.nudges) process.stdout.write(`提醒：${n}\n`);
    for (const s of result.suggestions) process.stdout.write(`建议：${s}\n`);
    return 0;
  }

  if (action === "expect") {
    const byIdx = argv.indexOf("by");
    if (byIdx < 3) {
      process.stderr.write("用法：nyra proactivity expect <谁> <等什么> by <到点时间>，例：expect 供应商 发报价 by 明天 15:00\n");
      return 2;
    }
    const who = argv[1]!;
    const what = argv.slice(2, byIdx).join(" ");
    const whenText = argv.slice(byIdx + 1).join(" ");
    const dueAt = parseExpectedDue(whenText);
    if (dueAt === null) {
      process.stderr.write(`到点时间认不出来：${JSON.stringify(whenText)}。只认：今天/明天/周X HH:MM、YYYY-MM-DD HH:MM、HH:MM。\n`);
      return 2;
    }
    const item = await addExpectedReplyAsync(home, { who, what, dueAt });
    process.stdout.write(`已记下：等${who}的${what}，到 ${new Date(dueAt).toISOString().slice(0, 16).replace("T", " ")}（id ${item.id.slice(0, 8)}）。到点会在原对话问一句“来了吗？”。\n`);
    return 0;
  }

  if (action === "expect-list") {
    const items = listExpectedReplies(home);
    if (items.length === 0) {
      process.stdout.write("没有在等的回复。\n");
      return 0;
    }
    for (const it of items) {
      const statusText = it.status === "pending" ? "等着" : it.status === "asked" ? "已问过一次" : it.status === "arrived" ? "来了" : "不等了";
      process.stdout.write(`- ${it.who}的${it.what}（到 ${it.dueAt.slice(0, 16).replace("T", " ")}，${statusText}，id ${it.id.slice(0, 8)}）\n`);
    }
    return 0;
  }

  if (action === "expect-arrived" || action === "expect-drop") {
    const id = argv[1];
    if (!id) {
      process.stderr.write(`用法：nyra proactivity ${action} <id>（id 可只给前几位）。\n`);
      return 2;
    }
    const item = action === "expect-arrived" ? await markExpectedArrivedAsync(home, id) : dropExpectedReply(home, id);
    if (!item) {
      process.stderr.write(`找不到这条预期回复：${id}（可能已标记过，或 id 不对）。\n`);
      return 2;
    }
    process.stdout.write(action === "expect-arrived" ? `${item.who}的${item.what}来了，已标记。\n` : `已不追${item.who}的${item.what}了。\n`);
    return 0;
  }

  if (action === "devices") {
    const cfg = loadProactivityConfig(home);
    if (!levelAllows(cfg.level, "device")) {
      process.stdout.write(`设备上线触发现在不开（档位是 ${LEVEL_TEXT[cfg.level]}，default/high 才派发）。\n`);
      return 0;
    }
    const result = await checkDeviceOnlineTriggersAsync(home);
    if (result.dispatched.length === 0) {
      process.stdout.write(`查了 ${result.checked} 台在线设备，没有刚上线的（或没配 device.online 触发器）。\n`);
      return 0;
    }
    for (const d of result.dispatched) {
      process.stdout.write(`设备上线已派发：${d.deviceId.slice(0, 8)} → 任务 ${d.runId.slice(0, 8)}。\n`);
    }
    return 0;
  }

  process.stderr.write(`不认的操作：${action}\n`);
  printUsage();
  return 2;
}
