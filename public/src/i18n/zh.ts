// ============================================================
// i18n/zh.ts — 中文文案字典 + data-i18n 静态替换
// ============================================================
// 用途:
//   1. 集中管理界面文案, 后续新增语言时按同结构扩展 (如 en.ts)
//   2. applyI18n() 按 data-i18n / data-i18n-ph 属性替换 HTML 静态文本,
//      动态文本 (玩家名/点数/倒计时等) 由各模块拼接后写入, 不走此处
//   约定: 键名与 game.html / index.html 中的 data-i18n 属性一一对应
// ------------------------------------------------------------
export const ZH: Record<string, string> = {
  // ---- game.html 顶栏 ----
  brandCh: '雀　局',
  brandEn: 'M A H J O N G · L A N',
  metaSeat: '方位',
  metaPhase: '阶段',
  metaTurn: '当前',
  metaWall: '余牌',

  // ---- 玩家面板 ----
  playersTitle: '玩 家 列 表',
  dealerTag: '庄',

  // ---- 设置抽屉 ----
  settingsTitle: '桌 · 台 · 设 置',
  labelFeltHue: '台面色',
  labelLightInt: '灯光',
  btnSort: '整理',
  btnAutoSort: '自动理牌',
  btnSpeed: '速度×1',
  btnDiscard: '打出',
  settingsToggle: '设置',
  settingsClose: '收起',

  // ---- 中央按钮 ----
  btnRoll: '投 骰 子',
  btnDeal: '发 牌',
  btnTestDeal: '测试发牌',

  // ---- 操作提示 ----
  hintRotate: '左键拖空白 旋转视角',
  hintSelect: '左键点手牌 选中高亮',
  hintRearrange: '左键拖手牌 整理(插入)',
  hintDiscard: '右键 打出选中的牌',
  hintZoom: '滚轮 缩放',

  // ---- 胡牌弹窗 / 错误弹窗 ----
  winTitle: '胡 牌',
  errorTitle: '出错了',
  errorBtn: '知道了',

  // ---- 再来一局 ----
  btnRestart: '再 来 一 局',
  restartInfo: '已准备 0/4',

  // ---- 加载 ----
  loaderText: '连 接 中',

  // ---- index.html 大厅 ----
  lobbyBrandCh: '雀　局',
  lobbyBrandEn: 'M A H J O N G · L A N · LOBBY',
  lobbyNameLabel: '输入你的名字',
  lobbyNamePh: '你的名字',
  lobbySeatLabel: '选择座位（联机）',
  lobbyBtnGo: '进　入　牌　桌',
  lobbySepSp: 'SINGLE · PLAYER',
  lobbyBtnAi: '单人对战 · 与 3 AI 对局',
  lobbyTip: '输入名字后, 可选联机座位或单人对战',

  // ---- 动态文案 (供 TS 模块 import 使用) ----
  // 阶段名 (setPhaseUI / reconnect restorePhase)
  phaseWaiting: '等待',
  phaseDice: '骰子',
  phaseDeal: '发牌',
  phasePlay: '出牌',
  statusDealDone: '发牌完毕',
  meTag: '(你)',
  disconnectedTag: '(断线)',
  emptySeat: '空位',
  diceSubYourTurn: '轮到你投骰子',
  diceSubWaitRearrange: '轮到你投骰子 (等待整理完毕)',
  dealSubDealer: '你是庄家, 请发牌',
  turnTagMe: '(你)',
  statusDisconnected: '已断开',
  statusReconnecting: '已断开, 重连中',
  loaderWaiting: '等待其他玩家...',
  loaderReady: '准备开始...',
  loaderPaused: '页面后台, 暂停重连 (回到页面自动恢复)',
  claimPass: '过',
  claimWin: '胡',
  claimKong: '杠',
  claimPong: '碰',
  claimCkong: '暗杠',
  claimAddKong: '续杠',
  claimSelfWin: '自摸胡',
  claimContinue: '继续',
  // 带占位符的动态文案, 由 claim-buttons.ts 的 fmt() 填充
  claimOfferSubtitle: '{seat} 打出 {tile}',
  tenpaiDiscardHint: '打{discard}听{waits}',
  tenpaiListenHint: '听{waits}',
  winDraw: '流 局',
  winSelfDraw: '自 摸',
  winInfoDraw: '牌墙已空, 无人胡牌',
  winEndedTitle: '本局已结束',
  winEndedInfo: '等待再来一局',
  btnReady: '已 准 备',
  toastSorted: '已整理',
  toastNotYourTurn: '不是你的回合',
  toastSelectFirst: '请先点选一张手牌',
  toastAutoSortOn: '自动理牌已开启',
  toastAutoSortOff: '自动理牌已关闭',
  toastDrawn: '摸到一张牌',
  toastYourTurn: '轮到你出牌',
  countdownLabel: '出牌',
};

// 阶段名映射: 协议 phase 字符串 → 显示文案 (dice-deal.ts setPhaseUI / reconnect.ts 复用)
export function phaseName(p: string): string {
  return (
    ({ waiting: ZH.phaseWaiting, dice: ZH.phaseDice, deal: ZH.phaseDeal, play: ZH.phasePlay } as Record<
      string,
      string
    >)[p] || p
  );
}

/**
 * 按 data-i18n / data-i18n-ph 属性替换 HTML 静态文本。
 * 每个页面入口 (main.ts / lobby.ts) 启动时调用一次。
 */
export function applyI18n(dict: Record<string, string> = ZH): void {
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const v = dict[el.getAttribute('data-i18n') || ''];
    if (typeof v === 'string') el.textContent = v;
  });
  document.querySelectorAll<HTMLElement>('[data-i18n-ph]').forEach((el) => {
    const v = dict[el.getAttribute('data-i18n-ph') || ''];
    if (typeof v === 'string') el.setAttribute('placeholder', v);
  });
}
