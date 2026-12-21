'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createApp } = require('../server');

async function startServer() {
  const instance = createApp();
  instance.server.listen(0, '127.0.0.1');
  await once(instance.server, 'listening');
  const port = instance.server.address().port;
  return { ...instance, base: `http://127.0.0.1:${port}` };
}

async function post(base, pathname, body) {
  const res = await fetch(base + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (_) {
    throw new Error(`响应不是 JSON (${res.status}): ${text.slice(0, 200)}`);
  }
  return { status: res.status, data };
}

function openSse(url) {
  const controller = new AbortController();
  const states = [];
  const waiters = new Set();
  let closed = false;

  const done = fetch(url, { signal: controller.signal })
    .then(async (res) => {
      if (!res.ok) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done: streamDone, value } = await reader.read();
        if (streamDone) break;
        buffer += decoder.decode(value, { stream: true });
        let sep;
        while ((sep = buffer.indexOf('\n\n')) >= 0) {
          const chunk = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          let event = 'message';
          let data = '';
          for (const line of chunk.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data += line.slice(5).trim();
          }
          if (event === 'state' && data) {
            try {
              const state = JSON.parse(data);
              states.push(state);
              for (const waiter of Array.from(waiters)) {
                const result = waiter.check(state);
                if (result) {
                  waiters.delete(waiter);
                  clearTimeout(waiter.timer);
                  waiter.resolve(state);
                }
              }
            } catch (_) {
              // ignore
            }
          }
        }
      }
    })
    .catch(() => {})
    .finally(() => {
      closed = true;
    });

  return {
    states,
    waitFor(predicate, timeout = 3000) {
      for (let i = states.length - 1; i >= 0; i--) {
        if (predicate(states[i])) return Promise.resolve(states[i]);
      }
      return new Promise((resolve, reject) => {
        const waiter = {
          check(state) {
            return predicate(state) ? true : null;
          },
          resolve,
          timer: setTimeout(() => {
            waiters.delete(waiter);
            reject(new Error('等待 SSE 状态超时'));
          }, timeout),
        };
        waiters.add(waiter);
      });
    },
    async close() {
      controller.abort();
      await done;
      for (const waiter of Array.from(waiters)) {
        clearTimeout(waiter.timer);
        waiters.delete(waiter);
      }
    },
  };
}

test('公网联机服务：创建/加入、落子同步、悔棋、揭晓后锁定悔棋、重连', async (t) => {
  const app = await startServer();
  const sse = [];
  t.after(async () => {
    for (const s of sse) await s.close();
    await app.close();
  });
  const { base } = app;

  // 静态页面与健康检查
  const home = await fetch(base + '/');
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /概率五子棋/);
  assert.equal((await fetch(base + '/healthz')).status, 200);

  // 创建房间
  const created = await post(base, '/api/room/create', { size: 9 });
  assert.equal(created.data.ok, true);
  assert.equal(created.data.color, 'black');
  assert.equal(created.data.state.size, 9);
  const code = created.data.code;
  const blackToken = created.data.token;
  assert.match(code, /^[A-Z0-9]{6}$/);
  assert.ok(blackToken.length >= 32);

  const blackSse = openSse(`${base}/api/events?code=${code}&token=${blackToken}`);
  sse.push(blackSse);
  let state = await blackSse.waitFor((s) => s.players.black.connected && !s.players.white.joined);
  assert.equal(state.moveCount, 0);

  // 加入房间（第三个会被拒绝）
  const joined = await post(base, '/api/room/join', { code });
  assert.equal(joined.data.ok, true);
  assert.equal(joined.data.color, 'white');
  const whiteToken = joined.data.token;
  const full = await post(base, '/api/room/join', { code });
  assert.equal(full.data.ok, false);
  assert.match(full.data.error, /已满/);

  const whiteSse = openSse(`${base}/api/events?code=${code}&token=${whiteToken}`);
  sse.push(whiteSse);
  await blackSse.waitFor((s) => s.players.white.joined && s.players.white.connected);
  await whiteSse.waitFor((s) => s.players.black.connected && s.players.white.connected);

  // 白方不能先落子
  let r = await post(base, '/api/game/place', { code, token: whiteToken, r: 0, c: 0, type: 'W90' });
  assert.equal(r.data.ok, false);
  // 黑方落子，双方都收到
  r = await post(base, '/api/game/place', { code, token: blackToken, r: 0, c: 0, type: 'B90' });
  assert.equal(r.data.ok, true);
  await blackSse.waitFor((s) => s.moveCount === 1 && s.board[0][0] && s.board[0][0].type === 'B90');
  state = await whiteSse.waitFor((s) => s.moveCount === 1 && s.currentPlayer === 'white');
  assert.equal(state.board[0][0].owner, 'black');

  // 白方上手 W90 后强制 W70；黑方不能连下 90
  r = await post(base, '/api/game/place', { code, token: whiteToken, r: 5, c: 0, type: 'W90' });
  assert.equal(r.data.ok, true);
  r = await post(base, '/api/game/place', { code, token: blackToken, r: 0, c: 1, type: 'B90' });
  assert.equal(r.data.ok, false);
  assert.match(r.data.error, /必须下 70%/);
  r = await post(base, '/api/game/place', { code, token: blackToken, r: 0, c: 1, type: 'B70' });
  assert.equal(r.data.ok, true);
  await whiteSse.waitFor((s) => s.moveCount === 3 && s.board[0][1] && s.board[0][1].type === 'B70');

  // 悔棋：只有最后落子者可以；黑方悔棋后轮到黑方
  r = await post(base, '/api/game/undo', { code, token: whiteToken });
  assert.equal(r.data.ok, false);
  r = await post(base, '/api/game/undo', { code, token: blackToken });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.state.moveCount, 2);
  assert.equal(r.data.state.currentPlayer, 'black');
  assert.equal(r.data.state.board[0][1], null);
  await blackSse.waitFor((s) => s.moveCount === 2 && s.currentPlayer === 'black');

  // 黑方揭晓（失败），显示实际颜色、换白方，且黑方本局不能再悔棋
  r = await post(base, '/api/game/reveal', { code, token: blackToken });
  assert.equal(r.data.ok, true);
  state = r.data.state;
  assert.equal(state.revealed, true);
  assert.ok(state.actualBoard[0][0] === 'black' || state.actualBoard[0][0] === 'white');
  assert.equal(state.undoLocked.black, true);
  assert.equal(state.currentPlayer, 'white');
  assert.equal(state.gameOver, false);

  // 白方揭晓（失败），白方也被锁定
  r = await post(base, '/api/game/reveal', { code, token: whiteToken });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.state.undoLocked.white, true);
  assert.equal(r.data.state.currentPlayer, 'black');

  // 黑方落子、白方落子、黑方再落子：让黑方成为最后落子者；黑方已揭晓过，不能悔棋
  r = await post(base, '/api/game/place', { code, token: blackToken, r: 0, c: 1, type: 'B70' });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.state.revealed, false, '落子后恢复概率显示');
  r = await post(base, '/api/game/place', { code, token: whiteToken, r: 4, c: 4, type: 'W70' });
  assert.equal(r.data.ok, true);
  r = await post(base, '/api/game/place', { code, token: blackToken, r: 0, c: 2, type: 'B90' });
  assert.equal(r.data.ok, true);
  const beforeUndo = r.data.state;
  assert.equal(beforeUndo.moveCount, 5);
  assert.equal(beforeUndo.currentPlayer, 'white');
  assert.equal(beforeUndo.canUndo.black, false);
  r = await post(base, '/api/game/undo', { code, token: blackToken });
  assert.equal(r.data.ok, false);
  assert.match(r.data.error, /揭晓过/);
  assert.equal(r.data.state, undefined);
  await whiteSse.waitFor((s) => s.moveCount === 5 && s.board[0][2] && s.board[0][2].type === 'B90');

  // 重新开始重置棋盘和悔棋锁定（任意一方可点）
  r = await post(base, '/api/game/restart', { code, token: whiteToken });
  assert.equal(r.data.ok, true);
  assert.equal(r.data.state.moveCount, 0);
  assert.equal(r.data.state.currentPlayer, 'black');
  assert.equal(r.data.state.undoLocked.black, false);
  assert.equal(r.data.state.undoLocked.white, false);
  await blackSse.waitFor((s) => s.moveCount === 0 && s.undoLocked.black === false);

  // 黑方断线 -> 白方看到掉线；重连 -> 恢复在线并可继续
  await blackSse.close();
  await whiteSse.waitFor((s) => s.players.black.connected === false);
  const reconnected = await post(base, '/api/room/reconnect', { code, token: blackToken });
  assert.equal(reconnected.data.ok, true);
  assert.equal(reconnected.data.color, 'black');
  const blackAgain = openSse(`${base}/api/events?code=${code}&token=${blackToken}`);
  sse.push(blackAgain);
  await whiteSse.waitFor((s) => s.players.black.connected === true);
  await blackAgain.waitFor((s) => s.players.white.connected === true);

  // 非法凭证不能重连/操作
  const badAuth = await post(base, '/api/room/reconnect', { code, token: 'not-a-token' });
  assert.equal(badAuth.data.ok, false);
  const badAction = await post(base, '/api/game/place', {
    code,
    token: 'not-a-token',
    r: 0,
    c: 0,
    type: 'B90',
  });
  assert.equal(badAction.data.ok, false);
});
