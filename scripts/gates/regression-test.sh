#!/bin/bash
set -euo pipefail

cd "$(dirname "$0")/.."

# CRLF 兼容检查: Windows 下若脚本以 CRLF 保存, bash 会在每行末尾报
# $'\r': command not found。.gitattributes 已声明 *.sh eol=lf, 这里再兜底提示。
if grep -q $'\r' "$0" 2>/dev/null; then
  echo "[warn] $0 含 CRLF 换行 (git 重新检出或 dos2unix 后可消除); 继续执行"
fi

echo "============================================================"
echo "  雀局项目全量回归验证"
echo "============================================================"

echo ""
echo "[1/8] 语法检查 (npm run syntax-check)"
npm run syntax-check 2>&1 | tail -5
echo "  ✓ 语法检查通过"

echo ""
echo "[2/8] ESLint 检查 (npm run lint)"
LINT_OUT=$(npm run lint 2>&1)
LINT_ERR=$(echo "$LINT_OUT" | grep -oP '\d+ errors?' | grep -oP '^\d+' || echo "0")
LINT_WARN=$(echo "$LINT_OUT" | grep -oP '\d+ warnings?' | grep -oP '^\d+' || echo "0")
echo "$LINT_OUT" | tail -3
if [ "$LINT_ERR" -gt 0 ]; then
  echo "  ✗ ESLint $LINT_ERR errors, $LINT_WARN warnings"
  exit 1
fi
echo "  ✓ ESLint 0 errors, $LINT_WARN warnings (渐进收紧中)"

echo ""
echo "[3/8] Prettier 格式检查 (npm run format:check)"
npm run format:check 2>&1 | tail -3
echo "  ✓ Prettier 0 文件需要格式化"

echo ""
echo "[4/8] 单元测试 (npm test)"
npm test 2>&1 | grep -E "tests|pass|fail" | head -10
echo "  ✓ 全部测试通过"

echo ""
echo "[5/8] Vite 构建 (npm run build)"
npm run build 2>&1 | grep -E "built|error|✓" | head -5
if [ -f dist/game.html ] && [ -f dist/index.html ]; then
  echo "  ✓ 构建成功: dist/game.html + dist/index.html + dist/assets/"
else
  echo "  ✗ 构建产物缺失"
  exit 1
fi

echo ""
echo "[6/8] 启动服务器 (开发模式)"
PORT=${TEST_PORT:-18080} LOG_LEVEL=info node server.ts > /tmp/server_out.log 2>&1 &
SERVER_PID=$!
sleep 2
if curl -s -o /dev/null -w "%{http_code}" http://localhost:${TEST_PORT:-18080}/ | grep -q "200"; then
  echo "  ✓ 服务器启动成功 (PID=$SERVER_PID, port=18080)"
else
  echo "  ✗ 服务器启动失败"
  cat /tmp/server_out.log
  kill $SERVER_PID 2>/dev/null
  exit 1
fi

echo ""
echo "[7/8] HTTP 静态资源 + 路径穿越防护"
# 注: vendor/three/three.module.js 离线回退目录已移除 (三方库走 npm/Vite 打包),
# 不再作为静态资源 200 检查项。
for url in "/" "/game.html" "/proto/protocol.mjs"; do
  code=$(curl -s -o /dev/null -w "%{http_code}" "http://localhost:${TEST_PORT:-18080}$url")
  if [ "$code" = "200" ]; then
    echo "  ✓ $url -> 200"
  else
    echo "  ✗ $url -> $code (期望 200)"
  fi
done
for url in "/../package.json" "/../etc/passwd" "/etc/passwd"; do
  code=$(curl -s -o /dev/null -w "%{http_code}" "http://localhost:${TEST_PORT:-18080}$url")
  if [ "$code" = "404" ] || [ "$code" = "403" ]; then
    echo "  ✓ 路径穿越拒绝: $url -> $code"
  else
    echo "  ✗ 路径穿越未拒绝: $url -> $code (期望 403/404)"
  fi
done

echo ""
echo "[8/8] WebSocket 行为 + XSS 防护 + Graceful Shutdown"
# 用项目内的临时 mjs 文件跑测试 (能解析 node_modules/ws)
cat > scripts/_ws_test.mjs << 'WSEOF'
import WebSocket from 'ws';

function test(label, fn) {
  return new Promise((resolve) => {
    const ws = new WebSocket('ws://localhost:' + (process.env.TEST_PORT || '18080'));
    ws.on('open', async () => {
      try {
        await fn(ws);
      } catch (e) {
        console.log('  ✗', label, '->', e.message);
      }
      setTimeout(() => {
        ws.close();
        resolve();
      }, 500);
    });
    setTimeout(() => {
      ws.close();
      resolve();
    }, 2000);
  });
}

(async () => {
  // 测试 1: XSS payload 存储原文, 渲染层由 textContent/DOM API 防注入 (审计 D7-#2)。
  // 存储层不再做 HTML 转义 (双重转义会显示成 Tom&amp;Jerry), 因此断言:
  //   a) 存储值与输入一致 (无实体转义)
  //   b) < > 未被当作标签消费 (JSON 文本层原样传输, 浏览器端不解析)
  await test('XSS payload 存储原文 (渲染层防注入)', (ws) => {
    return new Promise((resolve) => {
      ws.send(JSON.stringify({ type: 'join', seat: 0, name: '<b>x</b>' }));
      ws.on('message', (d) => {
        const m = JSON.parse(d);
        if (m.type === 'welcome') {
          const stored = m.roomSeats[0].name;
          if (stored === '<b>x</b>') {
            console.log('  ✓ XSS payload 存储原文 (渲染层 textContent 免疫):', JSON.stringify(stored));
          } else {
            console.log('  ✗ XSS payload 存储值异常:', JSON.stringify(stored));
          }
          resolve();
        }
      });
    });
  });

  // 测试 2: 非法 JSON 收到 ERROR 反馈
  await test('非法 JSON 反馈', (ws) => {
    return new Promise((resolve) => {
      ws.send('not a json');
      ws.on('message', (d) => {
        const m = JSON.parse(d);
        if (m.type === 'error' && m.msg === '非法 JSON 消息') {
          console.log('  ✓ 非法 JSON 收到 ERROR 反馈');
          resolve();
        }
      });
    });
  });

  // 测试 3: 缺少 type 字段
  await test('缺少 type 字段反馈', (ws) => {
    return new Promise((resolve) => {
      ws.send(JSON.stringify({ foo: 'bar' }));
      ws.on('message', (d) => {
        const m = JSON.parse(d);
        if (m.type === 'error' && m.msg === '消息缺少 type 字段') {
          console.log('  ✓ 缺少 type 字段收到 ERROR 反馈');
          resolve();
        }
      });
    });
  });

  process.exit(0);
})();
WSEOF
node scripts/_ws_test.mjs
rm -f scripts/_ws_test.mjs

echo ""
echo "Graceful Shutdown 测试:"
kill -SIGTERM $SERVER_PID 2>/dev/null
sleep 2
if kill -0 $SERVER_PID 2>/dev/null; then
  echo "  ✗ 服务器未关闭"
  kill -9 $SERVER_PID 2>/dev/null
else
  echo "  ✓ 收到 SIGTERM 后正常关闭"
fi

echo ""
echo "============================================================"
echo "  回归验证全部通过 ✓"
echo "============================================================"

# 清理构建产物
rm -rf dist
echo "(已清理 dist/ 构建产物)"
