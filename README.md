# 概率五子棋（公网双人联机版）

本地/公网双人联机五子棋。零第三方依赖，只需要 Node.js（>= 18）。

## 玩法规则

- 房主执黑先手，加入者执白。
- 双方轮流行动，每回合落子一次，先连成五子者胜（无禁手）。
- 每方有 90% / 70% 两种棋子，数字表示实际为本方颜色的概率：
  - `90%黑` / `70%黑`：实际为黑棋的概率分别为 90% / 70%
  - `90%白` / `70%白`：实际为白棋的概率分别为 90% / 70%
- 落子时只显示棋子类型，并按“实际为黑色的概率”从大到小显示深灰到浅灰。
- 出子限制（双方各自独立）：上一手用了 90% 后，本手必须用 70%；上一手用了 70% 后可任意；首手任意。
- **落子后不会自动换人**：由落子者选择“揭晓”或“结束回合”。
  - 落子后本回合不能再落第二子。
  - 选择“揭晓”：立即判定；成功则获胜，失败才换对方继续。
  - 选择“结束回合”：不揭晓，直接交给对方。
- 当前回合玩家也可以不落子直接点击“揭晓”（至少已落一子）。
- **每次揭晓都会在服务端重新随机全盘棋子的实际黑白**，并显示本次结果：
  - 揭晓方连成五子 → 揭晓方胜（双方同时五连也判揭晓方胜）
  - 否则对方连成五子 → 对方胜
  - 否则揭晓失败 → 显示本次随机结果，换对方继续（落子后恢复概率灰度显示）
- 悔棋：
  - 只能由最后一步落子者撤销自己的最后一手。
  - **本局中揭晓过的玩家不能再悔棋**（即使最后落子者是自己）；重新开始后解除。
  - 对局结束后不能悔棋。
- 重新开始：任意一方点击后，双方同时重置对局（棋盘大小不变）。
- 退出房间：任意一方可点击“退出房间”（需确认），退出后房间解散，双方都回到大厅；对手会看到“对方已退出房间”的提示。

## 本地运行

需要 [Node.js](https://nodejs.org/) 18 或更高版本。

```bash
npm start
```

打开 <http://localhost:3000>。

同一 Wi-Fi 下的手机/电脑可访问 `http://<本机局域网IP>:3000`（Windows 首次运行可能需要在防火墙提示中允许 Node.js）。

自测：`npm test`

## 本地体验联机

1. 打开一个普通浏览器窗口 → 创建房间 → 记下 6 位房间号。
2. 用无痕窗口、另一个浏览器或另一台设备打开同一地址 → 输入房间号加入。
3. 房主执黑先手；把房间号发给对方即可开始。

同一个普通浏览器的两个标签页也可以（每个标签页有独立会话）；如果遇到重连互踢，请改用无痕窗口或不同浏览器。

## 免费公网部署

项目是纯 Node HTTP 服务，无数据库、无外部依赖，任何支持 Node 和长连接（SSE）的平台都可以运行。

### 方式一：Render（推荐，免费 Web Service）

1. 把本项目推送到一个 GitHub 仓库（不要提交 `node_modules`，已提供 `.gitignore`）。
2. 登录 [Render](https://render.com/) → **New** → **Blueprint**，选择该仓库；项目已包含 `render.yaml`，会自动创建免费 Web Service。
   - 或手动 **New → Web Service**：
     - Runtime：`Node`
     - Build Command：`npm install --omit=dev`
     - Start Command：`npm start`
     - Health Check Path：`/healthz`
     - Instance Type：`Free`
3. 部署完成后获得 `https://<你的服务名>.onrender.com` 地址，发给对方即可公网联机。
4. 部署前请以 Render 当前页面显示的免费额度和要求为准。

注意：免费实例长时间无人访问会休眠，首次打开可能需要等待冷启动（几十秒）；房间数据存在内存中，服务重启/休眠后房间会失效，双方重新创建房间即可。一局游戏期间只要双方保持在线，一般不会休眠。

### 方式二：Cloudflare Tunnel（临时公网测试，无需部署）

如果只想马上和异地朋友玩、电脑保持开机，可以本地运行 `npm start`，再使用 Cloudflare 的快速隧道：

```bash
cloudflared tunnel --url http://localhost:3000
```

命令会输出一个 `https://xxxx.trycloudflare.com` 公网地址，发给对方即可。关闭本地服务或电脑后地址失效。需要本机已安装 `cloudflared`。

### 其他平台

Railway、Koyeb、Fly.io 或自己的服务器同样可以：Build 命令可留空或 `npm install --omit=dev`，Start 命令 `npm start`，环境变量 `PORT` 由平台提供（默认 3000），监听地址为 `0.0.0.0`。

## 技术说明

- 通信：浏览器原生 `EventSource`（SSE，服务端推送状态）+ `fetch`（POST 操作），**没有 Socket.IO / npm 依赖**。
- 服务端权威：房间、棋盘、回合、90/70 限制、悔棋权限、揭晓随机和胜负判定全部在 `game.js` / `server.js` 中执行，客户端只渲染服务端状态，无法本地修改随机结果。
- 随机数：Node `crypto.randomInt`。
- 房间：6 位房间号，内存存储，最多 2 人；双方都掉线后房间保留 10 分钟供重连；任意一方主动点击“退出房间”会立即解散房间并通知另一方。
- 断线重连：浏览器保存本标签页的会话凭证（sessionStorage），SSE 断开后自动重连恢复座位与棋盘。

### 文件结构

```
.
├─ game.js              # 规则引擎（落子/结束回合/揭晓/胜负/悔棋/悔棋锁定）
├─ server.js            # Node HTTP 服务：静态文件、API、SSE、房间与重连
├─ public/
│  ├─ index.html        # 大厅 + 对局界面
│  ├─ style.css         # 样式（含移动端适配）
│  └─ main.js           # 客户端：fetch 操作、SSE 状态渲染
├─ test/
│  ├─ game.test.js      # 规则单元测试
│  └─ server.test.js    # 联机服务集成测试
├─ package.json
├─ render.yaml          # Render 免费部署配置
└─ README.md
```

### API（内部使用）

- `GET /api/events?code=&token=`：SSE 状态推送
- `POST /api/room/create` `{size}`
- `POST /api/room/join` `{code}`
- `POST /api/room/reconnect` `{code, token}`
- `POST /api/room/leave` `{code, token}`（任意一方退出即解散房间，双方回到大厅）
- `POST /api/game/place` `{code, token, r, c, type}`
- `POST /api/game/end-turn` `{code, token}`（落子后选择不揭晓，交给对方）
- `POST /api/game/reveal` `{code, token}`（当前回合玩家揭晓；落子后可直接揭晓）
- `POST /api/game/undo` `{code, token}`
- `POST /api/game/restart` `{code, token}`
- `GET /healthz`

## 已知限制

- 无账号、聊天、观战、房间列表、匹配功能（按需求保持精简）。
- 房间仅存在单进程内存中，平台重启/休眠会丢失；也不支持多实例水平扩展。
- 采用 `sessionStorage` 保存会话：同一浏览器普通标签页之间相互独立；极端情况下复制标签页可能共享会话凭证导致互相顶替，用无痕窗口或不同浏览器即可。
