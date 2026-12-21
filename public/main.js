(() => {
  'use strict';

  const SESSION_KEY = 'prob_gomoku_session_v1';

  // ---------- DOM ----------
  const lobbyEl = document.getElementById('lobby');
  const lobbySizeEl = document.getElementById('lobbySize');
  const createRoomBtn = document.getElementById('createRoomBtn');
  const joinCodeInput = document.getElementById('joinCodeInput');
  const joinRoomBtn = document.getElementById('joinRoomBtn');
  const lobbyErrorEl = document.getElementById('lobbyError');

  const appEl = document.getElementById('app');
  const roomCodeTextEl = document.getElementById('roomCodeText');
  const copyRoomBtn = document.getElementById('copyRoomBtn');
  const restartBtn = document.getElementById('restartBtn');
  const leaveRoomBtn = document.getElementById('leaveRoomBtn');

  const turnBadgeEl = document.getElementById('turnBadge');
  const roleBadgeEl = document.getElementById('roleBadge');
  const messageEl = document.getElementById('message');

  const choice90Btn = document.getElementById('choice90');
  const choice70Btn = document.getElementById('choice70');
  const choice90Title = document.getElementById('choice90Title');
  const choice90Desc = document.getElementById('choice90Desc');
  const choice70Title = document.getElementById('choice70Title');
  const choice70Desc = document.getElementById('choice70Desc');
  const choiceHintEl = document.getElementById('choiceHint');
  const ruleNoteEl = document.getElementById('ruleNote');
  const revealBtn = document.getElementById('revealBtn');
  const undoBtn = document.getElementById('undoBtn');
  const actionHintEl = document.getElementById('actionHint');

  const roomCodeInfoEl = document.getElementById('roomCodeInfo');
  const roomSizeInfoEl = document.getElementById('roomSizeInfo');
  const opponentStatusEl = document.getElementById('opponentStatus');

  const boardEl = document.getElementById('board');
  const boardWrapEl = document.getElementById('boardWrap');
  const boardMetaEl = document.getElementById('boardMeta');
  const moveCountEl = document.getElementById('moveCount');

  // ---------- Client state ----------
  let myColor = null; // 'black' | 'white' | null
  let room = null; // 服务端推送的公开状态
  let selectedType = null; // 当前客户端选中的棋子类型
  let localError = null; // 仅本地显示的错误/断线提示
  let actionPending = false;

  let eventSource = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;

  // ---------- Local helpers ----------
  function otherPlayer(p) {
    return p === 'black' ? 'white' : 'black';
  }

  function playerName(p) {
    return p === 'black' ? '黑方' : '白方';
  }

  // 画面统一显示“实际为黑棋的概率”：B90=90%黑、B70=70%黑、W70=30%黑、W90=10%黑
  const BLACK_PERCENT = {
    B90: 90,
    B70: 70,
    W70: 30,
    W90: 10,
  };

  function typeLabel(type) {
    const percent = BLACK_PERCENT[type];
    return percent === undefined ? '' : percent + '%黑';
  }

  function fillPieceLabel(pieceEl, type) {
    const percent = BLACK_PERCENT[type];
    if (percent === undefined) return;
    pieceEl.textContent = percent + '%';
  }

  function loadSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (data && typeof data.code === 'string' && typeof data.token === 'string') return data;
    } catch (_) {
      // ignore
    }
    return null;
  }

  function saveSession(code, token, color) {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ code, token, color }));
    } catch (_) {
      // ignore
    }
  }

  function clearSession() {
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (_) {
      // ignore
    }
  }

  function myTypePair() {
    return myColor === 'black' ? { t90: 'B90', t70: 'B70' } : { t90: 'W90', t70: 'W70' };
  }

  function allowedTypesForMe() {
    if (!room || !myColor) return [];
    const pair = myTypePair();
    const last = room.lastType[myColor];
    if (!last) return [pair.t90, pair.t70]; // 首手可任选
    return last.endsWith('90') ? [pair.t70] : [pair.t90];
  }

  function ensureSelection() {
    const allowed = allowedTypesForMe();
    if (!allowed.includes(selectedType)) {
      selectedType = allowed.length > 0 ? allowed[0] : null;
    }
  }

  function isWaiting() {
    return !!(room && (!room.players.black.joined || !room.players.white.joined));
  }

  function bothConnected() {
    return !!(room && room.players.black.connected && room.players.white.connected);
  }

  function isMyTurn() {
    return !!(room && myColor && room.currentPlayer === myColor);
  }

  function canAct() {
    return !!(room && !isWaiting() && bothConnected() && !room.gameOver && isMyTurn());
  }

  function canPlace() {
    return !!(canAct() && !room.awaitingReveal);
  }

  function canReveal() {
    return !!(canAct() && room.moveCount > 0);
  }

  function pendingCell() {
    if (!room || !room.awaitingReveal || !isMyTurn() || !room.lastMove) return null;
    return room.lastMove;
  }

  function isPendingCell(r, c) {
    const last = pendingCell();
    return !!(last && last.r === r && last.c === c);
  }

  function canConfirmEnd(r, c) {
    return !!(canAct() && isPendingCell(r, c));
  }

  function canUndo() {
    // 悔棋只在刚落子、棋子处于蓝色待确认状态时开放
    return !!(canAct() && room.awaitingReveal && room.canUndo && room.canUndo[myColor]);
  }

  function canRestart() {
    return !!(room && !isWaiting() && bothConnected());
  }

  function setMessage(text, kind) {
    messageEl.textContent = text;
    messageEl.className = 'message' + (kind ? ' ' + kind : '');
  }

  // ---------- HTTP / SSE ----------
  async function api(pathname, body) {
    const res = await fetch(pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
      cache: 'no-store',
    });
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      throw new Error('服务器响应异常');
    }
    if (!data || typeof data !== 'object') throw new Error('服务器响应异常');
    return data;
  }

  function closeEventStream() {
    if (eventSource) {
      const es = eventSource;
      eventSource = null;
      try {
        es.close();
      } catch (_) {
        // ignore
      }
    }
  }

  function clearReconnectTimer() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect() {
    if (reconnectTimer) return;
    const delay = Math.min(4000, 800 * (reconnectAttempts + 1));
    reconnectAttempts++;
    reconnectTimer = setTimeout(async () => {
      reconnectTimer = null;
      const session = loadSession();
      if (!session) return;
      try {
        const res = await api('/api/room/reconnect', { code: session.code, token: session.token });
        if (!res.ok) {
          clearSession();
          closeEventStream();
          showLobby((res.error ? res.error + '，' : '') + '请重新创建或加入房间。');
          return;
        }
        myColor = res.color;
        saveSession(res.code, session.token, res.color);
        applyRoomState(res.state, res.color);
        openEventStream();
      } catch (_) {
        if (room) {
          localError = '网络已断开，正在重连…';
          renderMessage();
        }
        scheduleReconnect();
      }
    }, delay);
  }

  function openEventStream() {
    const session = loadSession();
    if (!session) return;
    closeEventStream();
    clearReconnectTimer();

    const url =
      '/api/events?code=' + encodeURIComponent(session.code) + '&token=' + encodeURIComponent(session.token);
    let es;
    try {
      es = new EventSource(url);
    } catch (_) {
      scheduleReconnect();
      return;
    }
    eventSource = es;

    es.onopen = () => {
      if (eventSource !== es) return;
      reconnectAttempts = 0;
    };

    es.addEventListener('state', (ev) => {
      if (eventSource !== es) return;
      let state;
      try {
        state = JSON.parse(ev.data);
      } catch (_) {
        return;
      }
      if (!state || !myColor) return;
      if (room && room.code !== state.code) return;
      applyRoomState(state, null);
    });

    es.addEventListener('left', (ev) => {
      if (eventSource !== es) return;
      let data = {};
      try {
        data = JSON.parse(ev.data || '{}');
      } catch (_) {
        data = {};
      }
      const isSelf = data && data.reason === 'self';
      clearSession();
      closeEventStream();
      showLobby(
        isSelf ? '你已退出房间。' : '对方已退出房间，房间已解散。',
        isSelf ? 'info' : 'warn'
      );
    });

    es.onerror = () => {
      if (eventSource !== es) return;
      try {
        es.close();
      } catch (_) {
        // ignore
      }
      eventSource = null;
      if (room) {
        localError = '网络已断开，正在重连…';
        renderMessage();
      }
      scheduleReconnect();
    };
  }

  // ---------- Lobby ----------
  function showLobby(messageText, kind) {
    closeEventStream();
    clearReconnectTimer();
    room = null;
    myColor = null;
    selectedType = null;
    localError = null;
    actionPending = false;
    appEl.classList.add('hidden');
    lobbyEl.classList.remove('hidden');
    lobbyErrorEl.textContent = messageText || '';
    lobbyErrorEl.className = 'lobby-error' + (kind ? ' ' + kind : '');
  }

  function setLobbyBusy(busy) {
    createRoomBtn.disabled = busy;
    joinRoomBtn.disabled = busy;
    createRoomBtn.textContent = busy ? '请稍候…' : '创建房间';
    joinRoomBtn.textContent = busy ? '请稍候…' : '加入房间';
  }

  async function onCreateRoom() {
    const size = parseInt(lobbySizeEl.value, 10);
    if (!Number.isInteger(size) || size < 9 || size > 25) {
      lobbyErrorEl.textContent = '棋盘大小请输入 9 到 25 之间的整数。';
      return;
    }
    lobbyErrorEl.textContent = '';
    setLobbyBusy(true);
    try {
      const res = await api('/api/room/create', { size });
      if (!res.ok) {
        lobbyErrorEl.textContent = res.error || '创建房间失败。';
        return;
      }
      myColor = res.color;
      saveSession(res.code, res.token, res.color);
      applyRoomState(res.state, res.color);
      openEventStream();
    } catch (_) {
      lobbyErrorEl.textContent = '无法连接服务器，请稍后再试。';
    } finally {
      setLobbyBusy(false);
    }
  }

  async function onJoinRoom() {
    const code = joinCodeInput.value.trim().toUpperCase();
    if (!/^[A-Z0-9]{6}$/.test(code)) {
      lobbyErrorEl.textContent = '请输入 6 位房间号。';
      return;
    }
    lobbyErrorEl.textContent = '';
    setLobbyBusy(true);
    try {
      const res = await api('/api/room/join', { code });
      if (!res.ok) {
        lobbyErrorEl.textContent = res.error || '加入房间失败。';
        return;
      }
      myColor = res.color;
      saveSession(res.code, res.token, res.color);
      applyRoomState(res.state, res.color);
      openEventStream();
    } catch (_) {
      lobbyErrorEl.textContent = '无法连接服务器，请稍后再试。';
    } finally {
      setLobbyBusy(false);
    }
  }

  // ---------- Enter / update room ----------
  function applyRoomState(state, color) {
    if (!state) return;
    if (color) myColor = color;
    if (!myColor) return;
    room = state;
    localError = null;
    actionPending = false;
    lobbyEl.classList.add('hidden');
    appEl.classList.remove('hidden');
    ensureSelection();
    render();
  }

  async function onLeaveRoom() {
    if (!room) return;
    const session = loadSession();
    if (!session || session.code !== room.code) {
      clearSession();
      showLobby('');
      return;
    }
    if (!window.confirm('退出后房间会解散，双方都会回到大厅。确定退出吗？')) return;

    try {
      const res = await api('/api/room/leave', { code: session.code, token: session.token });
      clearSession();
      closeEventStream();
      if (res && res.ok) {
        showLobby('你已退出房间。', 'info');
      } else {
        showLobby(((res && res.error) ? res.error + '，' : '') + '已返回大厅。', 'error');
      }
    } catch (_) {
      localError = '网络异常，退出失败，请重试。';
      renderMessage();
    }
  }

  // ---------- Actions ----------
  async function sendAction(pathname, payload) {
    if (actionPending || !room) return;
    const session = loadSession();
    if (!session || session.code !== room.code) {
      localError = '会话已失效，请刷新页面。';
      renderMessage();
      return;
    }
    actionPending = true;
    try {
      const body = Object.assign({ code: session.code, token: session.token }, payload || {});
      const res = await api(pathname, body);
      if (!res.ok) {
        localError = res.error || '操作失败。';
        renderMessage();
        return;
      }
      if (res.state) {
        localError = null;
        applyRoomState(res.state, null);
      }
    } catch (_) {
      localError = '网络异常，操作失败。';
      renderMessage();
    } finally {
      actionPending = false;
    }
  }

  // ---------- Rendering ----------
  function render() {
    if (!room) return;
    renderBoard();
    renderPanel();
    renderRoomInfo();
    renderMessage();
    renderMeta();
  }

  function renderMessage() {
    if (!room) return;
    if (isWaiting()) {
      setMessage('等待对方加入房间 ' + room.code + '…', '');
      return;
    }
    if (!room.players[myColor].connected) {
      setMessage('正在连接房间…', '');
      return;
    }
    const opp = otherPlayer(myColor);
    if (!room.players[opp].connected) {
      setMessage('对方（' + playerName(opp) + '）已掉线，等待重新连接…', 'warn');
      return;
    }
    if (localError) {
      setMessage(localError, 'warn');
      return;
    }
    if (room.awaitingReveal) {
      if (isMyTurn()) {
        const undoText = room.undoLocked[myColor] ? '你已揭晓过，不能悔棋；' : '现在可以悔棋；';
        setMessage('你已落子（蓝色待确认）：' + undoText + '再点一次刚才落子的位置确认结束回合，或点击“揭晓”判定。', '');
      } else {
        setMessage('对方已落子（蓝色待确认），等待对方悔棋、点击“揭晓”，或再点一次刚下的位置结束回合。', '');
      }
      return;
    }
    if (room.notice && room.notice.text) {
      setMessage(room.notice.text, room.notice.kind || '');
      return;
    }
    setMessage(playerName(room.currentPlayer) + '回合，请落子或揭晓。', '');
  }

  function renderMeta() {
    boardMetaEl.textContent = room.size + ' × ' + room.size;
    moveCountEl.textContent = '已落子：' + room.moveCount;
  }

  function renderRoomInfo() {
    roomCodeTextEl.textContent = room.code;
    roomCodeInfoEl.textContent = room.code;
    roomSizeInfoEl.textContent = room.size + ' × ' + room.size;

    if (!room.players.white.joined) {
      opponentStatusEl.textContent = '未加入';
      opponentStatusEl.style.color = '';
    } else if (room.players.white.connected) {
      opponentStatusEl.textContent = '在线';
      opponentStatusEl.style.color = '#047857';
    } else {
      opponentStatusEl.textContent = '已掉线';
      opponentStatusEl.style.color = '#b45309';
    }

    roleBadgeEl.textContent = '你是' + playerName(myColor);
  }

  function renderPanel() {
    const waiting = isWaiting();
    const connected = bothConnected();
    const selfConnected = !!(room.players[myColor] && room.players[myColor].connected);
    const oppColor = otherPlayer(myColor);
    const oppJoined = !!(room.players[oppColor] && room.players[oppColor].joined);
    const oppConnected = !!(room.players[oppColor] && room.players[oppColor].connected);

    // Turn badge
    if (waiting) {
      turnBadgeEl.textContent = '等待中';
      turnBadgeEl.className = 'turn-badge';
    } else {
      const shown = room.gameOver && room.winner ? room.winner : room.currentPlayer;
      turnBadgeEl.textContent = playerName(shown);
      turnBadgeEl.className = 'turn-badge ' + shown;
    }

    // Piece choice buttons always describe my side; all labels show probability of actual black
    const isBlack = myColor === 'black';
    const pair = myTypePair();
    const allowed = allowedTypesForMe();
    const active = canPlace();
    const pct90 = BLACK_PERCENT[pair.t90];
    const pct70 = BLACK_PERCENT[pair.t70];

    choice90Title.textContent = pct90 + '% 黑棋';
    choice90Desc.textContent = '实际为黑棋的概率 ' + pct90 + '%';
    choice70Title.textContent = pct70 + '% 黑棋';
    choice70Desc.textContent = '实际为黑棋的概率 ' + pct70 + '%';
    ruleNoteEl.textContent =
      '规则：' + typeLabel(pair.t90) + ' 和 ' + typeLabel(pair.t70) + ' 必须轮流下（首手可任选）。';

    choice90Btn.classList.toggle('selected', selectedType === pair.t90);
    choice70Btn.classList.toggle('selected', selectedType === pair.t70);
    choice90Btn.disabled = !allowed.includes(pair.t90) || !active;
    choice70Btn.disabled = !allowed.includes(pair.t70) || !active;

    if (waiting) {
      choiceHintEl.textContent = '等待对方加入后开始。';
    } else if (!selfConnected) {
      choiceHintEl.textContent = '正在连接房间…';
    } else if (!oppJoined || !oppConnected) {
      choiceHintEl.textContent = '等待对方重新连接。';
    } else if (room.gameOver) {
      choiceHintEl.textContent = '对局已结束，可点击“重新开始”。';
    } else if (room.awaitingReveal) {
      if (isMyTurn()) {
        choiceHintEl.textContent = room.undoLocked[myColor]
          ? '你已落子，本回合不能再落子；你已揭晓过，不能悔棋；再点一次刚下的位置结束回合，或点击“揭晓”。'
          : '你已落子，本回合不能再落子；现在可以悔棋，或再点一次刚下的位置结束回合，或点击“揭晓”。';
      } else {
        choiceHintEl.textContent = '对方已落子，等待对方悔棋、揭晓或再点一次结束回合。';
      }
    } else if (!isMyTurn()) {
      choiceHintEl.textContent = '等待对方行动…';
    } else if (room.revealed) {
      choiceHintEl.textContent = '当前显示上次揭晓结果；落子将恢复概率显示，也可再次揭晓。';
    } else if (allowed.length === 1) {
      choiceHintEl.textContent =
        '你上手下了 ' + typeLabel(room.lastType[myColor]) + '，本手必须下 ' + typeLabel(allowed[0]) + '（两种棋轮流下）。';
    } else {
      choiceHintEl.textContent = '轮到你：首手可任选一种棋子，也可直接点击“揭晓”。';
    }

    // Buttons
    revealBtn.disabled = !canReveal();
    undoBtn.disabled = !canUndo();
    restartBtn.disabled = !canRestart();

    revealBtn.title = room.awaitingReveal ? '立即揭晓判定，失败则换对方。' : '随机全盘实际颜色并判定胜负。';

    if (room.gameOver) {
      undoBtn.title = '对局已结束，不能悔棋。';
    } else if (room.undoLocked[myColor]) {
      undoBtn.title = '你已在本局揭晓过，不能再悔棋。';
    } else if (room.moveCount === 0) {
      undoBtn.title = '还没有落子。';
    } else if (room.awaitingReveal && isMyTurn()) {
      undoBtn.title = '撤销刚才这一手（仅刚落子、棋子处于蓝色待确认时可用）。';
    } else if (room.awaitingReveal) {
      undoBtn.title = '对方刚落下棋子，只有落子的一方可以悔棋。';
    } else if (room.lastMove && room.lastMove.owner === myColor) {
      undoBtn.title = '只有刚落子、棋子仍是蓝色待确认时才能悔棋；结束回合后不能悔棋。';
    } else {
      undoBtn.title = '只有刚落子、棋子仍是蓝色待确认时才能悔棋。';
    }

    if (waiting) {
      actionHintEl.textContent = '等待对方加入后可用。';
    } else if (!selfConnected || !oppConnected) {
      actionHintEl.textContent = '等待双方连接稳定后可用。';
    } else if (room.gameOver) {
      actionHintEl.textContent = '对局已结束，可点击“重新开始”。';
    } else if (room.awaitingReveal) {
      if (isMyTurn()) {
        actionHintEl.textContent = room.undoLocked[myColor]
          ? '你已揭晓过，不能悔棋；再点一次刚下的同一位置确认结束回合，或点击“揭晓”判定胜负。'
          : '现在可以悔棋；或再点一次刚下的同一位置确认结束回合，或点击“揭晓”判定胜负。';
      } else {
        actionHintEl.textContent = '对方已落子，等待对方悔棋、结束回合或“揭晓”。';
      }
    } else if (!isMyTurn()) {
      actionHintEl.textContent = '等待对方行动…';
    } else if (room.undoLocked[myColor]) {
      actionHintEl.textContent = '你已在本局揭晓过，不能再悔棋；可落子，落子后再点同一位置结束回合，或点击“揭晓”。';
    } else {
      actionHintEl.textContent = '轮到你：点击棋盘落子；再点同一位置结束回合，或点“揭晓”判定。';
    }
  }

  function computeCellSize(size) {
    const available = Math.max(180, boardWrapEl.clientWidth - 24);
    const fit = Math.floor(available / Math.max(1, size));
    return Math.max(24, Math.min(42, fit));
  }

  function renderBoard() {
    const size = room.size;
    const cellSize = computeCellSize(size);
    boardEl.style.setProperty('--cell-size', cellSize + 'px');
    boardEl.style.gridTemplateColumns = `repeat(${size}, ${cellSize}px)`;
    boardEl.style.gridTemplateRows = `repeat(${size}, ${cellSize}px)`;
    boardEl.classList.toggle('game-over', room.gameOver);
    boardEl.innerHTML = '';

    const winSet = new Set((room.winningLine || []).map((p) => p.r + ',' + p.c));
    const starSet = getStarPoints(size);
    const placeable = canPlace();
    const pending = pendingCell();
    const lastMove = room.lastMove;

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const cell = document.createElement('button');
        cell.className = 'cell';
        cell.type = 'button';
        cell.dataset.r = String(r);
        cell.dataset.c = String(c);
        cell.setAttribute('role', 'gridcell');
        cell.setAttribute('aria-label', `第${r + 1}行第${c + 1}列`);

        if (r === 0) cell.classList.add('top-edge');
        if (r === size - 1) cell.classList.add('bottom-edge');
        if (c === 0) cell.classList.add('left-edge');
        if (c === size - 1) cell.classList.add('right-edge');

        if (starSet.has(r + ',' + c)) {
          const star = document.createElement('span');
          star.className = 'star';
          cell.appendChild(star);
        }

        const piece = room.board[r][c];
        if (piece) {
          const pieceEl = document.createElement('span');
          pieceEl.className = 'piece';
          const pendingHere = !!(pending && pending.r === r && pending.c === c);
          const lastMoveHere = !!(lastMove && lastMove.r === r && lastMove.c === c);

          if (room.revealed && room.actualBoard && room.actualBoard[r][c]) {
            const actual = room.actualBoard[r][c];
            pieceEl.classList.add(actual === 'black' ? 'actual-black' : 'actual-white');
            pieceEl.title = `${playerName(piece.owner)}所下 ${typeLabel(piece.type)}，本次揭晓实际：${actual === 'black' ? '黑' : '白'}`;
          } else {
            const probClass = {
              B90: 'prob-b90',
              B70: 'prob-b70',
              W70: 'prob-w70',
              W90: 'prob-w90',
            }[piece.type] || (piece.owner === 'black' ? 'prob-b70' : 'prob-w70');
            pieceEl.classList.add(probClass);
            fillPieceLabel(pieceEl, piece.type);
            pieceEl.title = `${playerName(piece.owner)}所下 ${typeLabel(piece.type)}（未揭晓，实际为黑棋的概率 ${BLACK_PERCENT[piece.type]}%）`;
          }

          if (winSet.has(r + ',' + c)) pieceEl.classList.add('winning');
          cell.appendChild(pieceEl);

          // 上一手标记：双方都能看到，直到下一手落子或悔棋
          if (lastMoveHere) {
            cell.classList.add('last-move');
            const marker = document.createElement('span');
            marker.className = 'last-move-marker';
            marker.setAttribute('aria-hidden', 'true');
            cell.appendChild(marker);
          }

          if (pendingHere) {
            cell.classList.add('confirm-end');
            cell.title = lastMoveHere
              ? '上一手（蓝色待确认）：再点一次这个位置确认结束回合，交给对方；现在也可以悔棋'
              : '再点一次这个位置：确认结束回合，交给对方';
            cell.setAttribute('aria-label', `第${r + 1}行第${c + 1}列，上一手，再点一次结束回合`);
            cell.disabled = false;
          } else {
            cell.disabled = true;
            if (lastMoveHere) {
              cell.title = `上一手：${playerName(piece.owner)}所下 ${typeLabel(piece.type)}（双方可见）`;
              cell.setAttribute('aria-label', `第${r + 1}行第${c + 1}列，上一手`);
            }
          }
        } else if (placeable) {
          const hint = document.createElement('span');
          hint.className = 'hover-hint ' + (myColor === 'black' ? 'black' : 'white');
          cell.appendChild(hint);
          cell.disabled = false;
        } else {
          cell.disabled = true;
        }

        boardEl.appendChild(cell);
      }
    }
  }

  function getStarPoints(size) {
    const points = new Set();
    const add = (r, c) => {
      if (r >= 0 && r < size && c >= 0 && c < size) points.add(r + ',' + c);
    };
    const mid = Math.floor(size / 2);

    if (size === 15) {
      [3, 7, 11].forEach((r) => [3, 7, 11].forEach((c) => add(r, c)));
      return points;
    }
    if (size === 13) {
      [3, 6, 9].forEach((r) => [3, 6, 9].forEach((c) => add(r, c)));
      return points;
    }
    if (size === 19) {
      [3, 9, 15].forEach((r) => [3, 9, 15].forEach((c) => add(r, c)));
      return points;
    }

    add(mid, mid);
    if (size >= 9) {
      const d = 3;
      const d2 = size - 1 - 3;
      add(d, d); add(d, d2); add(d2, d); add(d2, d2);
      add(mid, d); add(mid, d2); add(d, mid); add(d2, mid);
    }
    return points;
  }

  // ---------- UI events ----------
  createRoomBtn.addEventListener('click', onCreateRoom);
  joinRoomBtn.addEventListener('click', onJoinRoom);

  joinCodeInput.addEventListener('input', () => {
    joinCodeInput.value = joinCodeInput.value
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 6);
  });

  joinCodeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') onJoinRoom();
  });

  lobbySizeEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') onCreateRoom();
  });

  copyRoomBtn.addEventListener('click', async () => {
    if (!room) return;
    const text = room.code;
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch (_) {
      ok = false;
    }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (_) {
        ok = false;
      }
    }
    copyRoomBtn.textContent = ok ? '已复制' : '复制失败';
    setTimeout(() => {
      copyRoomBtn.textContent = '复制房间号';
    }, 1500);
  });

  boardEl.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell || !boardEl.contains(cell)) return;
    const r = Number(cell.dataset.r);
    const c = Number(cell.dataset.c);
    if (Number.isNaN(r) || Number.isNaN(c) || !room) return;

    // 落子后再次点击刚下的同一位置：确认结束回合，自动交给对方
    if (canConfirmEnd(r, c)) {
      sendAction('/api/game/end-turn', { r, c });
      return;
    }

    if (!canPlace()) return;
    if (room.board[r] && room.board[r][c]) return;
    if (!selectedType) return;
    sendAction('/api/game/place', { r, c, type: selectedType });
  });

  choice90Btn.addEventListener('click', () => {
    if (!canPlace()) return;
    const pair = myTypePair();
    if (!allowedTypesForMe().includes(pair.t90)) return;
    selectedType = pair.t90;
    renderPanel();
  });

  choice70Btn.addEventListener('click', () => {
    if (!canPlace()) return;
    const pair = myTypePair();
    if (!allowedTypesForMe().includes(pair.t70)) return;
    selectedType = pair.t70;
    renderPanel();
  });

  revealBtn.addEventListener('click', () => {
    if (!canReveal()) return;
    sendAction('/api/game/reveal');
  });

  undoBtn.addEventListener('click', () => {
    if (!canUndo()) return;
    sendAction('/api/game/undo');
  });

  restartBtn.addEventListener('click', () => {
    if (!canRestart()) return;
    sendAction('/api/game/restart');
  });

  leaveRoomBtn.addEventListener('click', onLeaveRoom);

  window.addEventListener('resize', () => {
    if (room) renderBoard();
  });

  window.addEventListener('beforeunload', () => {
    closeEventStream();
  });

  // ---------- Start ----------
  async function init() {
    const session = loadSession();
    if (!session) {
      showLobby('');
      return;
    }
    try {
      const res = await api('/api/room/reconnect', { code: session.code, token: session.token });
      if (!res.ok) {
        clearSession();
        showLobby((res.error ? res.error + '，' : '') + '请重新创建或加入房间。');
        return;
      }
      myColor = res.color;
      saveSession(res.code, session.token, res.color);
      lobbyErrorEl.textContent = '';
      applyRoomState(res.state, res.color);
      openEventStream();
    } catch (_) {
      showLobby('');
      lobbyErrorEl.textContent = '无法连接服务器，请稍后刷新重试。';
    }
  }

  init();
})();
