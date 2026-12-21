// ============================================================
// animation/scheduler.ts — rAF 驱动的任务调度 (动画编排层)
// ============================================================
// 编排任务不要退回 setTimeout 链: 牌墙重整动画曾因此膨胀到约 274 个定时器,
// 只能靠"理论时长 2 倍 + 100ms"之类的猜测兜底。setTimeout 的问题:
//   1. 后台标签页只被节流不被暂停 → 切回时整段动画塌缩在一帧里;
//   2. 与 rAF 补间的时间轴不同源, visibilitychange 只能修补间的 t0,
//      修不了这些定时器。
// 这里把编排任务放进同一张 performance.now() 时间轴, 由主循环 tick 驱动:
//   - 后台时 rAF 暂停 → 任务自然冻结; 恢复时统一偏移 startAt 无缝续播;
//   - 任务异常被捕获, 不会打断整个主循环。
// 显式例外: wall-ops.ts 的牌墙预构建 (startWallPrebuild) 用 setTimeout(0)
// 做离线几何分块, 它不产生动画状态/位姿补间, 只把 136 张牌的顶点写进预分配
// buffer; 与本文件约束的「运行时动画编排定时器」不是同一类, 不属于退回 setTimeout 链。

export interface ScheduledTask {
  startAt: number; // performance.now() 时间轴上的执行时刻
  run: () => void;
  cancelled: boolean;
}

const tasks: ScheduledTask[] = [];

/** 延时执行 (基于 performance.now(), 由主循环驱动, 后台自动暂停) */
export function scheduleAt(delayMs: number, run: () => void): ScheduledTask {
  const t: ScheduledTask = {
    startAt: performance.now() + Math.max(0, delayMs),
    run,
    cancelled: false,
  };
  tasks.push(t);
  return t;
}

/** 取消单个任务 (幂等, 已执行过的任务再取消无效果) */
export function cancelTask(t?: ScheduledTask | null): void {
  if (t) t.cancelled = true;
}

/** 逐帧驱动: 执行所有到期且未取消的任务。任务内部可继续 scheduleAt (当帧入队, 到期才执行)。 */
export function drainScheduledTasks(): void {
  if (!tasks.length) return;
  const now = performance.now();
  let w = 0;
  for (let r = 0; r < tasks.length; r++) {
    const t = tasks[r];
    if (t.cancelled) continue;
    if (t.startAt > now) {
      tasks[w++] = t;
      continue;
    }
    try {
      t.run();
    } catch (e) {
      console.error('[scheduler] 调度任务执行异常', e);
    }
  }
  tasks.length = w;
}

/** 标签页恢复可见: 未执行任务整体向后平移 offsetMs (与补间 t0 偏移同源, 无缝续播) */
export function offsetScheduledTasks(offsetMs: number): void {
  for (const t of tasks) {
    if (!t.cancelled) t.startAt += offsetMs;
  }
}

/** 当前排队中的编排任务数 (perf 归因用) */
export function scheduledTaskCount(): number {
  return tasks.length;
}
