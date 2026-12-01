# qq-bridge-next

基于 **「微内核 + 双态能力（Script / Plugin）+ 多 Agent 后端」** 架构的 QQ（OneBot v11 / SnowLuma）桥接与 Agent 运行时。

在同一个进程与统一安全边界下，每个会话可以自由选择以 **纯脚本机器人**、**脚本控收发的普通 AI 助手** 或 **自主决策发言/潜水的 AI 群友** 形态运行；每一项内置或自定义能力在不启用 AI 决策时作为确定性脚本运行，启用后自动投影为会话级标准 MCP 工具供任意 Agent 后端调用。

---

## 核心特性

- **双态能力引擎（`defineCapability`）**：8 大内置能力与用户自定义扩展共享同一份契约与 Zod Schema，支持按全局或单会话独立配置 `off | script | plugin | hybrid`。
- **多 Agent 后端按会话绑定**：支持 `dsh-web`（常驻 RPC）、`dsh-cli`、`codex-cli`、`agy-cli` 以及纯脚本 `none`，不同群聊/私聊可同时绑定不同后端与模型。
- **动态薄 MCP Bridge & 令牌透明下沉**：主进程通过 `/api/agent/manifest` 与 `/api/agent/invoke/:capId/:action` 按会话动态下发工具清单；会话令牌（`QQ_BRIDGE_AGENT_TOKEN`）注入在传输层环境变量中，不再写入 Prompt。
- **Fail-Closed 安全纵深**：
  - 非管理员会话强制独立空沙箱目录（`0o700`）+ 最小化 `env` 白名单 + 本地工具隔离探针；无法验证禁用本地工具的 CLI 后端默认拒绝接入非管理员会话。
  - 双阶段调用网关（执行前捕获 + 异步后置复核）配合四开关成员门禁（Gate）、身份脱敏投影与敏感词/令牌出站拦截。
- **分片化原子状态存储**：将原单体状态拆分为 `windows.json`、`agent-tokens.json`、`capabilities/wake-presence.json` 与 `sessions.json`，配合 `archive/` 聊天归档与 `pool/` 长期记忆压缩。
- **本地 Web 控制台与 CLI 工具面**：提供 Studio / 经典双视图控制台（实时查看后端健康度与热切换能力双态矩阵）以及本地操作者 CLI 直调入口。

---

## 架构总览

```mermaid
flowchart TD
    QQ["QQ / SnowLuma (OneBot v11 WS + HTTP)"] <--> L0

    subgraph L0["L0 桥接微内核 (Bridge Kernel)"]
        GW_NET["OneBot Gateway (WS / HTTP / Token Heal / Health)"]
        PIPE["Inbound Pipeline (去重 / 归一化 / 身份解析 / 命令)"]
        OUT["Outbound Router (按会话 FIFO / 频控 / 脱敏 / 归档)"]
        CORE["Core Services (Gate 门禁 / Identity 投影 / Atomic Store)"]
    end

    subgraph L1["L1 双态能力层 (Capabilities: defineCapability)"]
        CAP_CORE["messaging · wake-presence · context-media · interaction"]
        CAP_EXT["memory · sticker · voice · web-search"]
        CAP_USER["用户扩展目录 (plugins/capabilities/*)"]
    end

    subgraph L2["L2 统一调用网关与调度 (Runtime & Scheduler)"]
        REG["CapabilityRegistry (注册 / 白名单加载 / 只读门面)"]
        IGW["InvocationGateway (Zod 校验 / Scope 绑定 / 双阶段复核 / 投影)"]
        SCH["TurnEngine 调度器 (并发 / 租约 / 看门狗 / 重试)"]
    end

    subgraph L3["L3 控制面与接口面 (Orchestrators & Surfaces)"]
        SCR["ScriptRunner (事件 / 命令 / 定时编排)"]
        BKR["BackendRuntime & PromptComposer"]
        MCP["薄 STDIO MCP Bridge (/api/agent/manifest & /invoke)"]
        CON["本地控制台 HTTP (/api/console/*) & 本地 CLI"]
    end

    subgraph BKS["多 Agent 后端适配器 (AgentBackend)"]
        B1["dsh-web (PersistentRpcRunner)"]
        B2["dsh-cli (TurnSpawnRunner)"]
        B3["codex-cli (TurnSpawnRunner)"]
        B4["agy-cli (TurnSpawnRunner)"]
    end

    L0 --> SCR
    L0 --> BKR
    SCR -- "caller: script" --> IGW
    CON -- "caller: operator" --> IGW
    MCP -- "caller: agent" --> IGW
    IGW --> REG --> L1
    L1 --> L0
    BKR --> SCH --> BKS
    BKS <--> MCP
```

### 目录结构

```text
qq-bridge-next/
├── src/
│   ├── bridge.js / main.js / app-context.js   # 入口、显式依赖装配与共享上下文
│   ├── runtime/                               # 能力契约、注册表、调用网关、Profile 解析、Prompt 拼装、ScriptRunner
│   ├── capabilities/                          # 8 大内置双态能力（每能力独立目录）
│   ├── backends/                              # 多后端抽象、dsh-web、CLI 适配器、沙箱隔离与双驱动基座
│   ├── surfaces/                              # HTTP v2 网关、薄 STDIO MCP Bridge、本地操作者 CLI
│   ├── scheduler/                             # TurnEngine 并发调度、租约、队列、看门狗
│   ├── gateway/                               # SnowLuma OneBot WS/HTTP 连接、令牌自愈、健康监控
│   ├── inbound/ & pipeline/                   # 入站去重、标准化、多媒体、引用/转发、拍一拍/撤回、命令
│   ├── outbound/ & policy/                    # 出站队列、频控、发送守卫、访问控制、审计规则
│   ├── gate/ & identity/                      # 成员级四开关门禁、模型可见性、身份解析与脱敏投影
│   ├── memory/ & store/                       # 长期记忆压缩、词汇/别名、原子存储、分片状态与归档
│   ├── conversations/ & modes/ & dsh/         # 会话策略、模式兼容适配、DSH 协议与事件流
│   └── features/                              # 控制台 Web UI/路由、人格卡、分条发送、用量统计等
├── plugins/
│   ├── capabilities/example-echo/             # 外部扩展能力参考模板
│   ├── qq-agent-presets/                      # DSH 预设补丁、工具限制守卫与会话动态工具挂载
│   └── qq-mode-console/                       # DSH 侧模式控制台扩展
├── dsh/agent-presets/                         # qq-chat / qq-chat-v2 预设源文件
├── roles/                                     # 示例人格卡（Markdown）
├── scripts/                                   # DSH 配置安装、权限加固、隐私扫描、探针与运维脚本
├── tests/                                     # 离线回归测试套件、HTTP 鉴权矩阵与工具面契约
├── config.example.json                        # 配置模板
└── start.sh / stop.sh / restart.sh            # 守护启动、精准停止与重启脚本
```

---

## Profile（画像）与三种运行形态

重构后的核心模型将 **「是否接入 Agent 后端」** 与 **「AI 是否掌握发言/唤醒控制权」** 解耦，通过 **Profile = 后端 + 信任档位（`restricted` / `privileged`）+ 各能力双态矩阵** 描述任意会话行为：

| 运行形态 | 代表 Profile | `backend` | `messaging` / `wake-presence` | 行为说明 |
| --- | --- | --- | --- | --- |
| **纯脚本机器人** | `script-only` | `null`（`none`） | `script` / `script` | 不调用任何 Agent 后端，仅执行各能力的脚本钩子（归档、规则响应、管理员命令、定时任务等）。 |
| **普通 AI 机器人** | `chat` / `social-script` | `dsh-web` 或任意 CLI | `script`（或 `hybrid`）/ `script` | 由脚本按触发策略把消息送入 Agent，AI 回复文本由桥接自动清洗、分条、限流发回 QQ；其余能力（如 `web-search`、`memory`）可独立开启 `plugin`。 |
| **AI 自主群友** | `autonomous` | `dsh-web` 或任意 CLI | `plugin` / `hybrid` | 模型普通文本输出不自动发送；AI 通过 `qq_send_message`、`qq_wait_for_messages`、`qq_set_wake_config` 等 MCP 工具自主决定发言、观察与潜水。 |
| **管理员特权私聊** | `privileged` | `dsh-web` 或任意 CLI | `hybrid` / `hybrid` | 仅对 `private:<ownerQQ>` 生效（非管理员会话强制降级为 `restricted`），允许显式放开指定工作目录权限。 |

### 脚本唤醒触发策略（`options["wake-presence"].scriptTrigger`）

当 `wake-presence` 处于 `script` / `hybrid` 时，可配置：
- `always`：白名单内的非空消息直接送入 Agent。
- `mention-only`：群聊仅在 `@机器人`、引用机器人消息或命中唤醒词时触发，私聊直接响应。
- `social-rules`：启用规则状态机（观望 / 活跃 / 冷场试探 / 主动退场 + 概率 + 定时唤醒）。

### 配置合并优先级与旧模式兼容

- **配置优先级**：`profileDefaults < runtimeDefaults < profiles.<name> < conversations.<convKey>`。
- 内置 `script-only` 默认 `backend: null`，不受 `runtimeDefaults.backend` 覆盖。
- **旧模式自动映射**：`chat → chat`、`reserved → social-script`、`reserved2 → autonomous`、`closed-agent → privileged`。

---

## 内置能力与扩展开发

### 内置 8 大双态能力

| 能力 ID | Script 态（确定性脚本） | Plugin 态（主要 MCP 工具） | 说明 |
| --- | --- | --- | --- |
| `messaging` | 自动清洗、分条、限流发回 QQ | `qq_send_message`、`qq_send_burst`、`qq_reply` | 统一走 Outbound 队列与发送守卫 |
| `wake-presence` | 入站分发、规则状态机与定时唤醒 | `qq_wait_for_messages`、`qq_mark_read`、`qq_set_wake_config` | 控制观察窗口、静默与潜水节奏 |
| `context-media` | 入站上下文记录与媒体索引 | `qq_get_prompt`、`qq_social_state`、`qq_get_unread_messages`、`qq_get_recent_messages`、`qq_get_my_recent_messages`、`qq_get_message_detail`、`qq_get_forward_msg`、`qq_get_forward_media`、`qq_get_message_images`、`qq_get_active_members`、`qq_get_group_members`、`qq_get_self_image`、`qq_report_feedback` | 覆盖上下文检索、合并转发、图片归一化与群成员读取 |
| `memory` | 入站归档、后台压缩与索引维护 | `qq_memory_query`、`qq_memory_append`、`qq_memory_update`、`qq_memory_remove`、`qq_memory_clear` | 支持轻量记忆、词汇、别名与长期记忆检索 |
| `sticker` | 表情库同步与缓存维护 | `qq_list_stickers`、`qq_get_sticker_image`、`qq_send_sticker`、`qq_collect_sticker`、`qq_sticker_note`、`qq_set_sticker_remark` | 支持搜索、查看、发送、收藏与本地笔记 |
| `voice` | 音频校验、音量处理与操作者直发 | `qq_list_voices`、`qq_send_voice` | 默认关闭；AI 仅限读取配置的语音库目录 |
| `interaction` | 拍一拍与撤回通知事件处理 | `qq_send_poke` | 支持在当前会话发起拍一拍 |
| `web-search` | 联网搜索与安全网页抓取逻辑 | `web_search`、`web_fetch` | 统一经网关执行与异常脱敏，仅允许公开 HTTP(S) |

### 编写自定义扩展能力

扩展能力放在 `plugins/capabilities/<cap-id>/index.js`，通过 `#capability-sdk`（`src/runtime/define-capability.js`）声明，参考示例 [plugins/capabilities/example-echo/index.js](plugins/capabilities/example-echo/index.js)：

```js
import { z } from 'zod';
import { actionReply, defineCapability } from '#capability-sdk';

export default defineCapability({
  id: 'example-echo',
  version: 1,
  requires: ['log'],
  actions: {
    echo: {
      toolName: 'qq_example_echo',
      description: '返回输入的文本',
      policyGroup: 'read',
      memberSemantic: 'session',
      inputSchema: z.strictObject({ text: z.string().min(1).max(256) }),
      execute: (_, { text }) => actionReply({ ok: true, text }),
    },
  },
  script: {
    async onInbound(ctx, envelope) {
      /* 在 script / hybrid 态接收消息事件 */
    },
  },
});
```

安全要求：
1. 启动时**不会自动加载**未授权目录；必须在 `config.json` 中显式配置 `capabilities.externalAllowlist: ["example-echo"]`。
2. 外部扩展仅能声明只读内核服务白名单（`log`、`appendActivity`、`identityDisplayName`、`identityAliases`、`renderIdentityRoster`、`enqueueOutbound`、`sendToQQ`、`getSocialV2State`、`memoryAPI`、`terms`），且注入的 `services` 对象会被冻结，禁止修改内核状态。

---

## 多 Agent 后端与安全沙箱

| 后端类型 | 驱动基座 | 会话续聊 | 图片直传 | 非管理员群聊（`restricted`）隔离策略 |
| --- | --- | --- | --- | --- |
| `dsh-web` | `PersistentRpcRunner` | ✅ | ✅ | 绑定受限预设（`qq-chat` / `qq-chat-v2`）与 `qq-tool-restrict.mjs`，默认通过探针。 |
| `dsh-cli` | `TurnSpawnRunner` | ✅ | MCP 看图 | 配置 `cliProfile` 为 `qq-chat` 或 `qq-chat-v2` 时自动挂载 `qq-tool-restrict.mjs` 与独立空沙箱，可通过探针。 |
| `codex-cli` | `TurnSpawnRunner` | ✅ | ✅ | 独立 `CODEX_HOME` + `--sandbox read-only` + 仅挂载桥接 MCP；因未验证完全禁用内置本地工具，默认**拒绝接入群聊**。 |
| `agy-cli` | `TurnSpawnRunner` | ✅ | MCP 看图 | 独立 `HOME` + 临时 MCP 配置；同理默认**拒绝接入群聊**。 |

**Fail-Closed 安全准入**：
- 每个 CLI 会话都会在 `state/backend-workspaces/<sessionId>/` 下创建权限为 `0o700` 的隔离 `home/`、`work/`、`tmp/` 目录，并仅透传最小化系统与对应模型 `env` 白名单（`PATH`、`LANG`、`LC_ALL` 等与对应 API Key）。
- 若某个 CLI 后端未能通过 `verifyRestrictedSandbox()` 校验，桥接会拒绝其接入任何非管理员会话（仅管理员 `private:<ownerQQ>` 的 `privileged` 会话可用）。
- 如确需在受控测试群中放行，须在该后端配置中显式写入 `"unsafeAllowLocalToolsInGroups": true`；桥接将输出高优先级安全告警并在控制台显著标注。

---

## 快速开始

### 1. 环境要求

- **Node.js** `>= 22.13.0`（ESM 项目）
- **SnowLuma**（或其他兼容 OneBot v11 WebSocket + HTTP 的 QQ 客户端）
- 至少一个 Agent 后端（`dsh-web` / `dsh-cli` / `codex-cli` / `agy-cli`），或使用 `script-only` 纯脚本模式

### 2. 安装依赖

```bash
npm install
```

> `npm install` 会自动执行 `postinstall` 钩子（`scripts/patch-snowluma-sdk.mjs`）。

### 3. 配置 DSH（使用 `dsh-web` 后端时）

```bash
node scripts/setup-dsh.mjs
# 如需指定非默认 web 配置名：
# node scripts/setup-dsh.mjs <profile-name>
```

该脚本会从 `dsh/agent-presets/` 生成 `qq-chat` / `qq-chat-v2` 预设补丁，并在 `~/.dsh` 中注册 `qq-mode-console`、`qq-agent-presets` 及受管 MCP 服务。

### 4. 创建本地配置

```bash
cp config.example.json config.json
```

根据你的环境编辑 `config.json`（该文件已被 `.gitignore` 忽略，请勿提交）：

```json
{
  "ownerQQ": 123456,
  "allow": {
    "private": [123456],
    "groups": [654321]
  },
  "snowluma": {
    "wsUrl": "ws://127.0.0.1:3001",
    "httpUrl": "http://127.0.0.1:3000",
    "accessToken": ""
  },
  "scheduler": {
    "maxConcurrent": 4
  },
  "capabilities": {
    "externalAllowlist": []
  },
  "backends": {
    "dsh-web": { "type": "dsh-web", "baseUrl": "http://127.0.0.1:3080" },
    "dsh-local": { "type": "dsh-cli", "bin": "dsh", "cliProfile": "qq-chat-v2" },
    "codex-owner": { "type": "codex-cli", "bin": "codex", "model": "o4-mini" }
  },
  "profiles": {
    "chat": {
      "backend": "dsh-web",
      "options": { "wake-presence": { "scriptTrigger": "mention-only" } }
    }
  },
  "conversations": {
    "group:654321": {
      "profile": "autonomous",
      "backend": "dsh-web",
      "capabilities": { "voice": "off" }
    },
    "private:123456": {
      "profile": "privileged",
      "backend": "codex-owner"
    }
  },
  "consolePort": 3100
}
```

### 5. 启动与运维

```bash
# 前台启动
npm start

# 守护启动（崩溃后 5 秒自动重启；启动前自动收紧 state/ 权限）
./start.sh

# 后台重启（日志输出至 state/bridge-guard.log）
./restart.sh

# 精准停止当前仓库实例（校验 PID 与控制台端口，绝不误杀）
./stop.sh
```

---

## 日常使用与控制面

### 本地 Web 控制台

启动后默认监听回环地址 `http://127.0.0.1:3100`：
- **Studio 控制台**：`http://127.0.0.1:3100/`
- **经典控制台**：`http://127.0.0.1:3100/?classic=1`

若未在 `config.json` 设置 `consoleToken`，首次启动会自动生成高强度令牌并写入 `state/console-token`（`0o600`）。控制台支持查看后端健康探针、热切换全局/单会话后端与能力双态矩阵、管理白名单、Gate 成员策略、人格卡、词汇记忆、会话状态及 Token 用量。

### QQ 内管理员斜杠命令

仅 `ownerQQ` 发送时生效：

| 命令 | 作用 |
| --- | --- |
| `/status` | 查看当前会话 ID、白名单状态、角色与模式 |
| `/reset` 或 `/new` | 重置当前会话上下文、记忆缓存与后端会话状态 |
| `/role <角色名>` | 切换 `roles/<角色名>.md` 人格卡 |
| `/role off` 或 `/role clear` | 清除当前角色，恢复默认人格 |
| `/silent` 或 `/quiet` | 进入静默模式（不再回复群友，仅响应管理员） |
| `/active` 或 `/speak` | 退出静默模式，恢复正常回复 |

### 本地 CLI 能力直调

本地脚本或管理员可直接通过操作者通道调用任意能力动作（自动读取 `QQ_CONSOLE_TOKEN`、`config.json` 或 `state/console-token`）：

```bash
echo '{"messages":["你好"]}' | node src/surfaces/cli.js invoke group:654321 messaging send
echo '{"query":"开心","count":10}' | node src/surfaces/cli.js invoke group:654321 sticker list
```

### 核心 HTTP API 命名空间

- **Agent 能力网关**（`x-agent-token` 绑定会话，禁止在 query 中传令牌）：
  - `GET /api/agent/manifest` — 返回当前会话已授权为 `plugin`/`hybrid` 的动态 MCP 工具清单
  - `POST /api/agent/invoke/:capId/:action` — 经 `InvocationGateway` 执行能力动作
- **控制台与操作者接口**（`x-console-token` + Host/CSRF 校验）：
  - `GET /api/console/backends` — 查询各后端健康度与受限沙箱校验状态
  - `GET /api/console/capabilities`、`POST /api/console/capabilities` — 查询/热更新全局或会话级后端与能力双态矩阵
  - `POST /api/console/capabilities/invoke/:capId/:action` — 本地操作者直调能力动作

---

## 状态存储与隐私安全

所有运行期数据均集中在 `state/` 目录（不入库）：

| 路径 | 职责 |
| --- | --- |
| `state/windows.json` | 会话近期消息窗口、未读列表与回复游标 |
| `state/agent-tokens.json` | 会话级 Agent 认证令牌与 `epoch` |
| `state/capabilities/wake-presence.json` | `wake-presence` 能力私有状态（唤醒规则、潜水定时、暂停态） |
| `state/sessions.json` | 会话到后端会话/线程 ID 及策略指纹映射 |
| `state/backend-workspaces/` | CLI 后端按会话隔离的沙箱目录（`home/`、`work/`、`tmp/`） |
| `state/archive/`、`state/pool/`、`state/views/`、`state/index/` | 消息归档、长期记忆池、视图与检索索引 |
| `state/identity.json`、`state/member-policy.json` | 身份称呼注册表与成员四开关门禁策略 |
| `state/console-token`、`state/bridge.lock` | 控制台令牌与单实例进程锁 |
| `state/bridge.log`、`state/qq-activity.log`、`state/token-usage.jsonl` | 运行日志、活动记录与 Token 用量账本 |

常用安全维护命令：

```bash
# 收紧 state/ 目录及文件权限（chmod 700 / 600）
npm run harden-acl

# 提交前扫描工作树中的隐私与凭据泄漏
npm run privacy-scan

# 发布前扫描完整 git 历史
npm run privacy-scan:history
```

---

## 测试与开发验证

```bash
# 全量离线审计与回归套件（含能力运行时、多后端沙箱、3150 格 HTTP 鉴权矩阵、工具面契约）
npm run test:audit

# 专项测试
node tests/test-capability-runtime.mjs          # 双态能力、网关鉴权、外部扩展白名单与分片恢复
node tests/test-agent-backends.mjs              # 多 CLI 后端适配器、JSONL 流、超时强杀与 Fail-Closed
node scripts/check-mode-dependencies.mjs        # 模块依赖方向静态检查
node scripts/build-agent-preset-patches.mjs --check  # 预设补丁同步校验
npm run test:console-ui                         # 控制台 UI 契约检查
npm run test:token                              # Token 经济性与模型视图测试
npm run self-test                               # 启动自检
```

---

## 许可证

本项目采用 **[PolyForm-Noncommercial-1.0.0](LICENSE)** 许可证发布，仅供学习研究与非商业用途。
