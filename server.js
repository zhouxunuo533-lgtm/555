'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const gameLogic = require('./game');

const PORT = Number(process.env.PORT) || 3000;
const EMPTY_ROOM_TTL_MS = 10 * 60 * 1000; // 双方都掉线后保留 10 分钟供重连
const HEARTBEAT_MS = 20 * 1000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
const PUBLIC_DIR = path.join(__dirname, 'public');

const STATIC_FILES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/style.css': 'style.css',
  '/main.js': 'main.js',
};

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
};

function normalizeCode(value) {
  if (typeof value !== 'string') return '';
  return value.trim().toUpperCase();
}

function generateRoomCode(rooms) {
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < CODE_LENGTH; i++) {
      code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    }
    if (!rooms.has(code)) return code;
  }
  throw new Error('无法生成房间号');
}

function parseSize(value) {
  const n = typeof value === 'number' ? value : parseInt(value, 10);
  if (!Number.isInteger(n) || n < gameLogic.MIN_SIZE || n > gameLogic.MAX_SIZE) return null;
  return n;
}

function publicState(room) {
  const g = room.game;
  const lastMove = g.history.length > 0 ? g.history[g.history.length - 1] : null;

  // 悔棋只在刚落子、棋子处于蓝色待确认状态（awaitingReveal）时开放
  const canUndoNow = g.awaitingReveal && !g.gameOver && !!lastMove;
  return {
    code: room.code,
    size: room.size,
    players: {
      black: {
        joined: !!room.players.black,
        connected: !!(room.players.black && room.players.black.connected),
      },
      white: {
        joined: !!room.players.white,
        connected: !!(room.players.white && room.players.white.connected),
      },
    },
    board: g.board,
    currentPlayer: g.currentPlayer,
    lastType: g.lastType,
    gameOver: g.gameOver,
    winner: g.winner,
    winningLine: g.winningLine,
    revealed: g.revealed,
    actualBoard: g.actualBoard,
    undoLocked: g.undoLocked,
    awaitingReveal: g.awaitingReveal,
    lastMove: lastMove ? { r: lastMove.r, c: lastMove.c, owner: lastMove.owner, type: lastMove.type } : null,
    moveCount: g.history.length,
    canUndo: {
      black: !!(canUndoNow && lastMove.owner === 'black' && !g.undoLocked.black),
      white: !!(canUndoNow && lastMove.owner === 'white' && !g.undoLocked.white),
    },
    notice: room.notice,
  };
}

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > 64 * 1024) {
        tooLarge = true;
        reject(Object.assign(new Error('请求内容过大'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch (_) {
        reject(Object.assign(new Error('请求格式错误'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function writeSse(res, event, data) {
  if (res.writableEnded) return;
  try {
    res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  } catch (_) {
    // 连接已断开时忽略
  }
}

function createApp() {
  const rooms = new Map();
  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const color of ['black', 'white']) {
        const res = room.connections[color];
        if (res && !res.writableEnded) {
          try {
            res.write(': ping\n\n');
          } catch (_) {
            // ignore
          }
        }
      }
    }
  }, HEARTBEAT_MS);
  if (typeof heartbeat.unref === 'function') heartbeat.unref();

  function clearCleanup(room) {
    if (room.cleanupTimer) {
      clearTimeout(room.cleanupTimer);
      room.cleanupTimer = null;
    }
  }

  function scheduleCleanup(room) {
    clearCleanup(room);
    room.cleanupTimer = setTimeout(() => {
      const current = rooms.get(room.code);
      if (!current) return;
      const anyConnected = Object.values(current.players).some((p) => p && p.connected);
      if (!anyConnected) {
        for (const color of ['black', 'white']) {
          const res = current.connections[color];
          if (res && !res.writableEnded) {
            try {
              res.end();
            } catch (_) {
              // ignore
            }
          }
        }
        rooms.delete(room.code);
      }
    }, EMPTY_ROOM_TTL_MS);
    if (typeof room.cleanupTimer.unref === 'function') room.cleanupTimer.unref();
  }

  function broadcastState(room) {
    const state = publicState(room);
    for (const color of ['black', 'white']) {
      const res = room.connections[color];
      if (res && !res.writableEnded) writeSse(res, 'state', state);
    }
  }

  function dissolveRoom(room, leaverColor) {
    clearCleanup(room);
    rooms.delete(room.code);
    for (const color of ['black', 'white']) {
      const res = room.connections[color];
      room.connections[color] = null;
      if (room.players[color]) room.players[color].connected = false;
      if (res && !res.writableEnded) {
        writeSse(res, 'left', { reason: color === leaverColor ? 'self' : 'partner-left' });
        try {
          res.end();
        } catch (_) {
          // ignore
        }
      }
    }
  }

  function findSeat(code, token) {
    if (!code || !token) return null;
    const room = rooms.get(code);
    if (!room) return null;
    let color = null;
    if (room.players.black && room.players.black.token === token) color = 'black';
    else if (room.players.white && room.players.white.token === token) color = 'white';
    if (!color) return null;
    return { room, color, player: room.players[color] };
  }

  function authenticate(body) {
    const code = normalizeCode(body && body.code);
    const token = body && typeof body.token === 'string' ? body.token : '';
    const seat = findSeat(code, token);
    if (!seat) return { error: '房间不存在或身份凭证已失效。', status: 404 };
    return seat;
  }

  function requirePlayingSeat(body) {
    const seat = authenticate(body);
    if (seat.error) return seat;
    const { room } = seat;
    if (!room.players.black || !room.players.white) {
      return { error: '等待对方加入房间。', status: 409 };
    }
    if (!room.players.black.connected || !room.players.white.connected) {
      return { error: '对方已掉线，等待重新连接。', status: 409 };
    }
    return seat;
  }

  function newRoom(size) {
    return {
      code: generateRoomCode(rooms),
      size,
      game: gameLogic.createGame(size),
      players: { black: null, white: null },
      connections: { black: null, white: null },
      notice: { text: '等待对方加入房间…', kind: '' },
      cleanupTimer: null,
    };
  }

  // ---------- SSE ----------
  function handleEvents(req, res, url) {
    const code = normalizeCode(url.searchParams.get('code'));
    const token = url.searchParams.get('token') || '';
    const seat = findSeat(code, token);
    if (!seat) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('房间不存在或凭证已失效');
      return;
    }

    const { room, color, player } = seat;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    if (req.socket) {
      req.socket.setTimeout(0);
      req.socket.setNoDelay(true);
      req.socket.setKeepAlive(true);
    }

    const oldRes = room.connections[color];
    room.connections[color] = res;
    player.connected = true;
    clearCleanup(room);

    if (oldRes && oldRes !== res) {
      try {
        oldRes.end();
      } catch (_) {
        // ignore
      }
    }

    req.on('close', () => {
      if (room.connections[color] !== res) return;
      room.connections[color] = null;
      player.connected = false;
      if (rooms.get(room.code) !== room) return;
      broadcastState(room);
      const anyConnected = Object.values(room.players).some((p) => p && p.connected);
      if (!anyConnected) scheduleCleanup(room);
    });

    broadcastState(room);
  }

  // ---------- POST API ----------
  async function handlePost(req, res, pathname) {
    const body = await readJson(req);

    switch (pathname) {
      case '/api/room/create': {
        const size = parseSize(body.size);
        if (!size) {
          return sendJson(res, 200, { ok: false, error: '棋盘大小需为 9 到 25 的整数。' });
        }
        const room = newRoom(size);
        const token = crypto.randomBytes(16).toString('hex');
        room.players.black = { token, connected: false };
        rooms.set(room.code, room);
        return sendJson(res, 200, {
          ok: true,
          code: room.code,
          color: 'black',
          token,
          state: publicState(room),
        });
      }

      case '/api/room/join': {
        const code = normalizeCode(body.code);
        if (!code) return sendJson(res, 200, { ok: false, error: '请输入房间号。' });
        const room = rooms.get(code);
        if (!room) return sendJson(res, 200, { ok: false, error: '房间不存在或已过期。' });
        if (room.players.white) return sendJson(res, 200, { ok: false, error: '房间已满（最多 2 人）。' });

        const token = crypto.randomBytes(16).toString('hex');
        room.players.white = { token, connected: false };
        room.notice = { text: '对局开始，黑方先手。', kind: '' };
        const state = publicState(room);
        broadcastState(room);
        return sendJson(res, 200, { ok: true, code, color: 'white', token, state });
      }

      case '/api/room/reconnect': {
        const seat = authenticate(body);
        if (seat.error) return sendJson(res, 200, { ok: false, error: seat.error });
        return sendJson(res, 200, {
          ok: true,
          code: seat.room.code,
          color: seat.color,
          state: publicState(seat.room),
        });
      }

      case '/api/room/leave': {
        const seat = authenticate(body);
        if (seat.error) return sendJson(res, 200, { ok: false, error: seat.error });
        dissolveRoom(seat.room, seat.color);
        return sendJson(res, 200, { ok: true });
      }

      case '/api/game/place': {
        const seat = requirePlayingSeat(body);
        if (seat.error) return sendJson(res, 200, { ok: false, error: seat.error });
        const result = gameLogic.place(seat.room.game, seat.color, body.r, body.c, body.type);
        if (!result.ok) return sendJson(res, 200, { ok: false, error: result.error });
        seat.room.notice = result.notice;
        broadcastState(seat.room);
        return sendJson(res, 200, { ok: true, state: publicState(seat.room) });
      }

      case '/api/game/end-turn': {
        const seat = requirePlayingSeat(body);
        if (seat.error) return sendJson(res, 200, { ok: false, error: seat.error });
        const result = gameLogic.endTurn(seat.room.game, seat.color, body.r, body.c);
        if (!result.ok) return sendJson(res, 200, { ok: false, error: result.error });
        seat.room.notice = result.notice;
        broadcastState(seat.room);
        return sendJson(res, 200, { ok: true, state: publicState(seat.room) });
      }

      case '/api/game/reveal': {
        const seat = requirePlayingSeat(body);
        if (seat.error) return sendJson(res, 200, { ok: false, error: seat.error });
        const result = gameLogic.reveal(seat.room.game, seat.color, crypto.randomInt);
        if (!result.ok) return sendJson(res, 200, { ok: false, error: result.error });
        seat.room.notice = result.notice;
        broadcastState(seat.room);
        return sendJson(res, 200, { ok: true, state: publicState(seat.room) });
      }

      case '/api/game/undo': {
        const seat = requirePlayingSeat(body);
        if (seat.error) return sendJson(res, 200, { ok: false, error: seat.error });
        const result = gameLogic.undo(seat.room.game, seat.color);
        if (!result.ok) return sendJson(res, 200, { ok: false, error: result.error });
        seat.room.notice = result.notice;
        broadcastState(seat.room);
        return sendJson(res, 200, { ok: true, state: publicState(seat.room) });
      }

      case '/api/game/restart': {
        const seat = requirePlayingSeat(body);
        if (seat.error) return sendJson(res, 200, { ok: false, error: seat.error });
        seat.room.game = gameLogic.createGame(seat.room.size);
        seat.room.notice = { text: '对局重新开始，黑方先手。', kind: '' };
        broadcastState(seat.room);
        return sendJson(res, 200, { ok: true, state: publicState(seat.room) });
      }

      default:
        return sendJson(res, 404, { ok: false, error: '接口不存在。' });
    }
  }

  // ---------- Static ----------
  function serveStatic(req, res, pathname) {
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    const fileName = STATIC_FILES[pathname];
    if (!fileName) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const filePath = path.join(PUBLIC_DIR, fileName);
    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const type = MIME_TYPES[path.extname(fileName)] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': type,
        'Cache-Control': 'no-cache',
        'Content-Length': data.length,
      });
      if (req.method === 'HEAD') res.end();
      else res.end(data);
    });
  }

  async function handleRequest(req, res) {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Bad request');
      return;
    }
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/api/events') {
      handleEvents(req, res, url);
      return;
    }
    if (req.method === 'POST' && pathname.startsWith('/api/')) {
      await handlePost(req, res, pathname);
      return;
    }
    if (req.method === 'GET' && pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('ok');
      return;
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      serveStatic(req, res, pathname);
      return;
    }
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method not allowed');
  }

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      console.error('[server]', err);
      if (!res.headersSent) sendJson(res, err.status || 500, { ok: false, error: err.status ? err.message : '服务器内部错误。' });
      else if (!res.writableEnded) res.end();
    });
  });

  async function close() {
    clearInterval(heartbeat);
    for (const room of rooms.values()) {
      clearCleanup(room);
      for (const color of ['black', 'white']) {
        const res = room.connections[color];
        if (res && !res.writableEnded) {
          try {
            res.end();
          } catch (_) {
            // ignore
          }
        }
      }
    }
    rooms.clear();
    await new Promise((resolve) => {
      server.close(() => resolve());
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    });
  }

  return { server, rooms, close };
}

if (require.main === module) {
  const { server } = createApp();
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`概率五子棋服务已启动：http://localhost:${PORT}`);
  });
}

module.exports = { createApp };
