import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  SERVER_REMOTE_PROTOCOL_VERSION,
  SOURCE_SERVER_INSTALL_REQUIRED_ERROR_CODE,
  ZCODE_COMPATIBILITY_MANIFEST,
  type ConnectionProfile,
  type ServerRemoteInfo,
} from "@zcode/shared";
import type { IServiceAccessor } from "@zcode/services";
import type { SourceServerTransportAdapter } from "@zcode/server/source-server";
import {
  SourceServerConnectionManager,
  type ManagedSourceServerConnection,
} from "../src/host/sourceServerConnectionManager.js";
import { createSourceServerManagementService } from "../src/host/sourceServerManagementService.js";

const OLD_SERVER_ID = randomUUID();
const NEW_SERVER_ID = randomUUID();
const TARGET = { kind: "ssh", host: "device.example", username: "dev" } as const;

function createProfile(): ConnectionProfile {
  return {
    profileId: randomUUID(),
    sourceServerId: OLD_SERVER_ID,
    createdAt: 1_700_000_000_000,
    lifecycleState: "active",
    transport: "ssh",
    target: { ...TARGET },
  };
}

function createServerInfo(): ServerRemoteInfo {
  return {
    serverId: NEW_SERVER_ID,
    version: "1.2.3",
    protocolVersion: SERVER_REMOTE_PROTOCOL_VERSION,
    authRequired: false,
    workspaces: [],
    capabilities: { desktopContinuous: true, websocketRpc: true },
    compatibility: ZCODE_COMPATIBILITY_MANIFEST,
  };
}

function createConnection(serverInfo = createServerInfo()): ManagedSourceServerConnection & {
  connection: { serverInfo: ServerRemoteInfo; services: IServiceAccessor; dispose(): void };
} {
  return {
    sourceServerId: serverInfo.serverId,
    profileId: "",
    serverInfo,
    services: {} as IServiceAccessor,
    connection: { serverInfo, services: {} as IServiceAccessor, dispose: vi.fn() },
  };
}

/**
 * 远端数据环境被整目录删除后（probe 报未安装）的身份确认链路：
 * 确认动作必须携带安装授权，在同一 flight 内完成安装 → 握手 → 换绑，
 * 不能被 needs-install 守卫拦下形成与安装向导互弹的死循环（R3 §身份确认）。
 */
function createManagerHarness() {
  const release = {
    target: "linux-x64",
    version: "1.2.3",
    sha256: "a".repeat(64),
    sizeBytes: 1,
    urls: [],
  };
  const resolveRelease = vi.fn(async () => release);
  const installOrUpdate = vi.fn(async () => undefined);
  const markSourceUninstalled = vi.fn(async () => undefined);
  const recordHandshake = vi.fn(async (_profileId: string, _handshake: unknown, _options?: unknown) => {
    const profile = harness.profile;
    return {
      identityChanged: false,
      migrationFailures: [],
      effectiveProfileId: profile.profileId,
      effectiveProfile: profile,
    };
  });
  const adapter = {
    probe: vi.fn(async () => ({ platform: "linux", arch: "x64", installed: false })),
    installOrUpdate,
    ensureDaemon: vi.fn(async () => ({ port: 1, ingressToken: "ingress-token" })),
    openChannel: vi.fn(),
    exec: vi.fn(),
    createFileTransfer: vi.fn(),
  } as unknown as SourceServerTransportAdapter;
  const profile = createProfile();
  const harness = {
    profile,
    release,
    resolveRelease,
    installOrUpdate,
    markSourceUninstalled,
    recordHandshake,
    manager: new SourceServerConnectionManager({
      directory: {
        markSourceUninstalled,
        recordHandshake: recordHandshake as never,
      },
      createAdapter: () => adapter,
      connectServer: async () => createConnection().connection,
      resolveRelease,
    }),
  };
  return harness;
}

describe("Source Server 身份确认携带安装授权", () => {
  it("远端未安装时，确认身份在同一连接内完成安装、握手确认并上线", async () => {
    const { manager, profile, installOrUpdate, recordHandshake, resolveRelease } =
      createManagerHarness();

    const connection = await manager.connect({
      profile,
      target: { ...TARGET },
      confirmIdentityChange: true,
      allowInstall: true,
    });

    expect(resolveRelease).toHaveBeenCalledTimes(1);
    expect(installOrUpdate).toHaveBeenCalledTimes(1);
    expect(installOrUpdate.mock.calls[0]?.[1]?.version).toBe("1.2.3");
    // 换绑必须真正到达带确认的握手：这是修复前被 needs-install 守卫拦下的位置。
    expect(recordHandshake).toHaveBeenCalledTimes(1);
    expect(recordHandshake.mock.calls[0]?.[2]).toEqual({ confirmIdentityChange: true });
    expect(connection.sourceServerId).toBe(NEW_SERVER_ID);
    expect(manager.getStateByProfile(profile.profileId).state).toBe("online");
  });

  it("普通连接不携带安装授权时仍停在 needs-install，不安装也不换绑", async () => {
    const { manager, profile, installOrUpdate, recordHandshake } = createManagerHarness();

    await expect(
      manager.connect({ profile, target: { ...TARGET } }),
    ).rejects.toMatchObject({ code: SOURCE_SERVER_INSTALL_REQUIRED_ERROR_CODE });

    expect(installOrUpdate).not.toHaveBeenCalled();
    expect(recordHandshake).not.toHaveBeenCalled();
    expect(manager.getStateByProfile(profile.profileId)).toMatchObject({
      state: "needs-install",
      errorCode: SOURCE_SERVER_INSTALL_REQUIRED_ERROR_CODE,
    });
  });
});

describe("管理服务的身份确认入口携带安装授权", () => {
  function createServiceHarness() {
    const profile = createProfile();
    const snapshot = { profiles: [profile], servers: [], workspaceHistory: [] };
    const connect = vi.fn(
      async (): Promise<ManagedSourceServerConnection> => createConnection(),
    );
    type ServiceOptions = Parameters<typeof createSourceServerManagementService>[0];
    type ManagementManager = ServiceOptions["manager"];
    type ManagementDirectory = ServiceOptions["directory"];
    const manager: ManagementManager = {
      listStates: () => [],
      getRecentOperationLogs: () => [],
      onDidChangeState: (() => ({ dispose() {} })) as ManagementManager["onDidChangeState"],
      onDidAppendOperationLog: (() => ({ dispose() {} })) as ManagementManager["onDidAppendOperationLog"],
      getOnlineConnection: () => undefined,
      connect,
      updateServer: async () => createConnection(),
      cancelUpdate: () => false,
      stopSource: async () => undefined,
      restartSource: async () => createConnection(),
      getSourceRunningTasks: async () => ({ available: false }),
      disconnect: () => undefined,
      removeProfile: () => undefined,
    };
    const directory: ManagementDirectory = {
      snapshot: async () => snapshot,
      resolveProfileTarget: async () => ({ ...TARGET }),
      resolveSourceLifecycleRoute: async () => ({ profile, target: { ...TARGET } }),
      renameSource: async () => undefined,
      renameProfile: async () => undefined,
      updateProfile: async () => undefined,
      setPreferredProfile: async () => undefined,
      removeProfile: async () => undefined,
      removeSourceServer: async () => undefined,
    };
    const service = createSourceServerManagementService({ directory, manager });
    return { service, connect, profile };
  }

  it("confirmIdentityChange 同时携带 confirmIdentityChange 与 allowInstall", async () => {
    const { service, connect, profile } = createServiceHarness();

    await service.confirmIdentityChange(profile.profileId);

    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect.mock.calls[0]?.[0]).toMatchObject({
      profile,
      confirmIdentityChange: true,
      allowInstall: true,
    });
  });

  it("connectProfile 不携带安装授权与身份确认", async () => {
    const { service, connect, profile } = createServiceHarness();

    await service.connectProfile(profile.profileId);

    expect(connect).toHaveBeenCalledTimes(1);
    const input = connect.mock.calls[0]?.[0];
    expect(input).toMatchObject({ profile });
    expect(input).not.toHaveProperty("allowInstall");
    expect(input).not.toHaveProperty("confirmIdentityChange");
  });
});
