// 客户端命令目录的加载、新鲜度与失效（docs/specs/composer-custom-command-inline-expansion.md）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IServiceAccessor } from "@zcode/services";
import type { UserCommand } from "@zcode/shared";
import {
  loadTypedCustomCommandCatalog,
  selectClientCustomCommandCatalog,
  useCustomCommandCatalogStore,
} from "@/store/customCommandCatalogStore.js";
import { useZCodeSessionStore } from "@/store/zcodeSessionStore.js";

const WORKSPACE = "/work/proj";
const IDENTITY = "remote:a:/work/proj";

function userCommand(name: string, prompt = `${name} 正文`): UserCommand {
  return {
    id: `zcodeAgent:zcode:global:/${name}`,
    source: "user",
    agentSource: "zcodeAgent",
    name,
    prompt,
    content: prompt,
    filePath: `/home/dev/.zcode/commands/${name}.md`,
    location: { source: "zcode", scope: "user", directoryPath: "/home/dev/.zcode/commands" },
    enabled: true,
    scope: "global",
  };
}

/** list 每次调用都重读 disk，对应命令文件在应用打开后被新建或修改。 */
function fakeHost(readDisk: () => UserCommand[]) {
  const list = vi.fn(async () => ({ userCommands: readDisk() }));
  return {
    list,
    accessor: { commandsService: { list } } as unknown as IServiceAccessor,
  };
}

interface ListResult {
  userCommands: UserCommand[];
}

let localDisk: UserCommand[];
let remoteDisk: UserCommand[];
let localHost: ReturnType<typeof fakeHost>;
let remoteHost: ReturnType<typeof fakeHost>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  localDisk = [];
  remoteDisk = [];
  localHost = fakeHost(() => localDisk);
  remoteHost = fakeHost(() => remoteDisk);
  useCustomCommandCatalogStore.setState({ catalogs: {}, lastLoads: {}, generation: 0 });
  useZCodeSessionStore.getState().setSlashCommands(WORKSPACE, [], IDENTITY);
});

afterEach(() => {
  vi.useRealTimers();
});

function remoteLoadParams(
  workspaceServices = remoteHost.accessor,
  baseServices = localHost.accessor,
) {
  return {
    baseServices,
    isRemoteWorkspace: true,
    workspaceIdentity: IDENTITY,
    workspacePath: WORKSPACE,
    workspaceServices,
  };
}

function catalogNames(workspaceIdentity: string | null = IDENTITY): string[] {
  return selectClientCustomCommandCatalog(
    useCustomCommandCatalogStore.getState().catalogs,
    WORKSPACE,
    workspaceIdentity,
  ).map((command) => command.name);
}

describe("客户端命令目录 store", () => {
  it("远程 workspace 同时读远端主机的项目命令和本机 Host 的用户命令", async () => {
    remoteDisk = [userCommand("deploy")];
    localDisk = [userCommand("review")];

    await useCustomCommandCatalogStore.getState().load(remoteLoadParams());

    expect(remoteHost.list).toHaveBeenCalledWith({
      workspaceIdentity: IDENTITY,
      workspacePath: WORKSPACE,
    });
    expect(localHost.list).toHaveBeenCalledWith({});
    expect(catalogNames()).toEqual(["deploy", "review"]);
  });

  it("本地 workspace 只读一次，不访问本机 Host 的用户命令", async () => {
    remoteDisk = [userCommand("review")];

    await useCustomCommandCatalogStore.getState().load({
      baseServices: localHost.accessor,
      isRemoteWorkspace: false,
      workspacePath: WORKSPACE,
      workspaceServices: remoteHost.accessor,
    });

    expect(remoteHost.list).toHaveBeenCalledTimes(1);
    expect(localHost.list).not.toHaveBeenCalled();
    expect(catalogNames(null)).toEqual(["review"]);
  });

  it("同一 key 上迟到的旧结果被丢弃", async () => {
    let resolveSlow: ((value: ListResult) => void) | undefined;
    const slowHost = fakeHost(() => []);
    slowHost.list.mockImplementation(
      () =>
        new Promise<ListResult>((resolve) => {
          resolveSlow = resolve;
        }),
    );
    const fastHost = fakeHost(() => [userCommand("fast")]);

    const slowLoad = useCustomCommandCatalogStore
      .getState()
      .load(remoteLoadParams(slowHost.accessor, localHost.accessor));
    await useCustomCommandCatalogStore
      .getState()
      .load(remoteLoadParams(fastHost.accessor, localHost.accessor));
    resolveSlow?.({ userCommands: [userCommand("slow")] });
    await slowLoad;

    expect(catalogNames()).toEqual(["fast"]);
  });

  it("5 秒内不重复读取；超过后重读拿到修改后的正文", async () => {
    localDisk = [userCommand("review", "旧正文")];
    await useCustomCommandCatalogStore.getState().load(remoteLoadParams());

    localDisk = [userCommand("review", "新正文")];
    vi.setSystemTime(1_000);
    await useCustomCommandCatalogStore.getState().refreshIfStale(WORKSPACE, IDENTITY);
    expect(localHost.list).toHaveBeenCalledTimes(1);

    vi.setSystemTime(5_000);
    await useCustomCommandCatalogStore.getState().refreshIfStale(WORKSPACE, IDENTITY);
    expect(localHost.list).toHaveBeenCalledTimes(2);
    expect(
      selectClientCustomCommandCatalog(
        useCustomCommandCatalogStore.getState().catalogs,
        WORKSPACE,
        IDENTITY,
      )[0]?.body,
    ).toBe("新正文");
  });

  it("目录从未加载过时刷新不做事；invalidate 清空目录并要求重新加载", async () => {
    await useCustomCommandCatalogStore.getState().refreshIfStale("/never-loaded", undefined);
    expect(localHost.list).not.toHaveBeenCalled();

    localDisk = [userCommand("review")];
    await useCustomCommandCatalogStore.getState().load(remoteLoadParams());
    const generation = useCustomCommandCatalogStore.getState().generation;

    useCustomCommandCatalogStore.getState().invalidate();
    expect(catalogNames()).toEqual([]);
    expect(useCustomCommandCatalogStore.getState().generation).toBe(generation + 1);

    localDisk = [userCommand("review"), userCommand("deploy")];
    await useCustomCommandCatalogStore.getState().load(remoteLoadParams());
    expect(catalogNames()).toEqual(["deploy", "review"]);
  });
});

describe("loadTypedCustomCommandCatalog", () => {
  it("两个目录里都没有的名字先重读，能读到应用打开后才写入的命令", async () => {
    localDisk = [userCommand("review")];
    await useCustomCommandCatalogStore.getState().load(remoteLoadParams());
    localDisk = [userCommand("review"), userCommand("deploy")];

    const catalog = await loadTypedCustomCommandCatalog({
      name: "deploy",
      workspaceIdentity: IDENTITY,
      workspacePath: WORKSPACE,
    });

    expect(localHost.list).toHaveBeenCalledTimes(2);
    expect(catalog.map((command) => command.name)).toEqual(["deploy", "review"]);
  });

  it("Agent 目录里的命令（内置、插件）不触发重读", async () => {
    await useCustomCommandCatalogStore.getState().load(remoteLoadParams());
    useZCodeSessionStore
      .getState()
      .setSlashCommands(
        WORKSPACE,
        [{ name: "zcode-guide:help", description: "", source: "custom" }],
        IDENTITY,
      );

    await loadTypedCustomCommandCatalog({
      name: "zcode-guide:help",
      workspaceIdentity: IDENTITY,
      workspacePath: WORKSPACE,
    });

    expect(remoteHost.list).toHaveBeenCalledTimes(1);
    expect(localHost.list).toHaveBeenCalledTimes(1);
  });

  it("客户端目录里已有的名字不重读", async () => {
    localDisk = [userCommand("review")];
    await useCustomCommandCatalogStore.getState().load(remoteLoadParams());
    vi.setSystemTime(60_000);

    const catalog = await loadTypedCustomCommandCatalog({
      name: "review",
      workspaceIdentity: IDENTITY,
      workspacePath: WORKSPACE,
    });

    expect(localHost.list).toHaveBeenCalledTimes(1);
    expect(catalog.map((command) => command.name)).toEqual(["review"]);
  });
});
