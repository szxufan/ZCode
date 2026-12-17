import { create } from "zustand";
import type { IServiceAccessor } from "@zcode/services";
import { normalizeZCodeSlashCommandName, type UserCommand } from "@zcode/shared";
import { logger } from "@/logger.js";
import {
  buildClientCustomCommandCatalog,
  buildInlineCustomCommandText,
  customCommandCatalogKey,
  type ClientCustomCommand,
} from "@/lib/slashCommands.js";
import { selectWorkspaceZCodeState, useZCodeSessionStore } from "@/store/zcodeSessionStore.js";

/**
 * 客户端命令目录：`commandsService.list()` 的派生缓存，按 workspace 身份分桶。
 *
 * 这里不是命令事实的来源，只服务输入框的自定义命令展开
 * （docs/specs/composer-custom-command-inline-expansion.md）：
 * - 来源：本机 Host 的用户级命令 + 当前 workspace 主机的项目级/用户级命令。
 * - 失效：设置页增删改开关、数据同步推送命令后调用 invalidate，SessionPane 的加载 effect 会重新拉取。
 * - 新鲜度：命令文件常在应用外新建或修改。`/` 面板打开、手打了两个目录里都没有的命令时
 *   按需重读（REFRESH_MIN_INTERVAL_MS 内读过的不重复），避免把旧正文展开进输入框。
 * - 迟到结果：同一个 key 上有更新的加载在途时，旧结果直接丢弃。
 */
const REFRESH_MIN_INTERVAL_MS = 5_000;
interface LoadCustomCommandCatalogParams {
  baseServices: IServiceAccessor;
  isRemoteWorkspace: boolean;
  workspaceIdentity?: string | null;
  workspacePath: string;
  workspaceServices: IServiceAccessor;
}

interface CustomCommandCatalogState {
  catalogs: Record<string, ClientCustomCommand[]>;
  /** 每个 key 最近一次读取完成的时间与参数，按需刷新时复用。 */
  lastLoads: Record<string, { at: number; params: LoadCustomCommandCatalogParams }>;
  /** 每次失效 +1；SessionPane 的加载 effect 依赖它重新拉取。 */
  generation: number;
  load: (params: LoadCustomCommandCatalogParams) => Promise<void>;
  /** 目录从未加载过时不做任何事，交给 SessionPane 的挂载 effect。 */
  refreshIfStale: (
    workspacePath: string,
    workspaceIdentity?: string | null,
    minIntervalMs?: number,
  ) => Promise<void>;
  invalidate: () => void;
}

const inflightByCatalogKey = new Map<string, number>();

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const useCustomCommandCatalogStore = create<CustomCommandCatalogState>((set, get) => ({
  catalogs: {},
  lastLoads: {},
  generation: 0,

  load: async (params) => {
    const key = customCommandCatalogKey(params.workspacePath, params.workspaceIdentity);
    const loadId = (inflightByCatalogKey.get(key) ?? 0) + 1;
    inflightByCatalogKey.set(key, loadId);

    // 读失败只让对应来源为空：面板退回 Agent 广播的目录，不阻断输入。
    const listUserCommands = async (
      services: IServiceAccessor,
      listParams: { workspaceIdentity?: string; workspacePath?: string },
    ): Promise<UserCommand[]> => {
      try {
        return (await services.commandsService.list(listParams)).userCommands;
      } catch (error) {
        logger.warn("[commands] 读取客户端命令目录失败", {
          error: toMessage(error),
          workspacePath: params.workspacePath,
        });
        return [];
      }
    };
    const workspaceIdentity = params.workspaceIdentity?.trim() || undefined;
    const [workspaceCommands, localUserCommands] = await Promise.all([
      listUserCommands(params.workspaceServices, {
        workspacePath: params.workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      }),
      params.isRemoteWorkspace ? listUserCommands(params.baseServices, {}) : Promise.resolve(null),
    ]);
    if (inflightByCatalogKey.get(key) !== loadId) return;

    const catalog = buildClientCustomCommandCatalog({
      localUserCommands:
        localUserCommands ?? workspaceCommands.filter((command) => command.scope === "global"),
      workspaceCommands,
      workspaceIsRemote: params.isRemoteWorkspace,
    });
    set((state) => ({
      catalogs: { ...state.catalogs, [key]: catalog },
      lastLoads: { ...state.lastLoads, [key]: { at: Date.now(), params } },
    }));
  },

  refreshIfStale: async (
    workspacePath,
    workspaceIdentity,
    minIntervalMs = REFRESH_MIN_INTERVAL_MS,
  ) => {
    const lastLoad = get().lastLoads[customCommandCatalogKey(workspacePath, workspaceIdentity)];
    if (!lastLoad || Date.now() - lastLoad.at < minIntervalMs) return;
    await get().load(lastLoad.params);
  },

  invalidate: () =>
    set((state) => ({
      catalogs: {},
      lastLoads: {},
      generation: state.generation + 1,
    })),
}));

const EMPTY_CATALOG: ClientCustomCommand[] = [];

export function selectClientCustomCommandCatalog(
  catalogs: Record<string, ClientCustomCommand[]>,
  workspacePath: string,
  workspaceIdentity?: string | null,
): ClientCustomCommand[] {
  return catalogs[customCommandCatalogKey(workspacePath, workspaceIdentity)] ?? EMPTY_CATALOG;
}

/**
 * `/` 面板选中时取要插入输入框的展开文本。目录里没有这条命令、或展开后是空的，返回 null，
 * 调用方退回插入 `/名字` 标签由 Agent 展开。
 */
export function resolveInlineCustomCommandText(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  commandValue: string,
): string | null {
  const name = normalizeZCodeSlashCommandName(commandValue);
  const command = selectClientCustomCommandCatalog(
    useCustomCommandCatalogStore.getState().catalogs,
    workspacePath,
    workspaceIdentity,
  ).find((item) => item.name === name);
  if (!command) {
    return null;
  }
  const text = buildInlineCustomCommandText(command);
  return text.trim().length > 0 ? text : null;
}

/**
 * `/` 面板打开时校验客户端目录是否新鲜。
 */
export function refreshCustomCommandCatalogIfStale(
  workspacePath: string,
  workspaceIdentity?: string,
): Promise<void> {
  return useCustomCommandCatalogStore.getState().refreshIfStale(workspacePath, workspaceIdentity);
}

/**
 * 手打 `/名字 参数` 发送前取展开所用的客户端目录。
 * 名字在 Agent 目录和客户端目录里都找不到时先重读一次：命令文件可能在应用打开后才写入。
 * 内置命令与插件命令在 Agent 目录里，不会触发重读。
 */
export async function loadTypedCustomCommandCatalog(params: {
  name: string;
  workspaceIdentity?: string | null;
  workspacePath: string;
}): Promise<ClientCustomCommand[]> {
  const isKnown = (commands: readonly { name: string }[]): boolean =>
    commands.some((command) => normalizeZCodeSlashCommandName(command.name) === params.name);
  const agentCommands = selectWorkspaceZCodeState(
    useZCodeSessionStore.getState(),
    params.workspacePath,
    params.workspaceIdentity?.trim() || undefined,
  ).slashCommands;
  if (
    !isKnown(agentCommands) &&
    !isKnown(
      selectClientCustomCommandCatalog(
        useCustomCommandCatalogStore.getState().catalogs,
        params.workspacePath,
        params.workspaceIdentity,
      ),
    )
  ) {
    await useCustomCommandCatalogStore
      .getState()
      .refreshIfStale(params.workspacePath, params.workspaceIdentity, 0);
  }
  return selectClientCustomCommandCatalog(
    useCustomCommandCatalogStore.getState().catalogs,
    params.workspacePath,
    params.workspaceIdentity,
  );
}
