// ============================================================
// main.ts — 主入口
// ============================================================
import * as THREE from 'three';
import { gameState } from './state/game-state.ts';
import { handState } from './state/hand-state.ts';
import { interactionState } from './state/interaction-state.ts';
import { networkRefs } from './state/network-refs.ts';
import { sceneRefs } from './state/scene-refs.ts';
import { MY_SEAT, MY_NAME, MSG, DBG, ROOM_CODE } from './constants.ts';
import { T, getLocale, setLocale, applyLocaleI18n, fmtFill } from './i18n/index.ts';
import { unlockAudio, soundEnabled, toggleSound, playSound } from './audio.ts';
import { initScene, buildWalls, updateOverheadFade } from './scene.ts';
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
  initHud,
} from './ui.ts';
import { on, EV } from './events.ts';
import { frameBegin, section, frameEnd } from './perf.ts';
import { drainScheduledTasks, offsetScheduledTasks, scheduledTaskCount } from './animation/scheduler.ts';
import { updateFx, resizeRenderPipeline } from './scene/env/fx.ts';
import { LIGHTS } from './scene/env/layout.ts';
import { setShadowDirty } from './scene/shadow.ts';

// board 触发事件, interaction / scene 订阅, 互不直接引用
on(EV.HAND_CHANGED, () => {
  interaction.recomputeSlots();
  interaction.relayoutHand(true);
});
on(EV.DISCARD_DONE, () => {
  interaction.clearSelect();
});
// 出牌被拒等失步信号 → 请求服务端重发权威状态 (server/protocol.ts MSG.SYNC)
on(EV.RESYNC_REQUEST, () => {
  send({ type: MSG.SYNC });
});
on(EV.BOARD_RESET, () => {
  buildWalls();
});

// ============ 收集 UI 元素引用 (handlers 经 networkRefs.ui 读写) ============
function $<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function collectUIElements() {
  networkRefs.ui = {
    // 3D 画布挂载点
    app: $<HTMLDivElement>('app') ?? undefined,
    // 顶部状态胶囊
    seatText: $<HTMLElement>('seatText') ?? undefined,
    statusText: $<HTMLElement>('statusText') ?? undefined,
    // 玩家面板容器 (renderPlayers 写入; onWelcome 加 .on)
    playersBox: $<HTMLElement>('playersBox') ?? undefined,
    playersEl: $<HTMLElement>('playersBox') ?? undefined,
    // 投骰子 / 发牌
    diceCenter: $<HTMLElement>('diceCenter') ?? undefined,
    diceSub: $<HTMLElement>('diceSub') ?? undefined,
    rollBtn: $<HTMLButtonElement>('rollBtn') ?? undefined,
    dealCenter: $<HTMLElement>('dealCenter') ?? undefined,
    dealBtn: $<HTMLButtonElement>('dealBtn') ?? undefined,
    // 出牌
    discardBtn: $<HTMLButtonElement>('discardBtn') ?? undefined,
    turnText: $<HTMLElement>('turnText') ?? undefined,
    // 余牌
    wallCount: $<HTMLElement>('wallCount') ?? undefined,
    // 弹窗 (原生 <dialog>)
    winOverlay: $<HTMLDialogElement>('winOverlay') ?? undefined,
    winTitle: $<HTMLElement>('winTitle') ?? undefined,
    winInfo: $<HTMLElement>('winInfo') ?? undefined,
    errorOverlay: $<HTMLDialogElement>('errorOverlay') ?? undefined,
    // 再来一局浮卡
    restartFloat: $<HTMLElement>('restartFloat') ?? undefined,
    restartFloatBtn: $<HTMLButtonElement>('restartFloatBtn') ?? undefined,
    restartFloatInfo: $<HTMLElement>('restartFloatInfo') ?? undefined,
    // loader
    loader: $<HTMLElement>('loader') ?? undefined,
    loaderText: $<HTMLElement>('loaderText') ?? undefined,
    // 调试发牌 (DBG 门控)
    testDealGroup: $<HTMLElement>('testDealGroup') ?? undefined,
    testDealBtn: $<HTMLButtonElement>('testDealBtn') ?? undefined,
    testScenarioSelect: $<HTMLSelectElement>('testScenarioSelect') ?? undefined,
  };
  // 错误弹窗按钮
  const errorBtn = $<HTMLButtonElement>('errorBtn');
  if (errorBtn) {
    errorBtn.addEventListener('click', () => hideErrorOverlay());
  }
}

// ============ 绑定按钮 ============
function bindButtons() {
  $('sortSuitBtn')?.addEventListener('click', () => {
    interaction.sortAndRelayoutHand(true);
    toast(T.toastSorted, 1000);
  });

  // 投骰子
  networkRefs.ui.rollBtn?.addEventListener('click', () => {
    if (networkRefs.ui.rollBtn) networkRefs.ui.rollBtn.disabled = true;
    send({ type: MSG.ROLL_DICE });
  });

  // 发牌
  networkRefs.ui.dealBtn?.addEventListener('click', () => {
    if (!gameState.myDealer) return;
    if (networkRefs.ui.dealBtn) networkRefs.ui.dealBtn.disabled = true;
    networkRefs.ui.dealCenter?.classList.remove('show');
    send({ type: MSG.START_DEAL });
  });

  // 测试发牌 UI: 默认隐藏 (game.html 中 #testDealGroup 带 hidden 属性),
  // 仅调试模式 (constants.DBG: URL ?dbg=1 或 localStorage mj_dbg=1) 时显示。
  if (networkRefs.ui.testDealGroup) networkRefs.ui.testDealGroup.hidden = !DBG;
  if (DBG) {
    networkRefs.ui.testDealBtn?.addEventListener('click', () => {
      if (!gameState.myDealer) return;
      if (networkRefs.ui.dealBtn) networkRefs.ui.dealBtn.disabled = true;
      networkRefs.ui.dealCenter?.classList.remove('show');
      const scenario = networkRefs.ui.testScenarioSelect?.value ?? 'default';
      send({ type: MSG.TEST_DEAL, scenario });
    });
  }

  // 打出按钮
  networkRefs.ui.discardBtn?.addEventListener('click', () => {
    if (gameState.currentTurn !== MY_SEAT) {
      toast(T.toastNotYourTurn, 1200);
      return;
    }
    if (!interactionState.selected || !handState.myHand.includes(interactionState.selected)) {
      toast(T.toastSelectFirst, 1500);
      return;
    }
    board.finalizeThrow(interactionState.selected);
  });

  // 自动理牌开关 (默认开) 与动画速度 1x/2x 开关
  const asb = $<HTMLButtonElement>('autoSortBtn');
  if (asb) {
    const syncAuto = () => {
      asb.classList.toggle('on', autoSortEnabled());
      asb.setAttribute('aria-pressed', String(autoSortEnabled()));
    };
    syncAuto();
    asb.addEventListener('click', () => {
      const on = toggleAutoSort();
      syncAuto();
      toast(on ? T.toastAutoSortOn : T.toastAutoSortOff, 900);
    });
  }
  const spb = $<HTMLButtonElement>('speedBtn');
  if (spb) {
    const syncSpeed = () => {
      const m = currentSpeed();
      spb.textContent = fmtFill(T.speedBtnFmt, { n: m });
      spb.classList.toggle('on', m === 2);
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

  // 音效开关 (localStorage 持久化; 默认开启)
  const sndb = $<HTMLButtonElement>('soundBtn');
  if (sndb) {
    const syncSound = () => {
      const on = soundEnabled();
      sndb.textContent = on ? T.btnSoundOn : T.btnSoundOff;
      sndb.setAttribute('aria-pressed', String(on));
      sndb.classList.toggle('on', on);
    };
    syncSound();
    sndb.addEventListener('click', () => {
      const on = toggleSound();
      syncSound();
      // 开启时给一声确认音 (静音状态下播放是空操作, 故先切换再播)
      if (on) playSound('select');
    });
  }
}

// ============ 主循环 ============
const startTime = performance.now();

function tick() {
  const now = performance.now();
  const elapsed = (now - startTime) / 1000;
  frameBegin();

  // 俯视硬隐藏: 相机升到梁上方/贴近天花时隐藏横梁与吊灯 (一次数值比较, 无 GC)
  updateOverheadFade();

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
  const dirty = interactionState.dirtyBodies;
  window.__dirtyCount = dirty.size;
  const bodiesMoved = dirty.size > 0;
  if (bodiesMoved) {
    for (const [body, mesh] of dirty) {
      if (mesh) {
        mesh.position.copy(body.position);
        mesh.quaternion.copy(body.quaternion);
      }
    }
    // 清空 dirty 集合 (下一帧动画 update 会重新标记)
    dirty.clear();
  }
  // 阴影按需重算 (renderer.shadowMap.autoUpdate = false, 见 scene/shadow.ts):
  // 只有"物体真的动了"才需要新的阴影 pass —— 手牌/弃牌/副露位移、补间动画、
  // 牌桌重整动画、骰子飞行。静止画面 (只有氛围灯/相机阻尼在动) 不重算,
  // 每帧省两张阴影贴图 (2048 + 1024)。
  if (
    bodiesMoved ||
    interactionState.animations.length > 0 ||
    gameState.boardAnimEndTime > 0 ||
    sceneRefs._diceActive
  ) {
    setShadowDirty();
  }

  // 上家弃牌头顶箭头
  section('arrow');
  if (interactionState.discardArrow && interactionState.discardArrow.visible && gameState.lastDiscardObj) {
    gameState.lastDiscardObj.mesh.getWorldPosition(_arrowWP);
    interactionState.discardArrow.position.set(_arrowWP.x, _arrowWP.y + 0.6 + Math.sin(elapsed * 4) * 0.06, _arrowWP.z);
  }

  // 氛围灯缓移 (场景环境光效, 非 UI 可调项; 基准与 lights.ts 的 fill/rim 一致)
  // 幅度取自 LIGHTS.sway*, 现为 0: 点光在 20 单位外扫 1 m 会在白牌面上拖出一条
  // 移动的高光边, 观感就是"牌墙一直在闪"。通道保留, 要恢复只改 layout 的锚点。
  section('lights');
  if (sceneRefs.lights) {
    // 基准位置与幅度都取自 env/layout.ts 的 LIGHTS 锚点 (房间放大后不再写死 -5/5)
    sceneRefs.lights!.fill.position.x = LIGHTS.fill[0] + Math.sin(elapsed * 0.4) * LIGHTS.swayFill;
    sceneRefs.lights!.rim.position.z = LIGHTS.rim[2] + Math.cos(elapsed * 0.3) * LIGHTS.swayRim;
  }
  // 光效呼吸 (窗光光池/体积光柱的极轻微明暗浮动)。updateFx 收的是**绝对时间**
  // elapsed (秒), 不是帧间隔 —— 之前两者混用, 相位按 t² 增长, 挂机久了会变频闪。
  updateFx(elapsed);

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
  // i18n: 应用 [data-i18n] 文案 (locale: localStorage mj_locale → navigator.language)
  applyLocaleI18n();
  // 记录语言到 <html lang>: CSS 据此切换西文/中文的字体栈回退 (见 tokens.css)
  document.documentElement.lang = getLocale() === 'en' ? 'en' : 'zh-CN';
  // 音效解锁必须发生在用户手势之后 (浏览器自动播放策略)
  const unlockOnce = () => {
    unlockAudio();
    document.removeEventListener('pointerdown', unlockOnce);
    document.removeEventListener('keydown', unlockOnce);
  };
  document.addEventListener('pointerdown', unlockOnce);
  document.addEventListener('keydown', unlockOnce);
  collectUIElements();
  // 语言切换按钮: zh ⇄ en, 写入 localStorage 后整页刷新 (静态文案 + 模块级
  // 字典快照都需重载; 游戏页无进行中的客户端状态可无损切换, 大厅同理)
  const langBtn = $<HTMLButtonElement>('langBtn');
  if (langBtn) {
    const syncLang = () => {
      langBtn.textContent = getLocale() === 'zh' ? 'EN' : '中';
      langBtn.setAttribute('aria-pressed', String(getLocale() === 'en'));
    };
    syncLang();
    langBtn.addEventListener('click', () => {
      if (setLocale(getLocale() === 'zh' ? 'en' : 'zh')) location.reload();
    });
  }
  // 房间码徽标 (多房间模式): URL ?room= 携带时显示
  if (ROOM_CODE) {
    const chip = $('roomChip');
    const val = $('roomChipVal');
    if (val) val.textContent = ROOM_CODE;
    if (chip) chip.hidden = false;
  }
  initScene();
  // 调试通道 (?dbg=1): 把场景引用挂到 window, 供控制台/截图脚本排查 3D 问题
  if (DBG) {
    (window as any).__sceneRefs = sceneRefs;
    (window as any).__updateOverhead = updateOverheadFade;
    (window as any).__handState = handState;
    (window as any).__gameState = gameState;
  }
  bindButtons();
  initHud();
  interaction.bindInteraction();

  // 启动主循环
  requestAnimationFrame(tick);

  let pauseAt: any = null;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      pauseAt = performance.now();
    } else {
      // 直接调用 tick() 会创建新的 rAF 链 (标签页多次切换后帧率指数级崩溃),
      // 原 rAF 链在页面恢复可见时自动恢复 — 这里只偏移所有动画的 t0 与编排任务的 startAt,
      // 让动画与任务无缝继续 (而非 snap 到终点)。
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

  // 连接服务器或启动单机模式 (?mode=single 由大厅 "开始训练" 按钮触发)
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
    // 后期管线若已启用, 需要同步 composer 与色调 shader 的分辨率
    resizeRenderPipeline(innerWidth, innerHeight);
  });
}

main();
