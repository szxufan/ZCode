# `/` 面板按项目级优先分组

## 目标与范围

输入 `/` 弹出的建议面板分命令、技能、子智能体三个类别，但类别内部按数据源返回顺序混排：项目级（workspace）与全局级（user）条目交错，插件技能数量多且穿插其中，难以快速定位当前项目相关的条目。

本期把每个类别内部按来源拆成带标题的子分组，顺序统一为：**项目级 → 用户全局 → 插件 → 内置**。空分组不渲染；某类别整体为空时保留该类别单分组展示既有 loading / error / empty 状态。

只改展示排序，不改任何解析与执行行为：命令/技能/子智能体的同名覆盖、优先级、展开逻辑均维持现状。`$` 技能 mention 面板与 `@` 面板不在本次范围。

## 分组规则

| 类别     | 子分组（按序）                                   | 条目归组依据                                                                                                                                                                                |
| -------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 命令     | 项目命令 / 用户命令 / 插件命令 / 内置命令        | `ZCodeSlashCommand.scope`（新字段，见协议节）                                                                                                                                               |
| 技能     | 项目技能 / 用户技能 / 插件技能                   | `ZCodeSkillReferenceCatalogEntry.scope`：`workspace → 项目`、`user → 用户`、`plugin → 插件`                                                                                                 |
| 子智能体 | 项目子智能体 / 用户子智能体 / 内置与插件子智能体 | `AgentSummary`：`scope === "workspace" → 项目`；`source === "plugin"`（先于 `scope === "user"` 判定）与其余 `built-in` → 内置与插件（展示合并为同一组）；`scope === "user"` 且非插件 → 用户 |

子智能体的插件与内置条目在分桶阶段合并进同一个 `builtin` 桶：两者共用「内置与插件子智能体」标题，若拆成 `plugin` / `builtin` 两个桶会渲染两个同标题的相邻子分组。`source === "plugin"` 的判定保持在 `scope === "user"` 之前，避免插件子智能体落进用户组。

命令条目的 scope 归一化：

- App 层命令（`/side` 等）固定 `builtin`。
- 客户端目录命令（`ClientCustomCommand`）透传自身 `scope: "project" | "user"`。
- 旧 Agent 广播的命令没有 `scope` 字段时回退：`source === "builtin"` → `builtin`，`custom` → `user`（无法区分项目/用户，宁可归入用户组，不阻断展示）。

## 组内排序

- 有查询词时：沿用 `filterPromptInputSuggestions` 的模糊评分排序，分桶在过滤后进行（稳定分桶保持组内评分序）。查询行为与现状一致。
- 无查询词时：保持数据源顺序（技能为 CLI 侧按名称稳定排序的结果，命令为广播目录序）。

键盘默认选中（`getBestPromptInputSuggestionIndex`）仍是全局评分，不依赖分组展示顺序；摊平导航顺序 = 子分组展示顺序。

## 协议

- `ZCodeSlashCommand`（`packages/shared/src/zcode-task-types-core.ts`）与 v4 `WorkspaceSlashCommand`（`packages/shared/src/zcode-protocol-v4/workspace-config.ts`）新增可选 `scope: "project" | "user" | "plugin" | "builtin"`，运行时校验同步更新（`zcodeSlashCommandSchema` 等）。
- CLI `listProtocolSlashCommands`（`apps/zcode-cli/packages/bootstrap/src/zcode-protocol/slash-commands.ts`）映射时填 `scope`：内置段 `"builtin"`；自定义段按 `CustomCommandMetadata`：`source === "plugin" → "plugin"`，`scope === "project" → "project"`，其余（`user` / `system` / `admin`）→ `"user"`。
- 字段可选：旧 Agent、旧快照缺省不破坏兼容（UI 按 source 回退分组）。
- 已知窗口期风险：`zcodeSlashCommandSchema` 是 strict 校验，「旧桌面 + 新远程 Agent」组合下，新 Agent 快照携带 scope 会被旧桌面的旧 schema 拒绝。桌面与内置 CLI 同仓同版本发布，该组合只在远程 workspace 连接版本领先桌面的 Agent 时出现；v4 topic（非 strict）不受影响。

## 不在本次范围

- `$`（技能 mention）面板、`@` 面板的分组改造。
- CLI 侧同名命令/技能 precedence 调整（分组只影响展示）。
- 子分组折叠、每组的条数上限。

## 验收场景

1. 无查询词打开 `/` 面板：三个类别内的条目按「项目 → 用户 → 插件 → 内置」依次归入带标题的子分组；空分组不出现。
2. 项目里有 `.zcode/skills` 技能且装有插件时：项目技能分组出现在用户技能与插件技能之前。
3. 输入查询词：各组内按匹配度排序，分组结构与顺序不变，仅显示命中的子分组。
4. 某类别无任何条目（如无子智能体）：该类别显示既有空态文案，不出现空子分组。
5. 键盘上下键跨子分组导航顺序与展示顺序一致；默认选中项仍为全局最佳匹配。
6. 旧 Agent（无 `scope` 字段）广播的命令仍正常展示，内置命令归入内置组、自定义命令归入用户组。
7. 选中命令/技能/子智能体后的插入、展开、执行行为与现状一致。

## 验证

执行 `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`，以及：

- 单测：scope 归一化与分桶纯函数、`clientCustomCommandToSlashCommand` scope 透传、CLI `listProtocolSlashCommands` scope 映射。
- E2E：更新 `conversation-session-composer-prefix-routing`，覆盖验收场景 1、2、3、4。
