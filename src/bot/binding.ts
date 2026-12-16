// src/bot/binding.ts — 缺口 42 第二批：BotRunner 与持久电脑的绑定。
//
// Bot 启动时（BotRunner 构造时）调一次 resolveBotComputer：
//   - 这台 Bot 的 Soul 身份下已有电脑 → 直接用它；
//   - 有 Soul、没电脑 → 自动建一台（默认配置 1024 MB / 50% / 15 分钟；
//     建电脑本身会记 computer.created 活动，失败时不挡 Bot 启动）；
//   - 没 Soul → 返回 null，Bot 照常跑（工作目录仍是启动时的目录），
//     启动时打一条提示，告诉机主跑 `nyra soul init <agent>` 再建电脑。
// 绑定是一次性的（构造时定死）：运行中换电脑要重启 Bot——Bot 的电脑
// 与身份一一对应，不在运行中途换。async 上下文走 resolveBotComputerAsync
// （第 89 批起账本读/唤醒全 async）；构造器同步面保留登记见
// resolveBotComputer 的 @deprecated 注。
import {
  computerForAgent, computerForAgentAsync, createComputer, createComputerAsync,
  computerWorkspacePath, getComputer, getComputerAsync, wakeComputer, wakeComputerAsync,
  type BotComputer,
} from "./computer.ts";
import { soulExists, soulExistsAsync } from "../soul.ts";

export interface BotComputerBinding {
  /** 绑上的电脑。 */
  computer: BotComputer;
  /** 本次是新建的（true）还是本来就有的（false）。 */
  created: boolean;
  /** Agent 在这台电脑里的工作目录（Agent 的 workdir 落在这里）。 */
  workdir: string;
}

/** 绑定结果共用核心（第 89 批）：同步/async 两面只差 IO，组装口径一处。 */
function bindingFor(home: string, computer: BotComputer, created: boolean): BotComputerBinding {
  return { computer, created, workdir: computerWorkspacePath(home, computer) };
}

/**
 * 给定 home 与 Bot 的 Soul 身份，解析它那台电脑。返回 null 表示没接上
 * （没 Soul，或建电脑失败——内存超限、磁盘写失败等）；调用方用启动时的
 * 工作目录继续跑，并打一条提示（Bot 不因电脑接不上而拒绝启动：没电脑的
 * Bot 在第一批之前就是这么跑的）。只有读电脑账本本身失败（账本损坏）
 * 时才抛错——账本坏了是硬故障，静默降级会让 Bot 在错误的目录里跑任务。
 * @deprecated 第 89 批登记：async 路径改用 resolveBotComputerAsync；同步版
 * 保留兼容——BotRunner 构造器不能 await（绑定构造时定死、团队校验须同步
 * fail-closed 抛错，改 async 须改工厂方法与全部构造调用方），teamHandover
 * 同步定义内部互调亦走此面。
 */
export function resolveBotComputer(home: string, agent: string): BotComputerBinding | null {
  const existing = computerForAgent(home, agent);
  if (existing) return bindingFor(home, existing, false);
  if (!soulExists(home, agent)) return null;
  try {
    return bindingFor(home, createComputer(home, { agent }), true);
  } catch {
    // 已有电脑被别的进程抢先建了（createComputer 抛“已经有一台电脑”）时
    // 再读一次；内存超限等其他失败回 null，让 Bot 用启动目录兜底跑。
    const raced = computerForAgent(home, agent);
    return raced ? bindingFor(home, raced, false) : null;
  }
}

export interface AgentWorkdirResolution {
  /** 这次任务实际跑的工作目录（电脑 workspace，或回退目录）。 */
  workdir: string;
  /** 用上的电脑 id；没接电脑时为 null（调用方用回退目录跑）。 */
  computerId: string | null;
}

/**
 * resolveBotComputer 的 async 等价（第 87 批补、第 89 批账本读亦 async）：
 * 已有电脑查询/竞态重读走 computerForAgentAsync、Soul 存在性走
 * soulExistsAsync、建电脑走 createComputerAsync；校验顺序（已有电脑 →
 * Soul → 建 → 竞态重读）与降级/抛错口径和同步版逐字一致，共用
 * bindingFor 核心。async 上下文调用方（teamHandover async 四件、cli 的
 * resolveAgentWorkdirAsync）全走此面；同步版保留理由见其登记。
 */
export async function resolveBotComputerAsync(home: string, agent: string): Promise<BotComputerBinding | null> {
  const existing = await computerForAgentAsync(home, agent);
  if (existing) return bindingFor(home, existing, false);
  if (!(await soulExistsAsync(home, agent))) return null;
  try {
    return bindingFor(home, await createComputerAsync(home, { agent }), true);
  } catch {
    // 竞态重读口径同同步版：抢先建好回那台，其他失败回 null 兜底。
    const raced = await computerForAgentAsync(home, agent);
    return raced ? bindingFor(home, raced, false) : null;
  }
}

/**
 * 缺口 42 第三批：定时任务（Routine）落电脑。
 *
 * 定时任务指定了 agent（`nyra schedule add --agent <名字>`）时，解析那台
 * Bot 的电脑、把任务跑在电脑的 workspace 里（休眠的先唤醒，唤醒失败不挡
 * 任务——wakeComputer 抛错时按没接电脑处理）；没指定 agent、或没接上电脑
 * （没 Soul、建电脑失败）时回退到调用方给的目录，任务照常跑。唤醒一步
 * 出错（账本在解析与唤醒之间被别的进程改坏、或电脑被删）同样回退——回
 * 退目录就是任务原本要跑的目录（本批之前一直这么跑），不是错误的目录，
 * 所以不挡任务。只有 resolveBotComputer 本身抛错（读账本失败）时才往
 * 上抛（账本坏了是硬故障，调用方按守护进程的既有口径处理）。
 * @deprecated 第 89 批登记：async 路径改用 resolveAgentWorkdirAsync；同步版
 * 保留兼容（同步调用方与测试）。
 */
export function resolveAgentWorkdir(home: string, agent: string | null | undefined, fallbackWorkdir: string): AgentWorkdirResolution {
  if (!agent) return { workdir: fallbackWorkdir, computerId: null };
  const binding = resolveBotComputer(home, agent);
  if (!binding) return { workdir: fallbackWorkdir, computerId: null };
  try {
    const current = getComputer(home, binding.computer.id);
    if (current.state === "sleeping") wakeComputer(home, current.id);
  } catch {
    // 唤醒失败（账本在解析与唤醒之间坏了）不挡任务：按没接电脑处理。
    return { workdir: fallbackWorkdir, computerId: null };
  }
  return { workdir: binding.workdir, computerId: binding.computer.id };
}

/**
 * resolveAgentWorkdir 的 async 等价（第 87 批补、第 89 批唤醒链亦 async）：
 * 绑定走 resolveBotComputerAsync，复查/唤醒走 getComputerAsync/
 * wakeComputerAsync；回退与抛错口径同同步版逐字一致。
 */
export async function resolveAgentWorkdirAsync(home: string, agent: string | null | undefined, fallbackWorkdir: string): Promise<AgentWorkdirResolution> {
  if (!agent) return { workdir: fallbackWorkdir, computerId: null };
  const binding = await resolveBotComputerAsync(home, agent);
  if (!binding) return { workdir: fallbackWorkdir, computerId: null };
  try {
    const current = await getComputerAsync(home, binding.computer.id);
    if (current.state === "sleeping") await wakeComputerAsync(home, current.id);
  } catch {
    return { workdir: fallbackWorkdir, computerId: null };
  }
  return { workdir: binding.workdir, computerId: binding.computer.id };
}
