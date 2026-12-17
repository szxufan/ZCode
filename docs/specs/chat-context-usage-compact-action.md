# 上下文容量面板「压缩」按钮

## 目标与范围

在输入框工具栏上下文圆环打开的「上下文容量」面板中提供手动触发上下文压缩的按钮。点击等价于在输入框提交 `/compact`：复用既有 v4 `compact` 命令，不新增协议、CLI 或服务改动。

本功能补全的是一条已存在但悬空的接线：`SessionPane.handleSendCompressionCommand` → `ConversationComposer` → `V4ComposerToolbar` → `ChatContextUsage` 的 `onSendCompressionCommand` / `compressionDisabled` props 早已声明并传入，但 `ChatContextUsage` 从未渲染按钮本体。文案沿用既有 `chat.contextUsage.compress` / `chat.contextUsage.compressDescription`，不新增 i18n key。

```mermaid
sequenceDiagram
    participant U as 用户
    participant Panel as ChatContextUsage（上下文容量面板）
    participant Pane as SessionPane
    participant CLI as CLI CommandInbox
    U->>Panel: hover/点按圆环打开面板，点击「压缩」
    Panel->>Panel: 关闭 hover 面板
    Panel->>Pane: onSendCompressionCommand("/compact")
    Pane->>Pane: createSubmissionFromComposer() 捕获 Composer 模型选择
    Pane->>CLI: dispatchCommand("compact", { modelSelection })
    CLI-->>Pane: ACK（accepted / rejected: compactOperationLock）
    Note over CLI: idle 立即执行；running / held 入 FIFO
    CLI-->>Panel: projection：timeline marker(manual)、queue item、availability.compact
```

## 状态所有者

- 压缩是否可执行：唯一所有者是 CLI 投影的 `snapshot.availability.compact`（`packages/shared/src/zcode-protocol-v4/snapshot.ts`）。按钮的可见/禁用只读该字段，UI 不从 phase、activeWorks 或本地 marker 自行推导第二份状态。
- 压缩请求的模型选择：由 `SessionPane` 在点击瞬间通过 Composer builder 捕获；没有有效选择时不发空命令。
- 面板开关：`ChatContextUsage` 的 renderer-local 状态，不属于会话事实，不进入投影。

## 行为契约

- 位置与外观：「上下文容量」进度条下方，`Button variant="ghost" size="xs"`；图标与编辑器 `/compact` 命令标签一致（Lucide `ScrollText`），文案 `chat.contextUsage.compress`。hover 提示默认为 `chat.contextUsage.compressDescription`（`{command}` = `/compact`）。
- 可见性：同时满足「提供了 `onSendCompressionCommand`」「usage 可渲染」「`availability.compact` 存在且不是 `idleCannotCompact`」才渲染按钮。新草稿（draft，没有可压缩上下文）、无快照或未提供 handler 时不渲染。
- 可点击性：

| `availability.compact`                   | `compressionDisabled` | 按钮                                       |
| ---------------------------------------- | --------------------- | ------------------------------------------ |
| `allowed: true`                          | false                 | 可点击                                     |
| `allowed: true`                          | true                  | 禁用，提示保持默认                         |
| `allowed: false`, `compactOperationLock` | 任意                  | 禁用，提示 `chat.compact.duplicateBlocked` |
| `allowed: false`, 其他/未知 reasonCode   | 任意                  | 禁用（fail-closed），提示保持默认          |
| `allowed: false`, `idleCannotCompact`    | 任意                  | 不渲染                                     |

- 点击：先关闭面板（与 Coding Plan「更多」入口一致，避免浮层遮挡时间线 marker），再调用 `onSendCompressionCommand(getContextCompressionCommand(provider))`。禁用态点击不派发。
- 派发后的反馈全部复用输入框 `/compact` 的既有路径：运行中或暂停队列 → toast「已加入队列」；CLI 侧重复 → toast「已有压缩任务正在运行或排队」；时间线出现 manual compact marker。`/compact` 不产生用户消息行，输入框草稿不受影响。
- `desktop-continuous` 与 `web-remote-replayable`：手机端点按圆环打开面板后按钮可点，命令走同一派发路径，不改变投递语义。

## 验收场景

1. 已有会话空闲 → 打开面板点击「压缩」→ 面板关闭，时间线出现 manual compact marker 并到 success；输入框保持为空，没有 `/compact` 用户行。
2. 会话运行中点击 → toast「已加入队列」，队列出现 compact 项，不打断当前轮。
3. 压缩进行中打开面板 → 按钮禁用，hover 提示「已有压缩任务正在运行或排队」。
4. 新草稿（draft）打开面板 → 不显示按钮。
5. Composer 禁用或 runtime 未就绪 → 按钮禁用，点击不派发。
6. zh-CN / en-US 下按钮与提示文案正确，面板宽度不溢出。

## 验证

执行 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。单测 `packages/ui/test/chatContextUsageCompactAction.test.ts`（`unit` 工程）覆盖状态表每一行与点击派发。Electron pending E2E `conversation-session/context/manual-review/pending/conversation-session-compact-panel-button.test.ts` 覆盖场景 1；人工验收与正式 promotion 另行进行，不宣称已进入 Docker/CI suite。

验证记录（2026-12-17，Windows）：

- 单测 19 项通过；`pnpm typecheck`、`pnpm lint`（0 errors；531 条存量 warning，改动文件无新增 Hooks 诊断）、`pnpm architecture:check --changed`（0 违规）通过。
- Electron pending E2E 以 case-local replay 运行两次通过（`desktop-e2e-20261217140620308-p23788-02952e1ed9ae725e`、`desktop-e2e-20261217141109267-p16028-cbec04ea1084022e`，本地忽略产物不入库）：点击按钮后 `compact` 命令 ACK 为 accepted，manual marker 到 success，输入框保持为空且没有 `/compact` 用户行；第二次运行附面板截图（zh-CN、深色主题）。
- 未验证：浅色主题与 en-US 的视觉呈现（文案由单测覆盖）、真实手机远控点按；场景 2、3 未单独写 E2E，由输入框 `/compact` 的既有用例与共享派发路径承接。
