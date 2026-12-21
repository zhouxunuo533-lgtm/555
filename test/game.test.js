'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const gameLogic = require('../game');

const allBlack = () => 0;
const allWhite = () => 999;
const sequence = (values) => {
  let i = 0;
  return () => values[i++];
};

test('90% 后必须下 70%，70% 后可任意；双方限制独立', () => {
  const g = gameLogic.createGame(15);
  assert.deepEqual(gameLogic.getAllowedTypes(g, 'black'), ['B90', 'B70']);
  assert.deepEqual(gameLogic.getAllowedTypes(g, 'white'), ['W90', 'W70']);

  assert.equal(gameLogic.place(g, 'white', 0, 0, 'W90').ok, false, '不能抢黑方回合');
  assert.equal(gameLogic.place(g, 'black', 0, 0, 'B70').ok, true);
  assert.equal(gameLogic.endTurn(g, 'black').ok, true);
  assert.equal(gameLogic.place(g, 'white', 1, 0, 'W90').ok, true);

  // 黑方上手 B70，可任意；白方上手 W90，只能 W70
  assert.deepEqual(gameLogic.getAllowedTypes(g, 'black'), ['B90', 'B70']);
  assert.deepEqual(gameLogic.getAllowedTypes(g, 'white'), ['W70']);
  assert.equal(gameLogic.endTurn(g, 'white').ok, true);
  assert.equal(gameLogic.place(g, 'black', 0, 1, 'B90').ok, true);
  assert.equal(gameLogic.endTurn(g, 'black').ok, true);
  const badWhite = gameLogic.place(g, 'white', 1, 1, 'W90');
  assert.equal(badWhite.ok, false);
  assert.match(badWhite.error, /必须下 70%/);
  assert.equal(gameLogic.place(g, 'white', 1, 1, 'W70').ok, true);
  assert.equal(g.board[1][1].type, 'W70');
  assert.equal(gameLogic.endTurn(g, 'white').ok, true);

  // 黑方上手 B90，本手只能 B70
  assert.deepEqual(gameLogic.getAllowedTypes(g, 'black'), ['B70']);
  const badBlack = gameLogic.place(g, 'black', 0, 2, 'B90');
  assert.equal(badBlack.ok, false);
  assert.match(badBlack.error, /必须下 70%/);
  assert.equal(gameLogic.place(g, 'black', 0, 2, 'B70').ok, true);
  assert.equal(g.board[0][2].type, 'B70');
  assert.equal(gameLogic.endTurn(g, 'black').ok, true);

  // 白方上手 W70，可任意；选 W90 后下一手又只能 W70
  assert.deepEqual(gameLogic.getAllowedTypes(g, 'white'), ['W90', 'W70']);
  assert.equal(gameLogic.place(g, 'white', 1, 2, 'W90').ok, true);
  assert.equal(gameLogic.endTurn(g, 'white').ok, true);
  assert.equal(gameLogic.place(g, 'black', 0, 3, 'B90').ok, true);
  assert.equal(gameLogic.endTurn(g, 'black').ok, true);
  assert.deepEqual(gameLogic.getAllowedTypes(g, 'white'), ['W70']);
  assert.equal(gameLogic.place(g, 'white', 1, 3, 'W90').ok, false);
  assert.equal(gameLogic.place(g, 'white', 1, 3, 'W70').ok, true);
});

test('落子后不自动换人：本回合不能再落子，可选择揭晓或结束回合', () => {
  const g = gameLogic.createGame(9);
  assert.equal(g.awaitingReveal, false);
  assert.equal(gameLogic.endTurn(g, 'black').ok, false, '未落子不能结束回合');

  assert.equal(gameLogic.place(g, 'black', 0, 0, 'B90').ok, true);
  assert.equal(g.currentPlayer, 'black', '落子后仍是自己的回合');
  assert.equal(g.awaitingReveal, true);

  const again = gameLogic.place(g, 'black', 0, 1, 'B70');
  assert.equal(again.ok, false);
  assert.match(again.error, /已落子/);
  assert.equal(gameLogic.place(g, 'white', 5, 5, 'W90').ok, false, '对方不能抢着落子');
  assert.equal(gameLogic.endTurn(g, 'white').ok, false);

  const ended = gameLogic.endTurn(g, 'black');
  assert.equal(ended.ok, true);
  assert.equal(g.currentPlayer, 'white');
  assert.equal(g.awaitingReveal, false);
  assert.equal(gameLogic.endTurn(g, 'white').ok, false, '尚未落子不能结束回合');

  assert.equal(gameLogic.place(g, 'white', 5, 5, 'W90').ok, true);
  assert.equal(g.currentPlayer, 'white');
  assert.equal(g.awaitingReveal, true);
});

test('落子校验：空位、边界、类型归属', () => {
  const g = gameLogic.createGame(9);
  assert.equal(gameLogic.place(g, 'black', -1, 0, 'B90').ok, false);
  assert.equal(gameLogic.place(g, 'black', 9, 0, 'B90').ok, false);
  assert.equal(gameLogic.place(g, 'black', 0, 0, 'B71').ok, false);
  assert.equal(gameLogic.place(g, 'black', 0, 0, 'W90').ok, false);
  assert.equal(gameLogic.place(g, 'black', 0, 0, 'B90').ok, true);
  assert.equal(gameLogic.place(g, 'white', 0, 0, 'W90').ok, false);
  assert.equal(g.board[0][0].type, 'B90');
});

test('揭晓概率映射：B90/B70/W70/W90 的实际黑色阈值正确', () => {
  // 阈值分别为 900/700/300/100（randomInt 0..999）
  const g = gameLogic.createGame(9);
  g.board[0][0] = { owner: 'black', type: 'B90' };
  g.board[0][1] = { owner: 'black', type: 'B70' };
  g.board[0][2] = { owner: 'white', type: 'W70' };
  g.board[0][3] = { owner: 'white', type: 'W90' };
  g.history = [{ r: 0, c: 0, owner: 'black', type: 'B90', prevLastType: null }];
  g.currentPlayer = 'black';

  const result = gameLogic.reveal(g, 'black', sequence([899, 699, 299, 99]));
  assert.equal(result.ok, true);
  assert.equal(g.actualBoard[0][0], 'black');
  assert.equal(g.actualBoard[0][1], 'black');
  assert.equal(g.actualBoard[0][2], 'black');
  assert.equal(g.actualBoard[0][3], 'black');

  const g2 = gameLogic.createGame(9);
  g2.board[0][0] = { owner: 'black', type: 'B90' };
  g2.board[0][1] = { owner: 'black', type: 'B70' };
  g2.board[0][2] = { owner: 'white', type: 'W70' };
  g2.board[0][3] = { owner: 'white', type: 'W90' };
  g2.history = [{ r: 0, c: 0, owner: 'black', type: 'B90', prevLastType: null }];
  g2.currentPlayer = 'black';

  gameLogic.reveal(g2, 'black', sequence([900, 700, 300, 100]));
  assert.equal(g2.actualBoard[0][0], 'white');
  assert.equal(g2.actualBoard[0][1], 'white');
  assert.equal(g2.actualBoard[0][2], 'white');
  assert.equal(g2.actualBoard[0][3], 'white');
});

function playSetupForBothFive() {
  // 黑方第 0 行 5 连，白方第 5 行 5 连，共 10 子，黑方回合
  const g = gameLogic.createGame(15);
  for (let i = 0; i < 5; i++) {
    g.board[0][i] = { owner: 'black', type: i % 2 === 0 ? 'B90' : 'B70' };
    g.board[5][i] = { owner: 'white', type: i % 2 === 0 ? 'W90' : 'W70' };
  }
  g.history = [{ r: 5, c: 4, owner: 'white', type: 'W90', prevLastType: 'W70' }];
  g.currentPlayer = 'black';
  return g;
}

test('揭晓：揭晓方五连则揭晓方胜（双方都五连时揭晓方优先）', () => {
  const g = playSetupForBothFive();
  const result = gameLogic.reveal(g, 'black', allBlack);
  assert.equal(result.ok, true);
  assert.equal(g.gameOver, true);
  assert.equal(g.winner, 'black');
  assert.equal(g.winningLine.length, 5);
  assert.equal(result.notice.kind, 'win');
  assert.match(result.notice.text, /揭晓成功/);
});

test('揭晓：揭晓方无五连但对方五连，则对方胜', () => {
  const g = playSetupForBothFive();
  g.currentPlayer = 'white'; // 让白方揭晓，但白方自己也有五连，按规则揭晓方白胜
  // 构造只有对方五连：清掉白方五连，改成白方揭晓但只有黑方五连
  g.board[5] = Array(15).fill(null);
  g.history = [{ r: 0, c: 4, owner: 'black', type: 'B90', prevLastType: 'B70' }];
  g.currentPlayer = 'white';
  const result = gameLogic.reveal(g, 'white', allBlack);
  assert.equal(result.ok, true);
  assert.equal(g.gameOver, true);
  assert.equal(g.winner, 'black');
  assert.match(result.notice.text, /黑方获胜/);
});

test('落子后可直接揭晓；揭晓失败：显示实际结果、换对方、清除上次显示', () => {
  const g = gameLogic.createGame(9);
  assert.equal(gameLogic.place(g, 'black', 0, 0, 'B90').ok, true);
  assert.equal(g.currentPlayer, 'black', '落子后先不换人');
  assert.equal(g.awaitingReveal, true);

  // 落子后不结束回合，直接由落子者揭晓
  const result = gameLogic.reveal(g, 'black', allWhite);
  assert.equal(result.ok, true);
  assert.equal(g.gameOver, false);
  assert.equal(g.revealed, true);
  assert.equal(g.actualBoard[0][0], 'white');
  assert.equal(g.currentPlayer, 'white');
  assert.equal(g.awaitingReveal, false);
  assert.equal(result.notice.kind, 'warn');
  assert.equal(g.board[0][0].type, 'B90', '棋子类型保持不变');
  assert.equal(g.undoLocked.black, true);

  // 落子后清除上次揭晓显示
  assert.equal(gameLogic.place(g, 'white', 5, 5, 'W90').ok, true);
  assert.equal(g.revealed, false);
  assert.equal(g.actualBoard, null);
  assert.equal(g.awaitingReveal, true);
});

test('每次揭晓重新随机（同盘两次揭晓结果可不同）', () => {
  const g = gameLogic.createGame(9);
  g.board[0][0] = { owner: 'black', type: 'B90' };
  g.history = [{ r: 0, c: 0, owner: 'black', type: 'B90', prevLastType: null }];
  g.currentPlayer = 'black';
  gameLogic.reveal(g, 'black', allBlack);
  assert.equal(g.actualBoard[0][0], 'black');
  g.currentPlayer = 'black'; // 模拟再次轮到（实际由换手/对方落子驱动）
  gameLogic.reveal(g, 'black', allWhite);
  assert.equal(g.actualBoard[0][0], 'white');
});

test('只有当前回合玩家可揭晓，且至少落一子后才能揭晓；落子后可立即揭晓', () => {
  const g = gameLogic.createGame(9);
  assert.equal(gameLogic.reveal(g, 'black', allBlack).ok, false);
  assert.equal(gameLogic.place(g, 'black', 0, 0, 'B90').ok, true);
  assert.equal(g.currentPlayer, 'black', '落子后仍由黑方决定是否揭晓');
  assert.equal(g.awaitingReveal, true);
  assert.equal(gameLogic.reveal(g, 'white', allBlack).ok, false);
  assert.equal(gameLogic.reveal(g, 'black', allBlack).ok, true);
  assert.equal(g.awaitingReveal, false);
});

test('揭晓过的人本局不能再悔棋（即使悔棋权本来属于自己）', () => {
  const g = gameLogic.createGame(9);
  assert.equal(gameLogic.place(g, 'black', 0, 0, 'B90').ok, true);
  assert.equal(gameLogic.endTurn(g, 'black').ok, true);
  assert.equal(gameLogic.place(g, 'white', 5, 0, 'W90').ok, true);
  assert.equal(gameLogic.endTurn(g, 'white').ok, true);
  // 黑方揭晓失败（揭晓方黑方被锁定），换白方
  gameLogic.reveal(g, 'black', allWhite);
  assert.equal(g.undoLocked.black, true);
  // 白方揭晓失败（白方被锁定），换黑方
  gameLogic.reveal(g, 'white', allWhite);
  assert.equal(g.undoLocked.white, true);
  assert.equal(g.currentPlayer, 'black');
  // 双方都揭晓过：黑方落子 -> 结束回合 -> 白方落子 -> 结束回合 -> 黑方再落子，让黑方成为最后落子者
  assert.equal(gameLogic.place(g, 'black', 0, 1, 'B70').ok, true);
  assert.equal(gameLogic.endTurn(g, 'black').ok, true);
  assert.equal(gameLogic.place(g, 'white', 2, 2, 'W70').ok, true);
  assert.equal(gameLogic.endTurn(g, 'white').ok, true);
  assert.equal(gameLogic.place(g, 'black', 0, 2, 'B90').ok, true);
  assert.equal(gameLogic.endTurn(g, 'black').ok, true);
  // 当前白方回合，黑方是最后落子者，但黑方揭晓过，不能悔棋
  const undoByBlack = gameLogic.undo(g, 'black');
  assert.equal(undoByBlack.ok, false);
  assert.match(undoByBlack.error, /揭晓过/);
  assert.equal(g.board[0][2].type, 'B90', '棋子未被撤销');
});

test('悔棋：只能最后落子者撤，撤销后恢复回合与上一手类型', () => {
  const g = gameLogic.createGame(9);
  gameLogic.place(g, 'black', 0, 0, 'B90');
  gameLogic.endTurn(g, 'black');
  gameLogic.place(g, 'white', 5, 0, 'W90');
  gameLogic.endTurn(g, 'white');
  gameLogic.place(g, 'black', 0, 1, 'B70');
  assert.equal(g.awaitingReveal, true);

  assert.equal(gameLogic.undo(g, 'white').ok, false, '不是最后落子者');
  assert.equal(gameLogic.undo(g, 'black').ok, true);
  assert.equal(g.board[0][1], null);
  assert.equal(g.currentPlayer, 'black');
  assert.equal(g.awaitingReveal, false);
  assert.equal(g.lastType.black, 'B90');
  assert.equal(g.history.length, 2);

  assert.equal(gameLogic.undo(g, 'white').ok, true);
  assert.equal(g.board[5][0], null);
  assert.equal(g.currentPlayer, 'white');
  assert.equal(g.awaitingReveal, false);
  assert.equal(g.lastType.white, null);
  assert.equal(g.history.length, 1);

  assert.equal(gameLogic.undo(g, 'white').ok, false, '没有白方自己的最后落子');
  assert.equal(gameLogic.undo(g, 'black').ok, true);
  assert.equal(g.history.length, 0);
  assert.equal(g.currentPlayer, 'black');
});

test('新开一局会清除悔棋锁定和待决定状态', () => {
  const g = gameLogic.createGame(9);
  gameLogic.place(g, 'black', 0, 0, 'B90');
  gameLogic.endTurn(g, 'black');
  gameLogic.place(g, 'white', 5, 0, 'W90');
  gameLogic.endTurn(g, 'white');
  gameLogic.reveal(g, 'black', allWhite);
  assert.equal(g.undoLocked.black, true);
  const g2 = gameLogic.createGame(9);
  assert.equal(g2.undoLocked.black, false);
  assert.equal(g2.undoLocked.white, false);
  assert.equal(g2.awaitingReveal, false);
});

test('对局结束后不能悔棋', () => {
  const g = playSetupForBothFive();
  g.board[5] = Array(15).fill(null);
  g.history = [{ r: 0, c: 4, owner: 'black', type: 'B90', prevLastType: 'B70' }];
  g.currentPlayer = 'white';
  const revealed = gameLogic.reveal(g, 'white', allBlack);
  assert.equal(revealed.ok, true);
  assert.equal(g.gameOver, true);
  assert.equal(g.winner, 'black');
  const undoResult = gameLogic.undo(g, 'black');
  assert.equal(undoResult.ok, false);
  assert.match(undoResult.error, /结束/);
});

test('五连检测：横/竖/两斜及超过五子', () => {
  const size = 9;
  const empty = () => Array.from({ length: size }, () => Array(size).fill(null));
  const cases = [
    [[0, 0], [0, 1], [0, 2], [0, 3], [0, 4]],
    [[0, 4], [1, 4], [2, 4], [3, 4], [4, 4]],
    [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]],
    [[0, 4], [1, 3], [2, 2], [3, 1], [4, 0]],
  ];
  for (const cells of cases) {
    const board = empty();
    for (const [r, c] of cells) board[r][c] = 'black';
    const line = gameLogic.findFiveInARow(board, 'black', size);
    assert.ok(line && line.length === 5);
  }
  const six = empty();
  for (let c = 0; c < 6; c++) six[3][c] = 'white';
  assert.ok(gameLogic.findFiveInARow(six, 'white', size));
  assert.equal(gameLogic.findFiveInARow(six, 'black', size), null);
});
