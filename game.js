'use strict';

const crypto = require('crypto');

const MIN_SIZE = 9;
const MAX_SIZE = 25;

const TYPE_OWNER = {
  B90: 'black',
  B70: 'black',
  W90: 'white',
  W70: 'white',
};

// 实际为“黑色”的概率
const PROB_BLACK = {
  B90: 0.9,
  B70: 0.7,
  W90: 0.1,
  W70: 0.3,
};

function otherPlayer(p) {
  return p === 'black' ? 'white' : 'black';
}

function playerName(p) {
  return p === 'black' ? '黑方' : '白方';
}

function makeEmptyBoard(size) {
  return Array.from({ length: size }, () => Array(size).fill(null));
}

function createGame(size) {
  return {
    size,
    board: makeEmptyBoard(size),
    currentPlayer: 'black',
    lastType: { black: null, white: null },
    history: [],
    gameOver: false,
    winner: null,
    winningLine: [],
    revealed: false,
    actualBoard: null,
    undoLocked: { black: false, white: false },
    // 当前玩家已落子、正在选择“揭晓”或“再点同一位置结束回合”时为 true；阻止同回合连续落子
    awaitingReveal: false,
  };
}

function inBounds(game, r, c) {
  return r >= 0 && r < game.size && c >= 0 && c < game.size;
}

function getAllowedTypes(game, owner) {
  const t90 = owner === 'black' ? 'B90' : 'W90';
  const t70 = owner === 'black' ? 'B70' : 'W70';
  const last = game.lastType[owner];
  if (!last) return [t90, t70]; // 首手可任选
  // 同一方的两种棋子必须严格轮流：90% 后只能 70%，70% 后只能 90%
  return last.endsWith('90') ? [t70] : [t90];
}

function place(game, owner, r, c, type) {
  if (!game || game.gameOver) {
    return { ok: false, error: '对局已结束。' };
  }
  if (owner !== game.currentPlayer) {
    return { ok: false, error: '还没轮到你落子。' };
  }
  if (game.awaitingReveal) {
    return { ok: false, error: '本回合你已落子，请点击“揭晓”，或再点一次刚才的位置结束回合。' };
  }
  if (!Number.isInteger(r) || !Number.isInteger(c) || !inBounds(game, r, c)) {
    return { ok: false, error: '落子位置无效。' };
  }
  if (game.board[r][c]) {
    return { ok: false, error: '该位置已有棋子。' };
  }
  if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(TYPE_OWNER, type) || TYPE_OWNER[type] !== owner) {
    return { ok: false, error: '棋子类型无效。' };
  }
  const allowed = getAllowedTypes(game, owner);
  if (!allowed.includes(type)) {
    const last = game.lastType[owner];
    const lastText = last && last.endsWith('90') ? '90%' : '70%';
    const needText = last && last.endsWith('90') ? '70%' : '90%';
    return { ok: false, error: '两种棋子必须轮流下：你上手为 ' + lastText + '，本手必须下 ' + needText + '。' };
  }

  // 落子后清除上一次揭晓显示（失败揭晓留下的实际颜色仅用于展示）
  game.revealed = false;
  game.actualBoard = null;
  game.winningLine = [];

  const prevLastType = game.lastType[owner];
  game.board[r][c] = { owner, type };
  game.history.push({ r, c, owner, type, prevLastType });
  game.lastType[owner] = type;
  // 落子后不立刻换人：由落子者选择“揭晓”或再点同一位置结束回合
  game.awaitingReveal = true;
  game.winner = null;

  return {
    ok: true,
    notice: {
      text: playerName(owner) + '已落子，再点一次同一位置可结束回合，或点击“揭晓”。',
      kind: '',
    },
  };
}

function endTurn(game, actor, r, c) {
  if (!game || game.gameOver) {
    return { ok: false, error: '对局已结束。' };
  }
  if (actor !== game.currentPlayer) {
    return { ok: false, error: '还没轮到你。' };
  }
  if (!game.awaitingReveal) {
    return { ok: false, error: '请先落子，再点同一位置结束回合，或点击“揭晓”。' };
  }
  const last = game.history[game.history.length - 1];
  if (!last || last.owner !== actor) {
    return { ok: false, error: '没有可结束的落子。' };
  }
  if (r !== last.r || c !== last.c) {
    return { ok: false, error: '请再点一次刚才落子的同一位置来确认结束回合。' };
  }
  const opponent = otherPlayer(actor);
  game.awaitingReveal = false;
  game.currentPlayer = opponent;
  return {
    ok: true,
    notice: {
      text: playerName(actor) + '确认结束回合，轮到' + playerName(opponent) + '。',
      kind: '',
    },
  };
}

function findFiveInARow(actual, color, size) {
  const dirs = [
    [0, 1],  // 横
    [1, 0],  // 竖
    [1, 1],  // 主斜
    [1, -1], // 副斜
  ];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (actual[r][c] !== color) continue;
      for (const [dr, dc] of dirs) {
        const pr = r - dr;
        const pc = c - dc;
        if (pr >= 0 && pr < size && pc >= 0 && pc < size && actual[pr][pc] === color) continue;

        const line = [{ r, c }];
        let nr = r + dr;
        let nc = c + dc;
        while (nr >= 0 && nr < size && nc >= 0 && nc < size && actual[nr][nc] === color) {
          line.push({ r: nr, c: nc });
          nr += dr;
          nc += dc;
        }
        if (line.length >= 5) {
          return line.slice(0, 5);
        }
      }
    }
  }
  return null;
}

/**
 * 揭晓：每次重新随机全盘实际颜色并判定。
 * @param {object} game
 * @param {'black'|'white'} actor 揭晓方（必须是当前回合玩家）
 * @param {(min:number, max:number)=>number} randomInt 可注入随机函数，便于测试
 */
function reveal(game, actor, randomInt = crypto.randomInt) {
  if (!game || game.gameOver) {
    return { ok: false, error: '对局已结束。' };
  }
  if (actor !== game.currentPlayer) {
    return { ok: false, error: '只有当前回合玩家可以揭晓。' };
  }
  if (game.history.length === 0) {
    return { ok: false, error: '至少落一子后才能揭晓。' };
  }

  // 揭晓过的人本局不能再悔棋（即便揭晓失败也生效）
  game.undoLocked[actor] = true;

  const actual = makeEmptyBoard(game.size);
  for (let r = 0; r < game.size; r++) {
    for (let c = 0; c < game.size; c++) {
      const piece = game.board[r][c];
      if (!piece) continue;
      const pBlack = PROB_BLACK[piece.type];
      actual[r][c] = randomInt(0, 1000) < pBlack * 1000 ? 'black' : 'white';
    }
  }

  const opponent = otherPlayer(actor);
  const revealerLine = findFiveInARow(actual, actor, game.size);
  const opponentLine = findFiveInARow(actual, opponent, game.size);

  game.actualBoard = actual;
  game.revealed = true;
  game.winningLine = [];
  game.awaitingReveal = false;

  if (revealerLine) {
    game.gameOver = true;
    game.winner = actor;
    game.winningLine = revealerLine;
    return {
      ok: true,
      notice: {
        text: '揭晓成功！' + playerName(actor) + '连成五子，获得胜利。',
        kind: 'win',
      },
    };
  }

  if (opponentLine) {
    game.gameOver = true;
    game.winner = opponent;
    game.winningLine = opponentLine;
    return {
      ok: true,
      notice: {
        text: '揭晓结果：' + playerName(opponent) + '已连成五子，' + playerName(opponent) + '获胜。',
        kind: 'win',
      },
    };
  }

  // 揭晓失败：显示本次随机结果，换对方继续
  game.gameOver = false;
  game.winner = null;
  game.currentPlayer = opponent;
  return {
    ok: true,
    notice: {
      text: '揭晓失败：未发现五连（已显示本次随机实际颜色）。换' + playerName(opponent) + '继续，落子后将恢复概率显示。',
      kind: 'warn',
    },
  };
}

function undo(game, actor) {
  if (!game) {
    return { ok: false, error: '对局不存在。' };
  }
  if (game.gameOver) {
    return { ok: false, error: '对局已结束，不能悔棋。' };
  }
  if (game.undoLocked[actor]) {
    return { ok: false, error: '你已在本局揭晓过，不能再悔棋。' };
  }
  if (game.history.length === 0) {
    return { ok: false, error: '没有可悔棋的落子。' };
  }
  const last = game.history[game.history.length - 1];
  if (last.owner !== actor) {
    return { ok: false, error: '只能由最后一步落子者悔棋。' };
  }
  if (!game.awaitingReveal || game.currentPlayer !== actor) {
    return { ok: false, error: '只有刚落子、棋子处于蓝色待确认状态时才能悔棋；结束回合后不能悔棋。' };
  }

  game.history.pop();
  game.board[last.r][last.c] = null;
  game.currentPlayer = last.owner;
  game.lastType[last.owner] = last.prevLastType;
  game.awaitingReveal = false;
  game.gameOver = false;
  game.winner = null;
  game.winningLine = [];
  game.revealed = false;
  game.actualBoard = null;

  return {
    ok: true,
    notice: {
      text: '已悔棋一步，轮到' + playerName(last.owner) + '。',
      kind: '',
    },
  };
}

module.exports = {
  MIN_SIZE,
  MAX_SIZE,
  TYPE_OWNER,
  PROB_BLACK,
  otherPlayer,
  playerName,
  createGame,
  getAllowedTypes,
  place,
  endTurn,
  reveal,
  undo,
  findFiveInARow,
};
