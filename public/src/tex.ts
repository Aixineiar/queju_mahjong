// ============================================================
// tex.ts — 程序化纹理门面 (材质域拆分后的统一入口)
// ------------------------------------------------------------
// 纹理生成器按材质域拆到 tex/ 子目录, 本文件只负责合并与对外类型:
//   tex/common.ts   共享工具 (画布/缓存/噪点/法线/环绕绘制/随机数)
//   tex/tile.ts     牌面图集 / 牌背 / 骰面 / 筒条万字的绘制
//   tex/wood.ts     木纹颜色 / 法线 / 粗糙度
//   tex/fabric.ts   绒布 / 地毯 / 绸面 / 竹材
//   tex/ceramic.ts  青瓷 / 白瓷
//   tex/metal.ts    金属粗糙度
//   tex/art.ts      灰泥 / 宣纸 / 卷轴 / 水墨 / 屏风 / 灯笼 / 天幕 / 井口天花
//   tex/misc.ts     光晕 / 假接触阴影 / 体积光柱 / 叶团
//
// 兼容性: 调用方依旧 `import { Tex } from './tex.ts'` 并直接 `Tex.makeWood()`;
// 拆分只移动实现, 不改任何签名。各域方法内部仍通过 `this` 互相调用 ——
// 合并后的对象就是拆分前那个完整对象, 语义不变。
// ------------------------------------------------------------
import { texCommon } from './tex/common.ts';
import { texTile } from './tex/tile.ts';
import { texWood } from './tex/wood.ts';
import { texFabric } from './tex/fabric.ts';
import { texCeramic } from './tex/ceramic.ts';
import { texMetal } from './tex/metal.ts';
import { texArt } from './tex/art.ts';
import { texMisc } from './tex/misc.ts';
import type { TexApi } from './tex/types.ts';

const Tex: TexApi = Object.assign(
  {},
  texCommon(),
  texTile(),
  texWood(),
  texFabric(),
  texCeramic(),
  texMetal(),
  texArt(),
  texMisc()
);

export { Tex };
export type { TexApi };
