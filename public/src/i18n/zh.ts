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
  metaRound: '圈局',

  // 再来一局进度 (win.ts onRestartProgress)
  restartProgressPrefix: '已准备',

  // 圈风/局数/本场 (roundMetaText 拼接)
  windEast: '东',
  windSouth: '南',
  windWest: '西',
  windNorth: '北',
  handNumOne: '一',
  handNumTwo: '二',
  handNumThree: '三',
  handNumFour: '四',
  roundTextFmt: '{wind}圈{hand}局·本{honba}',

  // ---- 通用 ----
  defaultPlayerName: '玩家',
  singleModeNote: '单机模式 (无服务端)',
  serverNoteFmt: '服务器: {host}',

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

  // ---- 散落各模块的用户文案 (原为硬编码, 统一收口) ----
  toastDrawFirst: '请先摸牌',
  toastWallReshuffle: '重新整理牌墙...',
  toastWallResetStart: '骰子阶段开始',
  toastYouDealerFmt: '你是庄家({dir}),请点击「发牌」',
  toastDealerWaitFmt: '庄家:{dir},等待发牌',
  diceSubWaitFmt: '等待 {dir} 投骰子',
  toastDiceRolledFmt: '你投了 {sum} 点 ({a}+{b})',
  toastSeatAtFmt: '你坐在 {dir} 位',
  errSeatTakenTitle: '座位已被占用',
  errSeatTakenMsg: '该座位已被其他玩家选择, 请回大厅重新选座',
  toastPlayerLeftFmt: '{name} 离开了',
  toastPlayerDisconnectedFmt: '{name} 断线, 等待重连...',
  toastPlayerReconnectedFmt: '{name} 已重连',
  toastAutoDiscard: '出牌超时, 已自动代打',
  claimActionableSuffix: ' · 可操作',
  claimActionableOnly: '可操作',
  toastAddKongFmt: '{dir} 续杠',
  toastPongDiscard: '你已碰, 请出牌',
  toastReconnected: '重连成功, 状态已恢复',
  winYou: '你',
  winWhoFmt: '{who} 胡牌',
  winPointFmt: '（{dir} 点炮）',
  winScoreError: '[结算异常: 算番失败, 已按基准 1 番计]',
  toastSelectFirstRight: '先左键选一张牌, 再右键打出',
  loaderReconnectFmt: '{msg} ({sec}s 后重连...)',
  toastDisconnectedFmt: '与服务器断开, {sec}秒后重连',
  speedBtnFmt: '速度×{n}',
  errCannotJoin: '无法加入',
  fanUnit: '番',
  lobbyTipMultiFmt: '联机: 将以「{name}」坐在{dir}位',
  lobbyTipSingleFmt: '可点击「单人对战」, 与 3 个 AI 在座位 0({dir})对局',
  seatAriaFmt: '{dir}位: {name}',

  // ---- 再来一局二次确认 ----
  btnRestartConfirm: '确认再来一局? (3秒内再点一次)',

  // ---- 控件 tooltip (title) ----
  tipSeat: '我的方位 (庄/闲由骰子决定)',
  tipRound: '圈风·局数·本场 (每四局一圈, 庄家连庄本场+1)',
  tipPhase: '当前游戏阶段',
  tipTurn: '当前行动玩家',
  tipWall: '牌墙剩余张数',
  tipSort: '按花色与点数整理手牌 (S 键)',
  tipAutoSort: '开关: 摸牌后自动理牌',
  tipSpeed: '动画速度 1x/2x 切换 (F 键)',
  tipDiscard: '打出选中的牌 (右键 / D 键)',
  tipRoll: '投骰子决定庄家与牌墙起点',
  tipDeal: '庄家开始发牌',
  tipTestDeal: '调试: 按指定场景发牌 (仅 DBG 模式)',
  tipSettingsToggle: '打开/收起设置抽屉',
  tipFeltHue: '调整台面呢绒色调',
  tipLightInt: '调整灯光强度百分比',
};

/**
 * 圈风/局数/本场的顶栏文案: '东圈一局·本0'。
 * 服务端 PHASE / RECONNECT_STATE 消息附带 roundWind/handNumber/honba 三个字段,
 * 此处只做纯展示拼接; 后续多语言只需替换字典模板。
 */
const _HAND_NUM_CN: Record<string, string> = {
  1: ZH.handNumOne,
  2: ZH.handNumTwo,
  3: ZH.handNumThree,
  4: ZH.handNumFour,
};

export function roundMetaText(roundWind: string, handNumber: number, honba: number): string {
  const hand = _HAND_NUM_CN[handNumber] ?? String(handNumber); // 超过四局用数字
  return roundTextFmtFill(ZH.roundTextFmt, { wind: roundWind, hand, honba: String(honba) });
}

// 简单占位符填充 (与 claim-buttons.ts 的 fmt 同构, 此处内联避免跨模块依赖)
export function fmtFill(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}
const roundTextFmtFill = fmtFill;

// 阶段名映射: 协议 phase 字符串 → 显示文案 (dice-deal.ts setPhaseUI / reconnect.ts 复用)
export function phaseName(p: string): string {
  return (
    (
      { waiting: ZH.phaseWaiting, dice: ZH.phaseDice, deal: ZH.phaseDeal, play: ZH.phasePlay } as Record<string, string>
    )[p] || p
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
  // data-i18n-title → title 属性 (原生 tooltip, 此前全站 0 个 title)
  document.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    const v = dict[el.getAttribute('data-i18n-title') || ''];
    if (typeof v === 'string') el.setAttribute('title', v);
  });
}
