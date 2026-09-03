// ============================================================
// main.ts — 主入口
// ============================================================
import * as THREE from 'three';
import { gameState } from './state/game-state.ts';
import { handState } from './state/hand-state.ts';
import { interactionState } from './state/interaction-state.ts';
import { networkRefs } from './state/network-refs.ts';
import { sceneRefs } from './state/scene-refs.ts';
import { MY_SEAT, MY_NAME, MSG, DBG } from './constants.ts';
import { ZH, applyI18n, fmtFill } from './i18n/zh.ts';
import { initScene, buildWalls } from './scene.ts';
import * as interaction from './interaction.ts';
import * as board from './board.ts';
import { connect, send, startSinglePlayer } from './network.ts';
import {
  toast,
  hideLoader,
  autoSortEnabled,
  toggleAutoSort,
  currentSpeed,
  applySpeed,
  hideErrorOverlay,
} from './ui.ts';
import { on, EV } from './events.ts';
import { frameBegin, section, frameEnd } from './perf.ts';
import { drainScheduledTasks, offsetScheduledTasks, scheduledTaskCount } from './animation/scheduler.ts';

// board 触发事件, interaction / scene 订阅, 互不直接引用
on(EV.HAND_CHANGED, () => {
  interaction.recomputeSlots();
  interaction.relayoutHand(true);
});
on(EV.DISCARD_DONE, () => {
  interaction.clearSelect();
});
on(EV.BOARD_RESET, () => {
  buildWalls();
});

// ============ 收集 UI 元素引用 ============
function $<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function collectUIElements() {
  networkRefs.ui = {
    seatText: $<HTMLDivElement>('seatText') ?? undefined,
    roundText: $<HTMLSpanElement>('roundText') ?? undefined,
    statusText: $<HTMLSpanElement>('statusText') ?? undefined,
    turnText: $<HTMLSpanElement>('turnText') ?? undefined,
    wallCount: $<HTMLSpanElement>('wallCount') ?? undefined,
    dealBtn: $<HTMLButtonElement>('dealBtn') ?? undefined,
    dealCenter: $<HTMLDivElement>('dealCenter') ?? undefined,
    discardBtn: $<HTMLButtonElement>('discardBtn') ?? undefined,
    sortSuitBtn: $<HTMLButtonElement>('sortSuitBtn') ?? undefined,
    autoSortBtn: $<HTMLButtonElement>('autoSortBtn') ?? undefined,
    speedBtn: $<HTMLButtonElement>('speedBtn') ?? undefined,
    diceCenter: $<HTMLDivElement>('diceCenter') ?? undefined,
    rollBtn: $<HTMLButtonElement>('rollBtn') ?? undefined,
    diceSub: $<HTMLSpanElement>('diceSub') ?? undefined,
    toastEl: $<HTMLDivElement>('toast') ?? undefined,
    playersEl: $<HTMLDivElement>('players') ?? undefined,
    playersBox: $<HTMLDivElement>('playersBox') ?? undefined,
    loaderText: $<HTMLDivElement>('loaderText') ?? undefined,
    claimBar: $<HTMLDivElement>('claimBar') ?? undefined,
    claimBtns: $<HTMLDivElement>('claimBtns') ?? undefined,
    claimSub: $<HTMLDivElement>('claimSub') ?? undefined,
    winOverlay: $<HTMLDialogElement>('winOverlay') ?? undefined,
    winTitle: $<HTMLHeadingElement>('winTitle') ?? undefined,
    winInfo: $<HTMLParagraphElement>('winInfo') ?? undefined,
    errorOverlay: $<HTMLDialogElement>('errorOverlay') ?? undefined,
    errorTitle: $<HTMLHeadingElement>('errorTitle') ?? undefined,
    errorMsg: $<HTMLParagraphElement>('errorMsg') ?? undefined,
    loader: $<HTMLDivElement>('loader') ?? undefined,
    app: $<HTMLDivElement>('app') ?? undefined,
    restartFloat: $<HTMLDivElement>('restartFloat') ?? undefined,
    restartFloatBtn: $<HTMLButtonElement>('restartFloatBtn') ?? undefined,
    restartFloatInfo: $<HTMLDivElement>('restartFloatInfo') ?? undefined,
    countdownWrap: $<HTMLDivElement>('countdownWrap') ?? undefined,
    countdownText: $<HTMLSpanElement>('countdownText') ?? undefined,
    countdownBar: $<HTMLDivElement>('countdownBar') ?? undefined,
    testDealGroup: $<HTMLDivElement>('testDealGroup') ?? undefined,
    testDealBtn: $<HTMLButtonElement>('testDealBtn') ?? undefined,
    testScenarioSelect: $<HTMLSelectElement>('testScenarioSelect') ?? undefined,
    settingsDrawer: $<HTMLDivElement>('settingsDrawer') ?? undefined,
    settingsToggleBtn: $<HTMLButtonElement>('settingsToggleBtn') ?? undefined,
  };
  // 错误弹窗按钮
  const errorBtn = $<HTMLButtonElement>('errorBtn');
  if (errorBtn) {
    errorBtn.addEventListener('click', () => hideErrorOverlay());
  }
}

// ============ 绑定按钮 ============
function bindButtons() {
  networkRefs.ui.sortSuitBtn!.addEventListener('click', () => {
    interaction.sortAndRelayoutHand(true);
    toast(ZH.toastSorted, 1000);
  });

  // 投骰子
  networkRefs.ui.rollBtn!.addEventListener('click', () => {
    networkRefs.ui.rollBtn!.disabled = true;
    send({ type: MSG.ROLL_DICE });
  });

  // 发牌
  networkRefs.ui.dealBtn!.addEventListener('click', () => {
    if (!gameState.myDealer) return;
    networkRefs.ui.dealBtn!.disabled = true;
    networkRefs.ui.dealCenter!.classList.remove('show');
    send({ type: MSG.START_DEAL });
  });

  // 测试发牌 UI: 默认隐藏 (game.html 中 #testDealGroup 带 hidden 属性),
  // 仅调试模式 (constants.DBG: URL ?dbg=1 或 localStorage mj_dbg=1) 时显示。
  // 统一由客户端 DBG 门控, 服务端/构建期不再剔除, 避免双路径漂移。
  if (networkRefs.ui.testDealGroup) networkRefs.ui.testDealGroup.hidden = !DBG;
  if (DBG) {
    const testDealBtn = networkRefs.ui.testDealBtn;
    const testScenarioSelect = networkRefs.ui.testScenarioSelect;
    if (testDealBtn) {
      testDealBtn.addEventListener('click', () => {
        if (!gameState.myDealer) return;
        networkRefs.ui.dealBtn!.disabled = true;
        networkRefs.ui.dealCenter!.classList.remove('show');
        const scenario = testScenarioSelect ? testScenarioSelect.value : 'default';
        send({ type: MSG.TEST_DEAL, scenario });
      });
    }
  }

  // 打出按钮
  networkRefs.ui.discardBtn!.addEventListener('click', () => {
    if (gameState.currentTurn !== MY_SEAT) {
      toast(ZH.toastNotYourTurn, 1200);
      return;
    }
    if (!interactionState.selected || !handState.myHand.includes(interactionState.selected)) {
      toast(ZH.toastSelectFirst, 1500);
      return;
    }
    board.finalizeThrow(interactionState.selected);
  });

  // 设置抽屉开合 (左下角拉手)
  const drawer = networkRefs.ui.settingsDrawer;
  const drawerTab = networkRefs.ui.settingsToggleBtn;
  if (drawer && drawerTab) {
    drawerTab.addEventListener('click', () => {
      const open = drawer.classList.toggle('open');
      drawerTab.setAttribute('aria-expanded', String(open));
    });
  }

  // 自动理牌开关 (默认开) 与动画速度 1x/2x 开关
  const asb = networkRefs.ui.autoSortBtn;
  if (asb) {
    const syncAuto = () => {
      asb.classList.toggle('active', autoSortEnabled());
      asb.setAttribute('aria-pressed', String(autoSortEnabled()));
    };
    syncAuto();
    asb.addEventListener('click', () => {
      const on = toggleAutoSort();
      syncAuto();
      toast(on ? ZH.toastAutoSortOn : ZH.toastAutoSortOff, 900);
    });
  }
  const spb = networkRefs.ui.speedBtn;
  if (spb) {
    const syncSpeed = () => {
      const m = currentSpeed();
      spb.textContent = fmtFill(ZH.speedBtnFmt, { n: m });
      spb.classList.toggle('active', m === 2);
      applySpeed(m);
    };
    syncSpeed();
    spb.addEventListener('click', () => {
      const next = currentSpeed() === 2 ? 1 : 2;
      try {
        localStorage.setItem('mj_speed', String(next));
      } catch {}
      syncSpeed();
    });
  }
}

// ============ 滑块绑定 ============
function bindRange(id: any, fn: any) {
  const el = document.getElementById(id);
  const val = document.getElementById(id + 'V');
  if (!el || !val) return;
  const update = () => {
    const min = +(el as HTMLInputElement).min,
      max = +(el as HTMLInputElement).max,
      v = +(el as HTMLInputElement).value;
    el.style.setProperty('--p', ((v - min) / (max - min)) * 100 + '%');
    val.textContent = String(v);
  };
  el.addEventListener('input', () => {
    update();
    fn(+(el as HTMLInputElement).value);
  });
  update();
}

// ============ 主循环 ============
const startTime = performance.now();

function tick() {
  const now = performance.now();
  const elapsed = (now - startTime) / 1000;
  frameBegin();

  // 骰子同步 — 仅在骰子动画期间进行 (静止时跳过, 省每帧 2 次 copy)
  section('dice');
  if (sceneRefs._diceActive) {
    for (let i = 0; i < sceneRefs.diceMeshes.length; i++) {
      sceneRefs.diceMeshes[i].position.copy(sceneRefs.diceBodies[i].position);
      sceneRefs.diceMeshes[i].quaternion.copy(sceneRefs.diceBodies[i].quaternion);
    }
  }

  // 动画 (动画 update 会把 body 加入 interactionState.dirtyBodies)
  // 先驱动编排任务 (牌墙重整分波起飞等, 到期的任务会 push 新动画, 同帧即可开始插值)
  section('anim');
  drainScheduledTasks();
  // 用 swap-pop 替代 splice, 避免 array 重排开销
  let _animWrite = 0;
  for (let _animRead = 0; _animRead < interactionState.animations.length; _animRead++) {
    const a = interactionState.animations[_animRead];
    if (a.dead) {
      // 被取消的动画丢弃前先收尾: finish() 吸附到终点并触发 onDone,
      // 保证等待它的编排逻辑 (副露吸附等) 不会永远挂起;
      // 无 finish 的动画 (如骰子) 保持原行为直接丢弃
      if (typeof a.finish === 'function') a.finish();
    } else if (a.update?.()) {
      interactionState.animations[_animWrite++] = a;
    }
    // else: 动画完成, 不保留 → 释放引用 (帮助 GC)
  }
  interactionState.animations.length = _animWrite;
  // 暴露给 perf 模块用于归因
  window.__animCount = interactionState.animations.length;
  window.__schedCount = scheduledTaskCount();

  section('sync');
  // dirty 是 Map<body, mesh>, 直接遍历 dirty 即可, 无需全量遍历 4×58=232 个 obj
  // (典型 dirty size 1-5, 每帧 0.3-0.8ms → 0.02-0.05ms)
  const dirty = interactionState.dirtyBodies;
  window.__dirtyCount = dirty.size;
  if (dirty.size > 0) {
    for (const [body, mesh] of dirty) {
      if (mesh) {
        mesh.position.copy(body.position);
        mesh.quaternion.copy(body.quaternion);
      }
    }
    // 清空 dirty 集合 (下一帧动画 update 会重新标记)
    dirty.clear();
  }

  // 上家弃牌头顶箭头
  section('arrow');
  if (interactionState.discardArrow && interactionState.discardArrow.visible && gameState.lastDiscardObj) {
    gameState.lastDiscardObj.mesh.getWorldPosition(_arrowWP);
    interactionState.discardArrow.position.set(_arrowWP.x, _arrowWP.y + 0.6 + Math.sin(elapsed * 4) * 0.06, _arrowWP.z);
  }

  // 灯光动画
  section('lights');
  if (sceneRefs.lights) {
    sceneRefs.lights!.fill.position.x = -7 + Math.sin(elapsed * 0.4) * 1.2;
    sceneRefs.lights!.rim.position.z = 7 + Math.cos(elapsed * 0.3) * 1.2;
  }

  section('controls');
  // controls.update() 含阻尼计算每帧 ~0.5ms, 无交互时跳过:
  // 每次用户交互 (mousedown/wheel) 重置空闲计数, 连续 30 帧 (500ms) 无交互后跳过
  if (sceneRefs._controlsDirty || sceneRefs._controlsIdle < 30) {
    sceneRefs.controls?.update();
    sceneRefs._controlsIdle++;
    if (sceneRefs._controlsIdle > 30) sceneRefs._controlsDirty = false;
  }
  section('render');
  sceneRefs.renderer!.render(sceneRefs.scene as any, sceneRefs.camera as any);
  section(null);

  frameEnd();
  // rAF 前台时跟随显示器 (60/120/144Hz), 后台时自动暂停;
  // 之前用 setTimeout 会被浏览器节流到 60fps 上限, 且后台标签页行为不一致
  requestAnimationFrame(tick);
}

const _arrowWP = new THREE.Vector3();

// ============ 启动 ============
function main() {
  if (MY_SEAT < 0 || MY_SEAT > 3) {
    location.href = 'index.html';
    return;
  }
  // i18n: 应用 [data-i18n] 文案 (当前仅 zh, 为多语言预留)
  applyI18n();
  collectUIElements();
  initScene();
  bindButtons();
  interaction.bindInteraction();

  bindRange('feltHue', (v: any) => {
    sceneRefs.table!.feltMat.color.setHSL(v / 360, 0.55, 0.18);
  });
  bindRange('lightInt', (v: any) => {
    const f = v / 100;
    sceneRefs.lights!.key.intensity = 2.0 * f;
    sceneRefs.lights!.spot.intensity = 2.5 * f;
    sceneRefs.lights!.amb!.intensity = 0.8 * f;
  });

  // 启动主循环
  requestAnimationFrame(tick);

  let pauseAt: any = null;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      pauseAt = performance.now();
    } else {
      // 直接调用 tick() 会创建新的 rAF 链 (标签页多次切换后帧率指数级崩溃),
      // 原 rAF 链在页面恢复可见时自动恢复 — 这里只偏移所有动画的 t0 与编排任务的 startAt,
      // 让动画与任务无缝继续 (而非 snap 到终点); setTimeout 编排已改由 scheduler 驱动,
      // 不再出现切回时整段动画挤在一帧里塌缩。
      if (pauseAt !== null) {
        const offset = performance.now() - pauseAt;
        for (const a of interactionState.animations) {
          if (a.dead) continue; // dead 动画会被下一帧 swap-pop 清除, 偏移其 t0 无意义
          if (a.t0) a.t0 += offset;
        }
        offsetScheduledTasks(offset);
        // boardAnimEndTime 是墙钟, 动画冻结了它也要跟着顺延, 否则骰子阶段
        // 的 pendingDiceTurn 判断会误认为重整动画已结束
        if (gameState.boardAnimEndTime > 0) gameState.boardAnimEndTime += offset;
        pauseAt = null;
      }
    }
  });

  // 连接服务器或启动单机模式 (?mode=single 由大厅 "单人对战" 按钮触发)
  const isSingleMode = new URLSearchParams(location.search).get('mode') === 'single';
  if (isSingleMode) {
    startSinglePlayer(MY_SEAT, MY_NAME);
  } else {
    connect();
  }

  setTimeout(hideLoader, 3000);

  // resize
  window.addEventListener('resize', () => {
    sceneRefs.camera!.aspect = innerWidth / innerHeight;
    sceneRefs.camera!.updateProjectionMatrix();
    sceneRefs.renderer!.setSize(innerWidth, innerHeight);
  });
}

main();
