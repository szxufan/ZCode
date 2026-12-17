# 输入框内展开自定义命令

## 目标与范围

自定义命令本质是一段提示词的展开。过去展开发生在 Agent 进程里：输入框只留下 `/名字` 标签，用户看不到也改不了提示词；远程项目里 Agent 跑在远端，读不到本机 `~/.zcode/commands`，本机配置的命令用不了，只能靠「数据同步」推送。

本期把展开移到客户端：

- 在 `/` 面板选中用户命令时，展开后的提示词直接写进输入框，可编辑后再发送。
- 手打 `/名字 参数` 直接发送时，客户端在发送前展开，会话里仍显示原文。
- 远程项目里，本机的用户命令直接出现在 `/` 面板并可用。

Agent 侧的命令解析保留不动：命令行 TUI、机器人、定时任务、编辑已发送消息的重发仍走原路径。Agent 侧的命令处理本来就只是文本替换（`customCommandPromptResolver` 返回替换后的字符串），这次只给 v4 `sendText` 增加可选的 `displayText` 透传。

```mermaid
sequenceDiagram
    participant Editor as Composer（Lexical）
    participant Catalog as customCommandCatalogStore
    participant Svc as commandsService（本机 Host / workspace Host）
    participant Agent as Agent v4 sendText
    participant Model as Runtime
    Note over Editor,Agent: 面板选中
    Editor->>Catalog: 按 name 查命令正文
    Catalog->>Editor: 正文 + skills
    Editor->>Editor: 用展开文本替换 /xxx 触发词（不发送）
    Note over Editor,Model: 手打并发送
    Editor->>Catalog: 解析首词，命中则展开
    Editor->>Agent: sendText{text: 展开文本, displayText: 原文}
    Agent->>Model: app.sendInput(展开文本, {displayText})
    Model->>Model: 用户消息持久化为 displayText，模型读展开文本
```

## 状态所有者

- **命令事实**：唯一所有者是命令文件，经 `commandsService.list()` 读取。该结果本来就带 `prompt` / `content`（正文），本期额外解析 `skills` 与 `disable-noninteractive` 两个 frontmatter 字段。
- **客户端命令目录**：`customCommandCatalogStore`（Renderer），按 `workspaceIdentity?.trim() || workspacePath` 分桶，是 `commandsService.list()` 的派生缓存，不新增事实来源。
  - 加载时机：SessionPane 进入 workspace 且 RPC 就绪时。
  - 失效时机：设置页对命令的增删改开关成功后；数据同步推送「命令」分类后，由 SessionPane 的加载 effect 重新拉取。
  - 新鲜度：命令文件经常在应用外新建或修改，而展开会把正文写进输入框，用旧正文就是错的。`/` 面板打开时、手打了 Agent 目录和客户端目录里都没有的命令时，按需重读；距上次读取完成不足 5 秒不重复。内置命令与插件命令在 Agent 目录里，不会触发重读。
  - 切换 workspace 后，旧 key 的迟到结果直接丢弃。
- **Agent 广播目录**：`zcodeSessionStore.slashCommands` 不变，仍是内置命令与插件命令的所有者。
- **合并**：只在 `useSlashCommands` 读取时合并，不回写任一 store。
- **展开函数**：唯一实现在 `packages/shared`（`zcode-slash-command-help.ts`）。CLI 的 `@zcode/contracts` 与 bootstrap 改为引用 shared，原导出名不变。

## 行为契约

### 目录

- `/` 面板「命令」分组 = Agent 广播目录 + 客户端用户命令目录，同名时客户端条目覆盖。
- 客户端目录只收 `source: "user"` 的命令。插件命令维持 Agent 展开：插件变量和插件技能在别的机器上无解。
- 来源与优先级：项目级（当前 workspace 所在主机）> 本机用户级（本机 Host）> 远端用户级（远程 workspace 主机）。本地 workspace 只查一次。
- 以下条目不进目录：
  - `enabled === false`；
  - 保留名：内置命令名与别名，加 `plan`、`compress`；
  - 与 App 本地命令（`/side`、`/btw`、`/reload`）同名；
  - `disable-noninteractive: true`。

### 面板选中

- 用展开文本替换 `/xxx` 触发词，保持焦点，光标停在文末，不发送。
- 展开文本 = `skills` 提示行 + 正文，其中 `!` 命令块按现有规则改写成给模型的 Bash 说明。不带头部的 `Run custom command` 与 `Command source` 两行。
- `$ARGUMENTS`、`$1` 等占位符原样保留，由用户自己改。
- 这次写入打 `PROGRAMMATIC_UPDATE_TAG`：输入卡顿统计与 mention 同步不把它当成用户输入。
- 正文常以 `$ARGUMENTS`、`@xxx`、`/xxx` 结尾，写入后光标紧跟其后。在该文本节点被修改之前，slash 与 mention 两个候选面板都不把光标前的触发符当成新的查询：focus、点击等只改选区的更新不会重新打开面板；用户修改这段文本后恢复正常的触发行为。
- 目录里查不到或读取失败时，退回现有行为：插入 `/名字` 标签，由 Agent 展开。

### 手打发送

- 正文匹配 `^/名字( 参数)?$` 且名字在客户端目录里时，发送前替换为展开文本，并在 `sendText` 里附带 `displayText` = 原文。
- 这条路径按现有规则用参数替换占位符；正文没有占位符且带参数时，在末尾追加 `User arguments:`，与 Agent 侧一致。
- 内置命令、App 命令、不在目录里的名字（含插件命令、父目录命令）走现有逻辑。
- Agent 收到 `displayText` 且与正文不同时，用它作为 `displayInput`；输入历史（上下方向键回溯）同样记录原文，不写入展开后的正文。

### 协议

- v4 `sendText` 载荷新增可选 `displayText: string`。
- 链路：`session-flow.ts` 的 `sendText` → `startPromptTurn`（`StartPromptTurnParamsBase.displayText`）→ `app.sendInput`（`SendInputOptions.displayText`）→ `input-facade.ts`。

## 不在本次范围

- 插件命令、父目录命令的客户端展开。
- 编辑已发送消息后的重发路径。
- 排队中的命令项显示原文：Agent 忙时排队项显示展开后的文本。
- 机器人、定时任务的客户端展开。
- `git:commit` 与 `/git/commit` 命名的统一。

## 验收场景

1. 本地项目，`/` 面板选中用户命令：输入框出现命令正文（可编辑），不发送；改一个词后发送，模型请求含改后的文本，不含 `/名字`。
2. 手打 `/名字 参数` 回车：模型请求里 `$ARGUMENTS` 被替换为参数，会话气泡显示 `/名字 参数`。
3. 远程 workspace，本机 `~/.zcode/commands` 有命令而远端没有：`/` 面板出现该命令，选中后展开，发送后模型请求含展开文本。
4. Agent 忙时手打 `/名字 参数`：排队发送，模型收到展开文本。
5. 内置命令（`/goal`、`/compact`、`/init`）、App 命令（`/plan`、`/side`）、插件命令的行为不变；名为 `goal` 的用户命令不出现也不展开。
6. 设置页新建、修改、禁用命令后，`/` 面板随之变化。
7. 应用打开期间在文件系统里新建或修改命令文件：再次打开 `/` 面板，新命令出现，选中后展开的是修改后的正文。

## 验证

执行 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`，以及：

- 单测：shared 展开函数、UI 目录构建与手打解析、目录 store 的加载/新鲜度/迟到结果、services frontmatter 解析；CLI 既有 `custom-commands.test.ts` 与 `cli.unit.test.ts` 确认搬迁后行为不变。
- E2E：`conversation-session-custom-command-inline-expansion`（manual-review/pending），覆盖验收场景 1、2、4、5、7；远程场景 3 依赖远程 harness，单独标注。
- 回跑受影响的既有用例：`conversation-session-composer-prefix-routing`、`conversation-session-v4-composer-toolbar`、`conversation-session-custom-command-shell-handoff`、`conversation-session-remote-data-sync-command-push`。
