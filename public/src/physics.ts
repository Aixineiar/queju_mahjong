// ============================================================
// physics.ts — 轻量 transform 容器 (cannon-es API 兼容层)
// ============================================================
// 本游戏的牌/骰子全部是 KINEMATIC: 位置只由动画系统 (tweenBody) 驱动,
// 不需要真实物理模拟。此模块提供 Vec3/Quaternion/Body/World 等与
// cannon-es 同名的轻量实现, 让 scene/board/animation 代码保持
// "物理引擎"式的读写姿势, 同时避免引入 ~200KB 的真物理库。
//
// P1-4 修复: 移除了历史遗留的 buildTablePhysics 静态碰撞体 + 摩擦/弹性
// ContactMaterial 配置 (world.step 为 no-op, 这些参数对渲染与动画零影响)。
// 本模块只保留牌/骰子动画所需的 transform 容器 API; 若未来需要真实动力学
// (骰子滚落/弃牌碰撞), 把本模块的 import 换回 cannon-es 即可, 调用方无需修改。
// ------------------------------------------------------------
// === 轻量 Vec3 (兼容 CANNON.Vec3 API) ===
export class Vec3 {
  x: number;
  y: number;
  z: number;
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  set(x: number, y: number, z: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    return this;
  }
  copy(v: Vec3): this {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }
  clone(): Vec3 {
    return new Vec3(this.x, this.y, this.z);
  }
  setZero(): this {
    this.x = 0;
    this.y = 0;
    this.z = 0;
    return this;
  }
}

// === 轻量 Quaternion (兼容 CANNON.Quaternion API) ===
export class Quaternion {
  x: number;
  y: number;
  z: number;
  w: number;
  constructor(x = 0, y = 0, z = 0, w = 1) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
  }
  set(x: number, y: number, z: number, w: number): this {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
    return this;
  }
  copy(q: Quaternion): this {
    this.x = q.x;
    this.y = q.y;
    this.z = q.z;
    this.w = q.w;
    return this;
  }
  setFromAxisAngle(axis: Vec3, angle: number): this {
    const halfAngle = angle / 2;
    const s = Math.sin(halfAngle);
    this.x = axis.x * s;
    this.y = axis.y * s;
    this.z = axis.z * s;
    this.w = Math.cos(halfAngle);
    return this;
  }
}

// === Body 类 (兼容 CANNON.Body API, KINEMATIC 模式) ===
// Body 同时有静态常量 KINEMATIC/DYNAMIC/STATIC:
// 既可作为类型 (类型注解), 也可作为构造器 (new CANNON.Body(...))
export class Body {
  static readonly KINEMATIC = 1;
  static readonly DYNAMIC = 2;
  static readonly STATIC = 4;

  position: Vec3;
  quaternion: Quaternion;
  type: number = Body.KINEMATIC;
  mass: number = 0;
  material: PhysicsMaterial | null = null;
  shapes: any[] = [];
  userData: any = undefined;
  allowSleep: boolean = false;
  sleepState: number = 0;
  velocity: Vec3 = new Vec3();
  angularVelocity: Vec3 = new Vec3();

  constructor(opts: { mass?: number; type?: number; material?: PhysicsMaterial; shape?: any; position?: Vec3 } = {}) {
    this.position = opts.position ? opts.position.clone() : new Vec3();
    this.quaternion = new Quaternion();
    if (opts.type !== undefined) this.type = opts.type;
    if (opts.mass !== undefined) this.mass = opts.mass;
    if (opts.material) this.material = opts.material;
    if (opts.shape) this.shapes.push(opts.shape);
  }

  addShape(shape: any): void {
    this.shapes.push(shape);
  }

  wakeUp(): void {
    this.sleepState = 0;
  }

  sleep(): void {
    this.sleepState = 1;
  }
}

// === 轻量 Material 别名 (兼容 CANNON.Material API) ===
export { PhysicsMaterial as Material };

// === 轻量 Material (兼容 CANNON.Material API) ===
export class PhysicsMaterial {
  name: string;
  constructor(name: string) {
    this.name = name;
  }
}

// === 轻量 Box shape (兼容 CANNON.Box API) ===
export class Box {
  halfExtents: Vec3;
  constructor(halfExtents: Vec3) {
    this.halfExtents = halfExtents;
  }
}

// === 轻量 Plane shape ===
export class Plane {}

// === 轻量 World (兼容 CANNON.World API, step 为 no-op) ===
export class World {
  gravity: Vec3 = new Vec3(0, -9.82, 0);
  bodies: Body[] = [];

  constructor(_opts: any = {}) {}

  addBody(body: Body): void {
    this.bodies.push(body);
  }

  removeBody(body: Body): void {
    const idx = this.bodies.indexOf(body);
    if (idx >= 0) this.bodies.splice(idx, 1);
  }

  // step 为 no-op: 所有 Body 为 KINEMATIC, 位置由动画系统控制
  step(_dt: number, _timeSinceLastCalled?: number, _maxSubSteps?: number): void {
    // 故意留空 — 轻量模式下不进行物理模拟
  }
}

// === 创建世界实例 (与原 cannon-es API 一致) ===
const world = new World({ gravity: new Vec3(0, -9.82, 0) });
const matTile = new PhysicsMaterial('tile');

export { world, matTile };
