# Preview Pane

## 目标

右侧 Preview Pane 用于在 side pane tab 中预览工具调用、文件链接和工作区文件。它只负责展示，不直接解析业务语义；预览数据由 `packages/ui/src/lib/codeViewer.ts` 和调用方构造成 `CodeViewerSource` 后传入。

## 支持的预览类型

- `file`：按路径读取真实文件内容；不超过 `512KB` 的文本文件一次完整读取，超过上限时只显示文件前部分并在顶栏提示（规则见「通用渲染规则」）；二进制文件按文件类型分派专门的预览适配（当前为图片、媒体、PDF、PPTX），未适配的类型仍显示不可预览提示
- `text`：直接渲染内存中的文本内容，按 `language` 使用代码高亮
- `patch`：渲染 unified diff / patch，保留增删行语义
- `image`：读取媒体预览并显示图片；当前识别 `apng`、`avif`、`bmp`、`gif`、`ico`、`jpeg`、`jpg`、`png`、`svg`、`webp`
- `media`：使用原生 `video` / `audio` 控件预览 MP4、MOV、WebM、M4V、MP3、WAV、M4A、OGG、Opus、FLAC 和 WEBA；Desktop 本地文件通过授权 `zcode-media://` URL，Desktop SSH/WSL/Docker 文件通过 Host loopback HTTP Range Proxy，手机 `/remote` 仅使用 workspace-scoped 小文件 inline 读取
- `pdf`：渲染 PDF 只读预览；当前识别 `pdf`，只提供预览能力，不提供编辑能力。所有入口统一创建 `file` source，由 PreviewPane 的 `resolvePreviewPanePdfSource` 惰性升级为 `pdf`（与 image 的升级模式一致），保证 tab key 全部走 `file:{path}` 去重。数据加载走 `fileService` 的分段读取（`stat` 拿 size；小于 `2MB` 循环 `readFileRange` 拉全量，超过则交给 pdf.js range 按需分段加载），无整档大小上限；旧远端（`stat` 不返回 `size`）回退整档 base64 的 `readMediaPreview` 旧通道，保留其 8MB 上限
- `office`：以只读模式预览 `.xlsx`、`.xlsm`、`.xls`、`.docx` 和 `.doc`；Excel 以 `.xlsx` 为完整支持路径，`.xlsm` / `.xls` 仅展示渲染库能够解析的数据，`.docx` / `.doc` 统一交给 Word 渲染器。`.xlsx` 在插件面板可用时优先分流到内置 `spreadsheets` 查看面板，Preview Pane 只承接 `.xlsm` / `.xls` 与回退路径，分流规则见 [office-file-preview](office-file-preview.md) 的入口路由章节
- `pptx`：渲染 PPTX 只读预览；当前识别 `.pptx`，以左侧垂直缩略图列表和右侧单页预览展示，底部工具栏提供翻页、页码跳转和缩放。所有入口仍创建 `file` source，由 PreviewPane 惰性升级为 `pptx`，保证 tab key 继续走 `file:{path}` 去重。第一期只实现 `PresentationPreviewEngine`，编辑、导出、写回仅保留分层接口。新 Host 使用 `64MB` 上限；旧远端缺少 `stat.size/readFileRange` 时保留 `8MB` base64 兼容上限，并显示独立的本地化提示而不是误报 `64MB` 或透出远端路径。详见 `docs/ui/pptx-preview.md`

## 读取来源

PreviewPane 的文件读取经一个「读取来源」接口 `PreviewPaneReadSource`（`packages/ui/src/PreviewPane.tsx`），
覆盖它用到的 `stat`、`readTextFile`、`readFileRange`、`readMediaPreview`、`readBinaryPreview` 与
媒体播放地址 `mediaPreviewService.prepare`。

```text
readSource 缺省 ──> 当前 workspace 的 fileService / mediaPreviewService（工作区文件、远程工作区，行为不变）
readSource 注入 ──> 调用方的实现（附件预览：attachment/read、输入框 Blob、本机路径）
```

- 注入的来源按只读快照处理：不显示文件动作（Open 下拉），视图菜单（Markdown 预览/源码、SVG、
  自动换行）收进「更多」按钮；不能加代码评论；不监听文件变化（范围见「文件变更自动刷新」）。
- `defaultMarkdownViewMode` 指定 Markdown 打开时的默认视图，缺省 `preview`；附件预览传 `code`。
- 注入来源需保持引用稳定，变化即重新读取。
- 只有文件名、没有目录的路径不显示根目录，面包屑只显示文件名。

附件预览的读取来源见 [chat-file-attachments](chat-file-attachments.md)「附件预览落点」。

## 文件变更自动刷新

在 Preview Pane 标签页中打开的文件必须跟随磁盘内容：Agent、外部编辑器或面板内编辑保存改写文件后，
预览自动更新，不需要重新点击文件。监听复用 workspace Host 已有的
`fileWatcherService.watch / onDynamicChange`，由 `packages/ui/src/hooks/usePreviewFileWatch.ts` 收口；
不新增服务、协议或 RPC，也不引入轮询。PPTX 的重载规则见 [pptx-preview](pptx-preview.md)。

```mermaid
sequenceDiagram
  participant FS as 磁盘（Agent / 外部编辑器 / 面板内保存）
  participant W as fileWatcherService（workspace Host）
  participant H as usePreviewFileWatch
  participant L as PreviewPane 读取 effect
  H->>W: watch(文件所在目录)
  W-->>H: watcher id → ready
  L->>W: 首次读取（先监听后读）
  FS-->>W: 变更事件（150ms 防抖）
  W-->>H: onDynamicChange(event)
  H->>H: changedPath 命中或缺失 → reloadGeneration + 1
  H-->>L: reloadGeneration 变化
  L->>W: 重读
  L->>L: 文本 / 图片替换内容并恢复 scrollTop；PDF / Office / PPTX 重建
```

- **监听范围**：从磁盘读取的文件源，即 `file`，以及直接传入的 `pptx`、`pdf`、`image` 类型。
  `file` 里的音视频除外。监听对象是文件所在目录（非递归），兼容「临时文件 + 原子 rename」的保存方式。
- **不监听**：
  - 注入的读取来源（附件预览、输入框 Blob、本机路径快照）按只读快照处理；
  - `code-review` 固定的是评审时的内容，跟随磁盘会让评论行号失去意义；
  - 音视频（`media`，以及路径为音视频的 `file`）播放中途重新准备播放地址会打断播放；
  - `text`、`patch`、`multi-file-diff`、`agent-turn-review`、`repository-review` 的内容在内存里，不对应磁盘文件。
- **状态所有者**：`ready` 与 `reloadGeneration` 是 `usePreviewFileWatch` 的局部状态；文件内容仍只存在于
  `PreviewPane` 的组件 state。预览刷新是 renderer-local 投影，不进入 store、task/session snapshot、
  desktop continuous 或 web remote replayable 消息流。
- **首次读取**：watcher 注册完成（`ready`）后才开始读取，避免订阅建立前的保存事件让预览长期停在旧版本。
  不监听的来源恒为 `ready`。
- **目标过滤**：`FileWatchEvent.changedPath` 可选；明确为其它文件时忽略，缺失（旧 Host、平台未返回文件名、
  同一防抖窗口含多个路径）时保守重读。
- **并发**：watcher 事件只增加 `reloadGeneration`；被清理的 effect 不再提交内容、错误或 loading 状态。
- **刷新表现**：
  - 文本、Markdown 与 SVG 源码、图片静默刷新：新内容读完才替换旧内容，不出现加载态。
  - 代码视图保留滚动容器的像素位置，不按行对齐；文件变短时按新的可滚动范围钳位。内容在 Shadow DOM 里
    异步渲染，恢复按帧重试，上限与文件链接定位一致（45 帧）。Markdown 渲染预览的滚动容器不重建，
    位置由浏览器保留；SVG 渲染预览与图片没有滚动。
  - PDF、Office 与 PPTX 沿用重新加载：清空当前内容并进入加载态，读完后重建，回到各自的初始视图。
  - 文件链接的行号定位不因刷新重复执行（见「带行号的文件链接」）；尚未执行的定位请求仍由 CodeViewer
    执行，此时不做滚动恢复。
- **失败与恢复**：重读失败（含文件被删除）时清空内容并显示既有的读取错误文案，文件缺失为
  `codeViewer.fileMissing`。目录 watcher 保留，文件重新出现后自动恢复，从文件开头显示。
- **与编辑会话的关系**：只读快照始终由面板级监听跟随磁盘，退出编辑态后显示的就是最新磁盘内容。
  Monaco 编辑会话（`PreviewPaneTextEditor`，见
  [file-preview-inline-editing](../file-preview-inline-editing.md)）不改：它用自己的目录监听做冲突判定，
  不读取面板的只读快照。编辑期间同一目录存在两个非递归 watcher，退出编辑时释放编辑器那一个。
- **生命周期**：每个打开的文件标签一个 watcher，标签关闭（组件卸载）即 `unwatch`。`source` 对象引用变化
  （重新点击同一路径）或 `fileWatcherService` 实例变化（远程重连、Host 替换）时释放旧 watcher 再注册；
  只是 `source` 引用变化时保留 `ready` 与 `reloadGeneration`，读取方不会把重新点击当成一次磁盘变更。
  侧栏标签页常驻挂载，后台标签同样监听并重读，只是不渲染重内容。
- **本地 / 远程**：继续通过 `useWorkspaceServices(workspacePath, remoteSessionId, workspaceIdentity)` 选择
  已有 Host 的 watcher 与 file service，不读取本机同路径文件。
- **已知边界**：监听目录本身被删除或替换时，Host 关闭该 watcher，协议没有关闭通知，预览不会自动恢复；
  重新点击文件会重新注册。已添加的代码评论按行号锚定，刷新后不随内容对齐（与重新打开文件一致）；
  正在填写的评论草稿不受刷新影响。

### 验收场景

| 场景 | 操作 | 预期 |
| --- | --- | --- |
| 文本修改 | 打开文本文件后，在外部改写首行并追加行 | 不点击 UI，预览显示新首行与新行数，中途没有加载态 |
| 滚动位置 | 滚到中部后只在文件末尾追加内容 | 新末行出现后滚动位置保持不变（误差不超过 2px） |
| 删除与恢复 | 删除已打开的文件，再重新写入 | 先显示文件缺失文案且没有代码行，重建后自动回显 |
| 图片覆盖 | 打开图片后用另一尺寸的图片覆盖 | 预览显示新图片（`naturalWidth` 随之变化） |
| Markdown | 滚到中部后覆盖 `.md` 的标题（正文不变） | 渲染预览显示新标题，滚动位置保持不变 |
| PDF | 打开 1 页 PDF 后覆盖为 2 页 | 预览重新加载，工具栏页数从 1 变为 2 |
| Office / PPTX | 覆盖已打开的文档 | 进入加载态后显示新内容，回到初始视图 |
| 同目录其它文件 | 修改同目录的另一个文件（事件带 `changedPath`） | 不重读 |
| 编辑会话退出 | 面板内编辑、保存、退出编辑 | 只读视图显示保存后的内容 |
| 编辑中外部修改 | 编辑期间 Agent 改写同一文件 | 冲突提示与 [file-preview-inline-editing](../file-preview-inline-editing.md) 一致 |
| 附件与代码评审 | 打开附件预览或代码评审后改写磁盘文件 | 预览不变 |
| 后台标签 | 文件标签处于后台时改写文件 | 切回后显示新内容 |
| 远程工作区 | 改写 SSH / WSL / Docker 工作区里的已打开文件 | 经远端 Host 的 watcher 重读，不读取本机同路径文件 |
| 关闭标签 | 关闭文件标签后改写文件 | 不再触发读取，Host watcher 数量回落 |

候选 E2E `packages/desktop/test/e2e/workspace/files/manual-review/pending/workspace-file-preview-auto-refresh.test.ts`
覆盖文本修改、滚动位置、删除与恢复、图片覆盖、Markdown、PDF、编辑会话退出、编辑中外部修改；
其余场景（Office / PPTX 重载、附件与代码评审、后台标签、远程工作区、关闭标签）靠运行时验收。

## 文件与文本渲染规则

### 原生媒体控件主题

- `video[controls]` / `audio[controls]` 统一跟随应用已有的 `.dark` 主题类设置 `color-scheme`：浅色为 `light`，深色为 `dark`。沿用 `applyTheme` 对 Zai、旧版偏好和 System 的解析，不单独读取系统偏好。
- 规则由 UI 公共样式入口加载，覆盖 Preview Pane、聊天附件弹窗、共享媒体预览及云端媒体 Hero；无 `controls` 的缩略图不在范围内。
- 样式定义在 `packages/ui/src/nativeMediaControls.css`，由 `packages/ui/src/styles.css` 导入；主题解析仍由 `packages/ui/src/useTheme.ts` 的 `applyTheme` 负责。
- 桌面和手机 Web 共用样式。只改变浏览器原生菜单及控件的外观，保留播放、速度选择、媒体加载及远控数据路径。
- macOS 视频菜单本地化依赖打包时保留 `en.lproj` / `zh_CN.lproj`；主题样式不能替代语言包修复。
- 验证要求：单测读取实际媒体样式，覆盖深浅主题与 System、Desktop/Web 表面及无控件缩略图；真实 Electron 验证中英文溢出菜单和速度子菜单，并在桌面/窄屏下检查明暗主题切换。

### 通用渲染规则

- `.md` / `.markdown` 文件和 markdown 文本 source 默认进入预览模式，可在更多菜单切换到源码
- `.svg` 文件和带 `.svg` path 的文本 source 默认进入 SVG 预览，可切换到代码；切到代码模式后可继续使用自动换行开关
- 图片预览使用 4px 马赛克背景，内容区保留 `p-10`；位图默认按自然尺寸显示，文件名带 `@2x`、`@3x`、`@1.5x` 等倍率时，会按倍率折算为对应 CSS 展示尺寸，并继续受容器最大宽高约束；SVG 作为矢量图按容器 `contain` 适配，不参与位图倍率折算
- Office 文件通过 workspace-scoped `fileService` 读取完整二进制内容，跨 RPC 传输上限为 25 MB；渲染器和 WASM 资产按文件类型懒加载，避免增加普通文本、图片预览的首屏负担
- Excel 预览使用当前 Zai Light / Dark 主题；DOCX 页面保持白纸语义，桌面端与手机 Web 均可在预览容器内滚动访问完整内容
- 普通代码文件使用基于 Shiki tokens 的语法高亮，更多菜单提供自动换行开关
- 代码源码渲染为逐行结构：每行包含不可选中的 `line` 行号区和可选中的 `code` 内容区
- 横向滚动时 `line` 行号区保持 sticky 固定；开启自动换行后，仅 `code` 内容区参与换行
- 普通文本/代码文件以 `512KB` 为预览上限：始终从 offset 0 一次读取最多 `512KB`，作为单个文档渲染，保证 UTF-8 解码、行号和滚动上下文连续。UI 常量 `FILE_VIEWER_MAX_TEXT_BYTES` 与 service 的 `MAX_TEXT_READ_BYTES` 必须一致（service 对本地和远程 Source Server 都按它硬截断）
  - 不超过 `512KB`：完整显示，顶栏没有提示
  - 超过 `512KB`（部分显示）：只显示前 `512KB` 中最后一个换行符（含）之前的完整行，行号从 1 连续，结尾不出现半行或被截断的多字节字符（U+FFFD）；正文区不显示整页过大提示。顶栏在「打开」按钮左边显示警告色（`text-warning`）短提示「只显示前 512 KB」，悬停显示完整说明（文件较大，只显示前部分，可用「打开」查看完整内容）。窄面板下提示先省略（truncate），不挤掉「打开」按钮和面包屑末段：面包屑最小宽度保留末段文件名（上限为顶栏一半），用户没有主动往左滚时，面包屑变窄后仍贴住最右侧
  - 部分显示时，正文滚动容器内容的最后面有一条警告横条，滚到底才看到：`bg-warning/30`、圆角，左边 `TriangleAlertIcon`（`text-warning`），中间文案「文件超过预览上限，请使用其他工具打开」，右边小号「打开」按钮。代码视图里横条接在最后一行代码之后，不是代码行：不占行号，不参与行选择、行评论和行号跳转；横向滚动时横条贴住可视区左侧。Markdown 渲染预览里横条接在渲染内容之后。显示条件与顶栏提示相同（SVG 渲染预览模式被整页提示挡住时没有横条）
  - 横条「打开」与顶栏「打开」主按钮执行同一个动作（`OpenSplitButton` 的主按钮 handler，经 `onPrimaryActionChange` 交给预览内容区；不另写打开逻辑）。顶栏没有渲染「打开」按钮，或按钮不可用（例如手机远控、Web 端、只读外部来源）时，横条只显示文字，不显示按钮
  - 前 `512KB` 内没有换行符（单行巨型文件）：无法在完整行处截断，仍显示整页本地化过大提示，引导用户用其他编辑器打开
  - 超过 `512KB` 的 `.svg`：部分显示只用于代码视图。默认的 SVG 渲染预览模式不渲染前部分（截断的 XML 无法解析，只会显示破图），仍显示整页本地化过大提示，顶栏不显示部分显示提示，也没有底部警告横条；用户切到代码视图后按上面的部分显示规则展示前部分，并显示顶栏提示和底部横条。Markdown 渲染预览拿到的是完整行，可以直接渲染前部分
  - 部分显示时，文件链接的行号超出显示部分按现有规则处理：起始行超出的段丢弃，结束行截到最后一行；Preview Pane 没有写回入口
  - 不做加载全部、虚拟滚动或分段加载
- `512KB` 上限只约束普通文本/代码预览；PDF、PPTX 和 Office 文件继续使用各自的二进制读取、大小限制和渲染链路
- `.pdf` 文件进入 PDF 只读预览，按页渲染并支持滚动浏览；不提供源码视图切换，当前版本不提供编辑、批注能力
- Word、Excel、PPTX 与 PDF 文档预览的通用顶部标题栏下方必须展示 `border-border` 横向分隔线；普通代码、图片、Markdown 等预览保持原有无分隔线标题栏。
- `.pptx` 文件进入 PPTX 只读预览，主区域只挂载选中页；不提供源码视图、内置编辑、导出或保存能力，
  但顶栏保留与 XLSX、DOCX 相同的通用“在外部编辑器打开”按钮，该操作不属于 Preview Pane 内部编辑或写回

## 路径处理

- Preview Pane 在入口处会规范化 `CodeViewerSource`，将本地路径中的 URI 转义还原，例如 `Auto%20Snake` 会显示并读取为 `Auto Snake`
- side pane 生成 tab key 前也会执行同样的规范化，避免同一个文件因为 `%20` 和空格两种写法被打开成两个 tab
- 路径只在文件读写、打开编辑器等路径语义中使用；workspace 隔离仍遵守 `workspaceIdentity?.trim() || workspacePath`

## 带行号的文件链接

聊天消息正文里的本地文件链接可以带行号、行号区间或多段。点击后在 Preview Pane 打开文件，定位并高亮这些行。

写法：

- 单行，三种写法效果相同：`a.ts:42`、`a.ts#L42`、`a.ts:42:5`。列号只解析，不用于定位。
- 连续区间，三种写法效果相同：`a.ts:30-35`、`a.ts#L30-L35`、`a.ts#L30-35`。第 30～35 行整段高亮。
- 多段：`a.ts:30,40`、`a.ts:30-35,40-42`，段之间用英文逗号分隔，每段是单行或区间。所有段都高亮，定位到第一段。`#L` 写法不支持多段。
- 行号后缀只在路径末尾、且整体由数字、`-`、`,` 组成时才按行号解析；Windows 盘符（`C:/a.ts`）和其他含冒号的文件名照旧按路径处理。

校验与截断（按文件实际行数，在预览侧完成）：

- 结束行小于起始行（如 `:35-30`）：按单行起始行处理，只高亮第 35 行，不交换。
- 结束行超出文件末尾：截到最后一行。例如 150 行的文件，`:140-999` 高亮第 140～150 行。
- 起始行小于 1 或超出文件行数：该段丢弃。所有段都无效时，从文件开头显示，不高亮，不显示错误。

定位规则：

- 定位跨度：从第一段的起始行，到各有效段中最大的结束行。
- 跨度高度不超过滚动容器可视区时，整个跨度居中；超过可视区时，起始行置顶。单行是跨度只有一行的情况，所以单行照旧居中。
- 只改文件链接的定位。代码评审（`code-review` 源）照旧把起始行居中，不受这条规则影响。

高亮规则：

- 第一段用 CodeViewer 的选中行样式（`@pierre/diffs` 的 `selectedLines`，只支持一个连续区间）。
- 其余段随 `unsafeCSS` 注入与选中行相同的样式变量，按 `data-line` / `data-column-number` 点名行。代码底色、行号底色和行号文字色都与第一段一致，深浅主题跟随 `@pierre/diffs` 的 `light-dark()`。
- 用户在预览里拖选新行（开始写评论）时，选中样式让给评论草稿，其余段的注入高亮也一起撤掉，避免只剩部分段高亮。
- 其余段的注入高亮最多覆盖 2000 行（按链接里的段顺序累计，去重后计数）。超出上限的行不注入额外高亮，仍参与定位跨度；第一段的原生选中样式不受上限影响。代码行和行号各合并成一条 `:is(...)` 规则（两者的选中变量不同），只在行号段内容变化时重新生成。

一次点击只定位一次：

- 每次点击链接定位一次。CodeViewer 定位成功后回报这次的 `focusRequestId`，侧边面板状态把它记在该预览 tab 上（`appliedFocusRequestId`），之后这个请求不再触发滚动。
- 之后 CodeViewer 重新挂载（切换预览 tab 再切回、侧边面板折叠再展开、窗口 resize）或文件内容刷新，预览都不再自动滚到链接行，保留用户当前位置或预览原有的滚动恢复逻辑。高亮跟随 `lineRanges` 保留，与是否已定位无关。
- 再次点击链接会生成新的 `focusRequestId`，与 tab 上已记录的不同，所以仍会重新定位；同一个行号再点一次也会重新定位。
- 已定位标记只存在侧边面板的内存状态里（与 tab 同生命周期），不落盘，重启后不会重放定位。它记在 tab 上而不是改写 tab 的 source：改写 source 会让预览重新读取文件、重置 Markdown/SVG 视图模式。
- Markdown、SVG 处于渲染预览模式时 CodeViewer 不渲染，请求保持未执行；用户切到代码视图时才定位这一次。
- 代码评审（`code-review` 源）不走这套标记，行为不变。

其他：

- 同一文件的预览 tab 已打开时，再点同一文件的另一个行号链接，复用该 tab，并重新定位和高亮。再点同一个链接，也重新定位一次。
- 不带行号的链接照旧从文件开头显示，不高亮任何行。
- 只对代码视图生效。Markdown、SVG 等处于渲染预览模式时不定位；图片、PDF、Office 等非文本预览忽略行号。
- 数据链路（唯一来源是 `lineRanges`）：`resolveMarkdownFileLink` 解析出 `lineRanges`（原样保留写法里的起止行；`lineNumber` 是首段起始行，供只关心单行的调用方使用）→ `MessageFileLinkTarget.lineRanges` → `buildFileLinkLineFocus` 丢弃起始行小于 1 的段、把结束行小于起始行的段改成单行，生成 `FileCodeViewerSource.lineRanges` 和每次点击新生成的 `focusRequestId` → `previewPaneContent` 按文件行数截断、丢弃无效段，给 `CodeViewer` 传 `focusedLineRanges`（高亮）和尚未执行过的 `focusRequestId`（定位）。`focusRequestId` 每次点击都不同，所以 tab 复用时也会触发重新定位；执行过的请求由 tab 上的 `appliedFocusRequestId` 过滤掉；不用定时器。
- 消息渲染前会把文件链接 href 规整一次（`formatMarkdownFileLinkTargetHref`），区间和多段统一改写成冒号写法（`#L30-L35` → `:30-35`），不丢段。
- 范围外：工具卡片（Read、Edit 等）打开预览时的定位，外部编辑器跳行。

## 面包屑行为

- 顶部面包屑优先按当前 workspace 展示为 `workspace -> 目录 -> 文件`
- 长路径使用横向滚动，不压缩文件名区域
- 初次打开或切换 source 后，面包屑默认滚到最右侧，优先展示末尾目录和文件名
- 只有存在可滚动内容时才显示边缘 mask；位于左侧、中间、右侧时分别显示右侧、双侧、左侧渐隐

## 相关文件

- `packages/ui/src/PreviewPane.tsx`：pane 壳、面包屑、视图切换和文件读取生命周期
- `packages/ui/src/hooks/usePreviewFileWatch.ts`：已打开文件所在目录的 watcher 订阅，以 `ready` 与 `reloadGeneration` 驱动各读取 effect 重读
- `packages/ui/src/components/ui/code-viewer.tsx`：通用 `CodeViewer` Shiki 代码查看组件，负责逐行渲染、sticky 行号和换行策略；side pane 和后续 markdown 代码块复用同一入口
- `packages/ui/src/components/ui/pdf-viewer.tsx`：通用 `PdfViewer` PDF 只读预览组件，负责按页渲染与滚动浏览；由 preview pane 的 `pdf` source 分派使用，不承担编辑能力，详见 `docs/ui/pdf-viewer.md`
- `packages/ui/src/previewPanePdfContent.tsx`：pdf 正文薄包装，懒加载 `PdfViewer`（react-pdf 体积较大，只在首次打开 PDF 预览时进入 bundle）
- `packages/ui/src/previewPanePptxContent.tsx`：pptx 正文薄包装，懒加载 PPTX 预览组件和 `@aiden0z/pptx-renderer`
- `packages/ui/src/lib/shikiHighlighter.ts`：通用 Shiki 高亮缓存与异步 token 化入口，避免 `components/ui` 依赖 `ai-elements` 的实现细节
- `packages/ui/src/previewPaneContent.tsx`：按 `CodeViewerSource` 类型分派正文渲染
- `packages/ui/src/previewPaneOfficeContent.tsx`：Office 二进制解码、懒加载和统一错误边界
- `packages/ui/src/previewPaneOfficeXlsxContent.tsx`：Excel 只读渲染与主题适配
- `packages/ui/src/previewPaneOfficeDocxContent.tsx`：DOCX 解析、白纸主题和响应式容器
- `packages/ui/src/lib/officeFilePreview.ts`：Office 扩展名识别和 base64 解码
- `packages/ui/src/lib/codeViewer.ts`：预览 source 类型、工具调用预览提取、语言和图片类型识别
- `packages/ui/src/lib/codeViewerSource.ts`：Code Viewer source 路径规范化
- `packages/ui/src/lib/workspaceSidePane.ts`：Code Viewer tab key 生成与复用
- `packages/ui/src/plugin-ui/officeViewerOpen.ts`：`.xlsx` 文件打开到内置 spreadsheets 查看面板的路由表、能力门与文档驱动
- `docs/ui/office-file-preview.md`：Office 文件预览的边界、状态组合和验证契约
