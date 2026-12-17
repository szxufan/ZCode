/**
 * ZCode Agent Slash Commands 便捷 hook
 *
 * 返回当前 workspace 下 `/` 面板可用的 slash commands：
 * Agent 广播的目录（内置命令、插件命令）加上客户端用户命令目录，同名时客户端条目覆盖。
 * 只在这里读取时合并，不回写任何一端（docs/specs/composer-custom-command-inline-expansion.md）。
 */
import { useMemo } from "react";
import { mergeSlashCommandCatalog } from "@/lib/slashCommands.js";
import { useZCodeSessionStore, selectWorkspaceZCodeState } from "../store/zcodeSessionStore.js";
import {
  selectClientCustomCommandCatalog,
  useCustomCommandCatalogStore,
} from "../store/customCommandCatalogStore.js";

export function useSlashCommands(workspacePath: string, workspaceIdentity?: string) {
  const agentCommands = useZCodeSessionStore(
    (state) => selectWorkspaceZCodeState(state, workspacePath, workspaceIdentity).slashCommands,
  );
  const clientCommands = useCustomCommandCatalogStore((state) =>
    selectClientCustomCommandCatalog(state.catalogs, workspacePath, workspaceIdentity),
  );
  return useMemo(
    () => mergeSlashCommandCatalog(agentCommands, clientCommands),
    [agentCommands, clientCommands],
  );
}
