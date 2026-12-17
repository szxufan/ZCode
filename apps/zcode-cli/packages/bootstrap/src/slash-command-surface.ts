/**
 * App `/` 面板与加号菜单按本顺序展示（UI 不维护排序白名单）。`workflow` 紧随 `goal`：两者都是
 * 「开启一段工作」的入口（docs/ui/chat-composer-action-menu.md「工作流入口」）；它受灰度门约束，
 * 由 zcode-protocol/slash-commands.ts 在装配时剔除。
 */
export const APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES = [
  "goal",
  "workflow",
  "compact",
  "init",
] as const;

// 保留名判断的唯一实现在 @zcode/shared：Renderer 的客户端命令目录（输入框内展开自定义命令）
// 与这里必须用同一份名单，否则同名自定义命令会在一端被接管、另一端漏出。原导出名不变。
export { isReservedZCodeSlashCommandName, normalizeZCodeSlashCommandName } from "@zcode/shared";
