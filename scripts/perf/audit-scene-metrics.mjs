// ============================================================
// scripts/perf/audit-scene-metrics.mjs — 渲染结构/预算可复跑探针 (R-FIX-01)
// ------------------------------------------------------------
// 用途: 在 Edge headless (SwiftShader) 下读取 three 运行时结构指标与 GL 层
//       分配/上传记录, 为 MOD-01/02/03/05 与优化方案 §4.1 提供前后对比证据。
// 注意: SwiftShader 的 FPS/帧时间不代表真机; 本脚本只报结构/尺寸/调用数/上传数。
//
// 用法:
//   node scripts/perf/audit-scene-metrics.mjs --dist tmp/render-dist --out tmp/render-metrics/after \
//        [--viewport 1400x900] [--dpr 1|2] [--play] [--mobile] [--wait 8000] [--shot] [--fullpage]
//   --dist 可指向任意 Vite 构建产物目录 (默认 dist); 脚本自起临时静态服务器, 不改 dist/。
//   --play 会等单机对局进入 play 阶段 (用于对局态 draw calls); 默认初始/等待态。
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf('--' + name);
  if (i < 0) return def;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}
const DIST = path.resolve(ROOT, String(arg('dist', 'dist')));
const OUT = path.resolve(ROOT, String(arg('out', 'tmp/render-metrics')));
const [VW, VH] = String(arg('viewport', '1400x900')).split('x').map(Number);
const DPR = Number(arg('dpr', '1'));
const MOBILE = !!arg('mobile', false);
const PLAY = !!arg('play', false);
const SHOT = !!arg('shot', false);
const FULLPAGE = !!arg('fullpage', false);
const WAIT = Number(arg('wait', PLAY ? 5000 : 7000));
// --hw: 不强制 SwiftShader, 用本机硬件 GPU (仅作功能/交互快速验证; 结构指标主证据仍用默认 SW 口径)
const HW = !!arg('hw', false);
const TAG = String(arg('tag', `${VW}x${VH}-dpr${DPR}${MOBILE ? '-mobile' : ''}${PLAY ? '-play' : ''}`));
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

if (!fs.existsSync(path.join(DIST, 'game.html'))) {
  console.error('[metrics] dist dir 缺少 game.html:', DIST);
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });

// ---- 临时静态服务器 (复用生产 createServeStatic; 只读) ----
process.env.NODE_ENV = 'production';
const { createServeStatic } = await import(pathToFileURL(path.join(ROOT, 'server', 'static.ts')).href);
const serve = createServeStatic({
  publicDir: path.join(ROOT, 'public'),
  distDir: DIST,
  nodeModulesDir: path.join(ROOT, 'node_modules'),
  libDir: path.join(ROOT, 'lib'),
  testMode: true,
  manualTest: true,
});
const server = http.createServer((req, res) => {
  serve(req, res);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const PORT = server.address().port;
const URL = `http://127.0.0.1:${PORT}/game.html?mode=single&seat=0&name=RenderAudit&dbg=1`;

const require = createRequire(path.join(ROOT, 'package.json'));
const puppeteer = require('puppeteer');
const browser = await puppeteer.launch({
  headless: true,
  executablePath: CHROME,
  userDataDir: fs.mkdtempSync(path.join(process.env.TEMP || '.', 'queju-render-probe-')),
  args: HW
    ? [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--ignore-gpu-blocklist',
        '--hide-scrollbars',
        '--disable-lcd-text',
        '--force-color-profile=srgb',
      ]
    : [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--hide-scrollbars',
        '--disable-lcd-text',
        '--force-color-profile=srgb',
      ],
});
const logs = [];
const page = await browser.newPage();
await page.setViewport({ width: VW, height: VH, deviceScaleFactor: DPR, isMobile: MOBILE, hasTouch: MOBILE });

// GL 层探针: 记录纹理上传 / RT 存储分配 / MSAA renderbuffer 的实际尺寸与次数
await page.evaluateOnNewDocument(() => {
  const rec = (name, obj) => {
    (window.__glAllocs = window.__glAllocs || []).push({ fn: name, ...obj });
  };
  const P = globalThis.WebGL2RenderingContext && globalThis.WebGL2RenderingContext.prototype;
  if (!P) return;
  const srcDim = (s) => ({
    w: (s && (s.videoWidth || s.width || s.displayWidth)) || 0,
    h: (s && (s.videoHeight || s.height || s.displayHeight)) || 0,
  });
  const wrap = (name, fn) => {
    const orig = P[name];
    if (typeof orig !== 'function') return;
    P[name] = function (...a) {
      try {
        fn(a);
      } catch {
        /* 探针不影响渲染 */
      }
      return orig.apply(this, a);
    };
  };
  wrap('texImage2D', (a) => {
    // 9 参: (target, level, internalformat, width, height, border, format, type, source)
    if (a.length >= 9 && typeof a[3] === 'number')
      rec('texImage2D', { target: a[0], level: a[1], w: a[3], h: a[4], internal: a[2] });
    else if (a.length >= 6 && a[5] && typeof a[5] === 'object') {
      const d = srcDim(a[5]);
      rec('texImage2D', { target: a[0], level: a[1], w: d.w, h: d.h, internal: a[2] });
    }
  });
  wrap('texStorage2D', (a) => rec('texStorage2D', { target: a[0], levels: a[1], w: a[3], h: a[4], internal: a[2] }));
  wrap('texSubImage2D', (a) => {
    if (a.length >= 9 && typeof a[5] === 'number')
      rec('texSubImage2D', { target: a[0], level: a[1], w: a[5], h: a[6], internal: a[7] });
    else if (a.length >= 7 && a[6] && typeof a[6] === 'object') {
      const d = srcDim(a[6]);
      rec('texSubImage2D', { target: a[0], level: a[1], w: d.w, h: d.h, internal: a[4] });
    }
  });
  wrap('renderbufferStorageMultisample', (a) =>
    rec('renderbufferStorageMultisample', { target: a[0], samples: a[1], internal: a[2], w: a[3], h: a[4] })
  );
  wrap('renderbufferStorage', (a) => rec('renderbufferStorage', { target: a[0], internal: a[1], w: a[2], h: a[3] }));
});

page.on('console', (m) => {
  const t = m.text();
  if (t.startsWith('[perf]') || /\[(room|env|fx|scene|tex|wall)\]|error|warn/i.test(t))
    logs.push({ kind: 'console.' + m.type(), text: t.slice(0, 600) });
});
page.on('pageerror', (e) => logs.push({ kind: 'pageerror', text: String(e.message).slice(0, 600) }));
page.on('requestfailed', (r) =>
  logs.push({ kind: 'requestfailed', text: r.url() + ' :: ' + (r.failure()?.errorText || '') })
);

await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForFunction(
  () =>
    window.__sceneRefs &&
    window.__sceneRefs.renderer &&
    window.__sceneRefs.scene &&
    window.__sceneRefs.scene.children.length > 0,
  { timeout: 90000 }
);
if (PLAY) {
  try {
    await page.waitForFunction(() => window.__gameState && window.__gameState.phase === 'play', {
      timeout: 120000,
      polling: 500,
    });
  } catch {
    logs.push({ kind: 'probe', text: 'play phase wait timed out; collecting current state' });
  }
}
await new Promise((r) => setTimeout(r, WAIT));

const collect = () => {
  const refs = window.__sceneRefs;
  const scene = refs.scene,
    renderer = refs.renderer,
    camera = refs.camera;
  const info = renderer.info;
  const gl = renderer.getContext();
  const extAniso = gl.getExtension('EXT_texture_filter_anisotropic');
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const glinfo = {
    vendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    maxSamples: gl.getParameter(gl.MAX_SAMPLES),
    maxAniso: extAniso ? gl.getParameter(extAniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) : null,
  };
  info.autoReset = false;
  // 先跳过阴影 pass 量主 pass (阴影脏标记可能来自并行 tick 的动画)
  renderer.shadowMap.needsUpdate = false;
  info.reset();
  renderer.render(scene, camera);
  const main = { calls: info.render.calls, triangles: info.render.triangles };
  renderer.shadowMap.needsUpdate = true;
  info.reset();
  renderer.render(scene, camera);
  const withShadow = { calls: info.render.calls, triangles: info.render.triangles };
  info.autoReset = true;
  info.reset();
  const programs = (info.programs || []).length;

  const matList = new Map();
  const texList = new Map();
  const addTex = (t, owner) => {
    if (!t || !t.isTexture) return;
    let e = texList.get(t.uuid);
    if (!e) {
      const src = t.source || {};
      const img = src.data || t.image || {};
      e = {
        w: img.width || 0,
        h: img.height || 0,
        type: t.constructor?.name || 'Texture',
        colorSpace: t.colorSpace,
        aniso: t.anisotropy,
        mips: !!t.generateMipmaps,
        minFilter: t.minFilter,
        magFilter: t.magFilter,
        wrap: [t.wrapS, t.wrapT],
        sourceUuid: src.uuid || t.uuid,
        owners: [],
      };
      texList.set(t.uuid, e);
    }
    if (!e.owners.includes(owner) && e.owners.length < 4) e.owners.push(owner);
    return e;
  };
  let meshes = 0,
    visMeshes = 0,
    totalTris = 0,
    groupsTotal = 0,
    tileMeshes6 = 0;
  let wallMesh = null;
  const lights = [];
  const bigGroups = [];
  const visOf = (o) => {
    let p = o;
    while (p) {
      if (p.visible === false) return false;
      p = p.parent;
    }
    return true;
  };
  scene.traverse((o) => {
    if (o.isLight) {
      lights.push({ type: o.type, intensity: o.intensity, castShadow: !!o.castShadow });
    }
    if (!o.isMesh) return;
    meshes++;
    const vis = visOf(o);
    if (vis) visMeshes++;
    const g = o.geometry;
    let tris = 0;
    if (g) {
      tris = g.index ? g.index.count / 3 : g.attributes.position ? g.attributes.position.count / 3 : 0;
      if (o.isInstancedMesh) tris *= o.count;
      const ng = g.groups?.length || 0;
      groupsTotal += ng;
      if (ng > 10)
        bigGroups.push({ tris: Math.round(tris), groups: ng, mats: Array.isArray(o.material) ? o.material.length : 1 });
      if (ng === 6 && Array.isArray(o.material) && o.material.length === 6) tileMeshes6++;
    }
    totalTris += tris;
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      if (!m) continue;
      const key = m.uuid;
      let me = matList.get(key);
      if (!me) {
        me = {
          type: m.constructor?.name || 'Material',
          hasMap: !!m.map,
          mapW: m.map?.source?.data?.width || m.map?.image?.width || 0,
          mapH: m.map?.source?.data?.height || m.map?.image?.height || 0,
          users: 0,
        };
        matList.set(key, me);
      }
      me.users++;
      for (const k of ['map', 'normalMap', 'roughnessMap', 'emissiveMap', 'alphaMap']) addTex(m[k], me.type);
      if (m.uniforms)
        for (const k of Object.keys(m.uniforms)) {
          const v = m.uniforms[k]?.value;
          if (v && v.isTexture) addTex(v, 'ShaderMaterial');
        }
    }
  });
  if (refs.wallMesh) {
    const g = refs.wallMesh.geometry;
    wallMesh = {
      groups: g.groups?.length || 0,
      groupList: (g.groups || []).map((x) => ({ start: x.start, count: x.count, mi: x.materialIndex })),
      materials: Array.isArray(refs.wallMesh.material) ? refs.wallMesh.material.length : 1,
      drawRange: { start: g.drawRange.start, count: g.drawRange.count },
      verts: g.attributes.position?.count || 0,
      castShadow: !!refs.wallMesh.castShadow,
    };
  }
  // 纹理预算估算 (RGBA8 + mips 4/3), 按唯一 source 去重
  const uniq = new Map();
  for (const t of texList.values()) {
    if (!t.sourceUuid) continue;
    const base = t.w * t.h * 4;
    const bytes = Math.round(base * (t.mips ? 4 / 3 : 1));
    const prev = uniq.get(t.sourceUuid);
    if (!prev || bytes > prev.bytes)
      uniq.set(t.sourceUuid, { w: t.w, h: t.h, mips: t.mips, minFilter: t.minFilter, aniso: t.aniso, bytes });
  }
  const gpuTex = [...uniq.values()];
  const texBytes = gpuTex.reduce((s, t) => s + t.bytes, 0);
  // GL 实查: 对 256x384 的牌面纹理读取真实的 TEXTURE_MAX_ANISOTROPY_EXT / MIN_FILTER
  const glFace = [];
  try {
    const props = renderer.properties;
    const seen = new Set();
    for (const t of texList.values()) {
      if (t.w !== 256 || t.h !== 384 || seen.has(t.sourceUuid)) continue;
      seen.add(t.sourceUuid);
      // 找到对应 THREE.Texture 对象
      let threeTex = null;
      scene.traverse((o) => {
        if (threeTex || !o.isMesh) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        for (const m of mats) {
          if (m?.map?.source?.uuid === t.sourceUuid) {
            threeTex = m.map;
            return;
          }
        }
      });
      if (!threeTex) continue;
      const glTex = props.get(threeTex)?.__webglTexture;
      if (!glTex) {
        glFace.push({ w: t.w, h: t.h, bound: false });
        continue;
      }
      gl.bindTexture(gl.TEXTURE_2D, glTex);
      glFace.push({
        w: t.w,
        h: t.h,
        mapAniso: threeTex.anisotropy,
        glMaxAniso: extAniso ? gl.getTexParameter(gl.TEXTURE_2D, extAniso.TEXTURE_MAX_ANISOTROPY_EXT) : null,
        glMinFilter: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER),
        glMagFilter: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER),
        glWrapS: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S),
        glWrapT: gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T),
      });
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
  } catch (e) {
    glFace.push({ error: String((e && e.message) || e) });
  }
  // GL 分配记录聚合
  const agg = new Map();
  for (const a of window.__glAllocs || []) {
    const k = `${a.fn}|${a.target ?? ''}|${a.w}x${a.h}|lv${a.level ?? ''}|s${a.samples ?? ''}`;
    agg.set(k, (agg.get(k) || 0) + 1);
  }
  const glAllocs = [...agg.entries()].map(([k, n]) => ({ key: k, count: n })).sort((a, b) => b.count - a.count);
  return {
    tag: '',
    viewport: {
      inner: [innerWidth, innerHeight],
      dpr: devicePixelRatio,
      canvas: [renderer.domElement.width, renderer.domElement.height],
      rendererPixelRatio: renderer.getPixelRatio(),
    },
    pipeline: typeof window.__pipelineInfo === 'function' ? window.__pipelineInfo() : null,
    game: window.__gameState
      ? { phase: window.__gameState.phase || null, seat: window.__gameState.mySeat ?? null }
      : null,
    gl: glinfo,
    render: {
      main,
      withShadow,
      shadowDelta: { calls: withShadow.calls - main.calls, tris: withShadow.triangles - main.triangles },
    },
    memory: { ...info.memory, programs, materialInstances: matList.size },
    counts: {
      meshes,
      visibleMeshes: visMeshes,
      totalTris: Math.round(totalTris),
      lights: lights.length,
      groupsTotal,
      tileMeshes6,
      bigGroups,
    },
    wallMesh,
    lights,
    textures: {
      gpuUniqueSources: gpuTex.length,
      estMiB_RGBA8_withMips: +(texBytes / 1048576).toFixed(2),
      faceTextures: gpuTex.filter((t) => t.w === 256 && t.h === 384),
      noMip: gpuTex.filter((t) => !t.mips && t.w >= 1024),
      glFaceCheck: glFace,
    },
    glAllocs,
  };
};

let stats = null;
try {
  stats = await page.evaluate(collect);
  stats.tag = TAG;
} catch (e) {
  logs.push({ kind: 'probe', text: 'collect failed: ' + e.message });
}
if (SHOT || FULLPAGE) {
  try {
    const dataUrl = await page.evaluate(() => {
      const r = window.__sceneRefs;
      r.renderer.render(r.scene, r.camera);
      return r.renderer.domElement.toDataURL('image/png');
    });
    fs.writeFileSync(path.join(OUT, `${TAG}-canvas.png`), Buffer.from(dataUrl.split(',')[1], 'base64'));
  } catch (e) {
    logs.push({ kind: 'probe', text: 'canvas shot failed: ' + e.message });
  }
  if (FULLPAGE) {
    try {
      await page.screenshot({ path: path.join(OUT, `${TAG}-page.png`) });
    } catch (e) {
      logs.push({ kind: 'probe', text: 'page shot failed: ' + e.message });
    }
  }
}
fs.writeFileSync(path.join(OUT, `${TAG}.json`), JSON.stringify({ stats, logs }, null, 2));
await browser.close();
server.close();
if (stats) {
  console.log(
    `[metrics] ${TAG} canvas=${stats.viewport.canvas.join('x')} main=${stats.render.main.calls}/${stats.render.main.triangles} withShadow=${stats.render.withShadow.calls} delta=${stats.render.shadowDelta.calls} groups=${stats.counts.groupsTotal} wallGroups=${stats.wallMesh?.groups ?? 'n/a'} programs=${stats.memory.programs} texMiB=${stats.textures.estMiB_RGBA8_withMips} pipeline=${JSON.stringify(stats.pipeline)}`
  );
} else {
  console.error('[metrics] collect failed; see', OUT);
  process.exitCode = 1;
}
if (logs.some((l) => l.kind === 'pageerror')) {
  console.error('[metrics] pageerrors:', logs.filter((l) => l.kind === 'pageerror').length);
}
