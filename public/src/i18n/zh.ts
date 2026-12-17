// ============================================================
// i18n/zh.ts — 中文文案字典 + data-i18n 静态替换
// ============================================================
// 用途:
//   1. 集中管理界面文案, 后续新增语言时按同结构扩展 (如 en.ts)
//   2. applyI18n() 按 data-i18n / data-i18n-ph / data-i18n-title 属性替换
//      HTML 静态文本, 动态文本 (玩家名/点数/倒计时等) 由各模块拼接后写入
//   约定: 键名与 game.html / index.html 中的 data-i18n 属性一一对应
// ------------------------------------------------------------
export const ZH: Record<string, string> = {
  // ---- game.html 状态胶囊 ----
  metaSeat: '方位',
  metaPhase: '阶段',
  metaTurn: '当前',
  metaWall: '余牌',
  metaRound: '圈局',
  metaDealer: '庄家',
  metaRoom: '房间',
  metaWallLeft: '张',
  brandName: '雀局',
  liveLabel: '实时',

  // ---- 面板信息架构 (UI 重构) ----
  panelMatch: '对局',
  panelSituation: '场况',
  panelLog: '战况',
  panelMatchNote: '庄家连庄 · 本场加算 · 当前行动者高亮',
  opsTitle: '操作',
  recentDiscards: '最近弃牌',
  noDiscards: '暂无弃牌',
  btnCollapse: '收起',
  btnExpand: '展开',
  tipCollapse: '收起面板 (状态会记住)',
  tipExpand: '展开面板',
  btnHelp: '帮助',
  btnSettings: '设置',
  aiTag: 'AI',
  statMeld: '露',
  statDiscard: '弃',
  statHand: '手',
  statMeldFull: '副露组数',
  statDiscardFull: '弃牌张数',
  statHandFull: '手牌张数',
  statMeldFmt: '副露 {n} 组',
  statDiscardFmt: '弃牌 {n} 张',
  statHandFmt: '手牌 {n} 张',
  dockWaiting: '等待其他玩家',
  dockWaitingDirFmt: '等待 {dir} 行动',
  dockWaitDice: '等待投骰',
  dockWaitDeal: '等待庄家发牌',

  // ---- 工具簇弹卡 (战况 / 说明 / 余牌 / 设置) ----
  toolLog: '志',
  toolHelp: '助',
  toolStats: '牌',
  toolSettings: '设',
  logTitle: '战况记录',
  helpTitle: '操作说明',
  statsTitle: '余牌统计',
  settingsTitle: '设置',
  statsHint: '只统计自己手牌 + 全部弃牌 + 全部副露, 不含他人暗手',
  statsCellFmt: '{tile}: 已见 {seen} 张, 剩余 {remain} 张',
  statsTotalFmt: '已见 {seen} 张',
  suitWan: '万',
  suitTong: '筒',
  suitTiao: '条',
  suitFeng: '字',
  settingsNote: '自动理牌: 摸牌后按花色顺序插入手牌 · 动画速度影响发牌与出牌动画 · 音效为 WebAudio 合成',
  tipLog: '战况记录',
  tipHelp: '操作说明',
  tipStats: '余牌统计 (基于可见牌)',
  tipSettings: '设置',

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

  // ---- 玩家小卡标签 ----
  dealerTag: '庄',
  turnNowTag: '当前',

  // ---- 行动坞 ----
  btnSort: '整理',
  btnAutoSort: '自动理牌',
  btnSpeed: '速度×1',
  btnSoundOn: '音效',
  btnSoundOff: '静音',
  btnDiscard: '打出',
  btnRoll: '投骰子',
  btnDeal: '发牌',
  btnTestDeal: '测试发牌',
  btnRestart: '再来一局',
  tipRestart: '全员准备后开始下一局',

  // ---- 操作说明弹卡 ----
  hintKeyRotate: '拖空白',
  hintKeySelect: '点手牌',
  hintKeyRearrange: '拖手牌',
  hintKeyDiscard: '右键',
  hintKeyZoom: '滚轮',
  hintKeyHelp: 'H',
  hintKeyMute: 'M',
  hintRotate: '旋转视角',
  hintSelect: '选中高亮',
  hintRearrange: '整理 (插入)',
  hintDiscard: '打出选中的牌',
  hintZoom: '缩放',
  hintHelp: '打开/关闭帮助',
  hintMute: '静音切换',

  // ---- 胡牌弹窗 / 错误弹窗 ----
  winTitle: '胡牌',
  winDraw: '流局',
  winSelfDraw: '自摸',
  errorTitle: '出错了',
  errorBtn: '知道了',

  // ---- 再来一局 ----
  btnReady: '已准备',
  btnRestartConfirm: '确认再来一局? (3秒内再点一次)',
  restartInfo: '已准备 0/4',

  // ---- 加载 ----
  loaderText: '连接中',

  // ---- index.html 大厅 ----
  lobbyBrandCh: '雀　局',
  lobbyTagline: '局域网 · 四人麻将',
  lobbyNameLabel: '输入你的名字',
  lobbyNamePh: '你的名字',
  lobbySeatLabel: '选择座位（联机）',
  lobbyRoomTitle: '房间码',
  lobbyRoomPh: '留空进大厅 / 输入码加入',
  lobbyRoomCreate: '创建新房间',
  lobbyRoomHint: '同一房间码的玩家同桌; 创建后把码分享给牌友',
  lobbyTip: '输入名字后, 可选联机座位或单人对战',
  lobbyStartBtn: '进入牌桌',
  lobbyStartSingle: '开始训练',
  lobbyInfoTitle: '服务器',
  lobbyRulesTitle: '计分速览',
  lobbyRulesText: '自摸三家各付全额 · 庄家胡牌/流局连庄 · 流局听牌者平分罚分 · 暗杠不破门前清 · 缺一门+1番',
  replayLink: '战报回放',

  // ---- 动态文案 (供 TS 模块 import 使用) ----
  // 阶段名 (setPhaseUI / reconnect restorePhase)
  phaseWaiting: '等待',
  phaseDice: '骰子',
  phaseDeal: '发牌',
  phasePlay: '出牌',
  statusDealDone: '发牌完毕',
  meTag: '你',
  disconnectedTag: '断线',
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
  winInfoDraw: '牌墙已空, 无人胡牌',
  winEndedTitle: '本局已结束',
  winEndedInfo: '等待再来一局',
  toastSorted: '已整理',
  toastNotYourTurn: '不是你的回合',
  toastSelectFirst: '请先点选一张手牌',
  toastAutoSortOn: '自动理牌已开启',
  toastAutoSortOff: '自动理牌已关闭',
  toastDrawn: '摸到一张牌',
  toastYourTurn: '轮到你出牌',
  countdownLabel: '出牌',

  // ---- 散落各模块的用户文案 (统一收口) ----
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
  // 自摸选项/认领窗口倒计时后缀 (showClaimBar)
  claimCountdownFmt: '（{sec}s）',
  // 键盘选牌回显 (interaction.echoSelection, HUD + aria-live)
  selectionEchoFmt: '已选 {tile} · 第 {idx}/{total} 张',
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
  lobbyModeHintFmt: '联机将以「{name}」坐{dir}位',
  lobbyModeHintSingle: '与 3 位 AI 牌友对局, 你坐南位',
  seatAriaFmt: '{dir}位: {name}',

  // ---- 战况日志 (play.ts / dice-deal.ts / win.ts / lobby.ts) ----
  logDealerFmt: '{dir} 做庄',
  logPhasePlay: '对局开始',
  logDiscardFmt: '{dir} 打出 {tile}',
  logMeldFmt: '{dir} 宣布「{action}」',
  logWinFmt: '{who} 胡牌 · {fan} 番',
  tenpaiLabel: '听牌判定',
  tenpaiYes: '听',
  tenpaiNo: '未听',
  winTotalLabel: '合计',
  winNextDealerFmt: '下局庄家: {dir} · {repeat}',
  winRepeatDealer: '连庄',
  winMoveDealer: '轮庄',

  // ---- 控件 tooltip (title) ----
  tipSeat: '我的方位 (庄/闲由骰子决定)',
  tipRound: '圈风·局数·本场 (每四局一圈, 庄家连庄本场+1)',
  tipPhase: '当前游戏阶段',
  tipTurn: '当前行动玩家',
  tipWall: '牌墙剩余张数',
  tipSort: '按花色与点数整理手牌',
  tipAutoSort: '开关: 摸牌后自动理牌',
  tipSpeed: '动画速度 1x/2x 切换',
  tipSound: '音效开关 (WebAudio 合成, 无外部音频资源)',
  tipDiscard: '打出选中的牌 (右键)',
  tipRoll: '投骰子决定庄家与牌墙起点',
  tipDeal: '庄家开始发牌',
  tipTestDeal: '调试: 按指定场景发牌 (仅 DBG 模式)',
};

// 简单占位符填充 (与 claim-buttons.ts 的 fmt 同构, 此处内联避免跨模块依赖)
export function fmtFill(tpl: string, vars: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/**
 * 按 data-i18n / data-i18n-ph / data-i18n-title 属性替换 HTML 静态文本。
 * 每个页面入口 (main.ts / lobby.ts) 启动时调用一次; locale 路由见 index.ts。
 * 只在调用期访问 document, 模块导入本身在 Node 下安全 (单元测试可直接 import 字典)。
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
  // data-i18n-title → title 属性 (原生 tooltip)
  document.querySelectorAll<HTMLElement>('[data-i18n-title]').forEach((el) => {
    const v = dict[el.getAttribute('data-i18n-title') || ''];
    if (typeof v === 'string') el.setAttribute('title', v);
  });
}
