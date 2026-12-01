import { BrowserWindow, ipcMain } from "electron";

import { PlatformChannels } from "@zcode/shared";
import {
  decodeRelayV3Base64Url,
  isValidRelayV3PairingSecret,
  relayV3DeviceFingerprint,
  relayV3KeyId,
  RelayV3BusinessError,
  RelayV3HttpClient,
  relayV3WorkspaceSyncPayload,
} from "@zcode/shared/remote-relay-v3";

import type { RelayV3DeviceManager } from "./relayV3DeviceManager.js";
import type { RelayV3TerminalManager } from "./relayV3TerminalManager.js";

// Relay V3 device IPC 注册（P1）。renderer 可达面只有状态查询、账号操作、票据启动、
// 停止、服务器地址配置与 workspace 同步；票据不进 renderer 可写共享协议（V2 启动调用边界语义）。
// terminal（P4 控制端）处理器在 manager 存在时注册（未登录 relay 账号时不可用）。

export interface RelayV3DeviceIpcHooks {
  /** 服务器地址切换成功后调用：共用账号已失效，控制端连接必须一并断开（设计 §3.5）。 */
  onEndpointChanged: () => Promise<void>;
}

export function registerRelayV3DeviceIpc(
  manager: RelayV3DeviceManager,
  hooks: RelayV3DeviceIpcHooks,
): void {
  ipcMain.handle(PlatformChannels.RelayV3GetStatus, () => manager.getStatus());

  ipcMain.on(PlatformChannels.RelayV3SyncWorkspaces, (event, value) => {
    const parsed = relayV3WorkspaceSyncPayload.safeParse(value);
    if (!parsed.success) return;
    // 窗口身份只取发送方，renderer 传入值仅用于无窗口的测试环境，避免伪造 windowId
    // 把远控 bridge 挂到其他窗口的 Host。
    const senderWindowId = BrowserWindow.fromWebContents(event.sender)?.id;
    const windowId = senderWindowId ?? parsed.data.windowId;
    if (windowId === undefined) return;
    manager.syncWorkspaces(windowId, parsed.data.workspaces);
  });

  ipcMain.handle(PlatformChannels.RelayV3AccountSendCode, (_event, value: { phone?: string }) => {
    if (typeof value?.phone !== "string") {
      return { ok: false, message: "invalid phone" };
    }
    return manager.sendSmsCode(value.phone);
  });

  ipcMain.handle(
    PlatformChannels.RelayV3AccountLogin,
    (_event, value: { phone?: string; code?: string }) => {
      if (typeof value?.phone !== "string" || typeof value?.code !== "string") {
        return Promise.resolve({ ok: false, message: "invalid payload" });
      }
      return manager.loginWithCode(value.phone, value.code);
    },
  );

  ipcMain.handle(PlatformChannels.RelayV3AccountLogout, () => manager.logout());

  ipcMain.handle(
    PlatformChannels.RelayV3AuthorizeStart,
    (event, value: { workspacePath?: string; workspaceIdentity?: string } | undefined) => {
      const windowId = BrowserWindow.fromWebContents(event.sender)?.id;
      if (
        windowId === undefined ||
        typeof value?.workspacePath !== "string" ||
        !value.workspacePath
      ) {
        throw new Error("invalid authorize payload");
      }
      const ticket = manager.authorizeStart(windowId, {
        workspacePath: value.workspacePath,
        ...(typeof value.workspaceIdentity === "string" && value.workspaceIdentity
          ? { workspaceIdentity: value.workspaceIdentity }
          : {}),
      });
      return { ticket };
    },
  );

  ipcMain.handle(PlatformChannels.RelayV3StartAuthorized, (_event, value: { ticket?: string }) => {
    if (typeof value?.ticket !== "string") {
      return { accepted: false, reason: "invalid-ticket" };
    }
    return manager.startAuthorized(value.ticket);
  });

  ipcMain.handle(PlatformChannels.RelayV3Stop, () => manager.stop());

  ipcMain.handle(
    PlatformChannels.RelayV3ConfigureEndpoint,
    async (_event, value: { endpointOrigin?: unknown }) => {
      if (typeof value?.endpointOrigin !== "string") {
        return { ok: false, reason: "invalid-origin" } as const;
      }
      const result = await manager.configureEndpoint(value.endpointOrigin);
      if (result.ok && result.changed) await hooks.onEndpointChanged();
      return result;
    },
  );

  ipcMain.handle(
    PlatformChannels.RelayV3SetRequirePairingProof,
    async (_event, value: { required?: unknown }) => {
      if (typeof value?.required !== "boolean") return { ok: false as const };
      return manager.setRequirePairingProof(value.required);
    },
  );

  ipcMain.handle(PlatformChannels.RelayV3DismissLoginGate, () => manager.dismissLoginGate());
}

export function registerRelayV3TerminalIpc(manager: RelayV3TerminalManager): void {
  ipcMain.handle(
    PlatformChannels.RelayV3DeviceAuthPreview,
    async (_event, value: { userCode?: string }) => {
      if (typeof value?.userCode !== "string" || !/^\d{8}$/.test(value.userCode)) {
        return { ok: false, message: "invalid user code" };
      }
      const baseUrl = manager.getRelayOrigin();
      const access = await manager.getAccessToken();
      if (!baseUrl || !access) {
        return { ok: false, message: "relay account not signed in" };
      }
      const client = new RelayV3HttpClient({ baseUrl });
      try {
        const result = await client.request(
          "deviceAuthPreview",
          { bearer: access },
          { user_code: value.userCode },
        );
        return {
          ok: true,
          publicKey: result.public_key,
          fingerprint: result.fingerprint,
          deviceMid: result.device_mid,
          expiresIn: result.expires_in,
        };
      } catch (error) {
        if (error instanceof RelayV3BusinessError) {
          return { ok: false, businessCode: error.code, message: error.msg };
        }
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
  );

  ipcMain.handle(
    PlatformChannels.RelayV3DeviceAuthApprove,
    async (_event, value: { userCode?: string }) => {
      if (typeof value?.userCode !== "string" || !/^\d{8}$/.test(value.userCode)) {
        return { ok: false, message: "invalid user code" };
      }
      const baseUrl = manager.getRelayOrigin();
      const access = await manager.getAccessToken();
      if (!baseUrl || !access) {
        return { ok: false, message: "relay account not signed in" };
      }
      const client = new RelayV3HttpClient({ baseUrl });
      try {
        const result = await client.request(
          "deviceAuthApprove",
          { bearer: access },
          { user_code: value.userCode },
        );
        // 批准后回显公钥指纹（§5.5 人工核对；kid = SHA-256(域分隔‖公钥) 前 8 字节 hex）。
        return {
          ok: true,
          fingerprint: relayV3KeyId(decodeRelayV3Base64Url(result.device.public_key)),
          deviceSid: result.device.device_sid,
        };
      } catch (error) {
        if (error instanceof RelayV3BusinessError) {
          return { ok: false, businessCode: error.code, message: error.msg };
        }
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
  );
  ipcMain.handle(PlatformChannels.RelayV3TerminalList, async () => {
    try {
      const devices = await manager.listDevices();
      return { ok: true as const, devices };
    } catch (error) {
      return {
        ok: false as const,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle(
    PlatformChannels.RelayV3TerminalConnect,
    (
      _event,
      value: {
        deviceSid?: string;
        pairingSecret?: string;
        devicePublicKey?: string;
        expectedFingerprint?: string;
      },
    ) => {
      if (typeof value?.deviceSid !== "string" || !value.deviceSid) {
        return { ok: false as const, reason: "invalid-device", message: "invalid deviceSid" };
      }
      if (
        typeof value.pairingSecret !== "string" ||
        !isValidRelayV3PairingSecret(value.pairingSecret)
      ) {
        return {
          ok: false as const,
          reason: "invalid-pairing-secret",
          message: "invalid pairing secret",
        };
      }
      if (
        typeof value.devicePublicKey !== "string" ||
        !relayV3DeviceFingerprint(value.devicePublicKey)
      ) {
        return { ok: false as const, reason: "invalid-public-key", message: "invalid public key" };
      }
      if (
        value.expectedFingerprint !== undefined &&
        typeof value.expectedFingerprint !== "string"
      ) {
        return {
          ok: false as const,
          reason: "invalid-fingerprint",
          message: "invalid fingerprint",
        };
      }
      return manager
        .connectByDeviceSid(
          value.deviceSid,
          value.pairingSecret,
          value.devicePublicKey,
          value.expectedFingerprint,
        )
        .then(() => ({ ok: true as const }))
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          return {
            ok: false as const,
            reason: message.includes("fingerprint")
              ? "fingerprint-mismatch"
              : message.includes("pairing")
                ? "pairing-failed"
                : "connect-failed",
            message,
          };
        });
    },
  );

  ipcMain.handle(PlatformChannels.RelayV3TerminalDisconnect, () => manager.disconnect());

  ipcMain.handle(
    PlatformChannels.RelayV3TerminalOpenWorkspace,
    (_event, value: { workspaceKey?: string }) => {
      if (typeof value?.workspaceKey !== "string" || !value.workspaceKey) {
        return { ok: false as const, message: "invalid workspaceKey" };
      }
      return manager
        .openWorkspaceBridge(value.workspaceKey)
        .then((session) => ({
          ok: true as const,
          bridgeSessionId: session.bridgeSessionId,
          bridgeGeneration: session.bridgeGeneration,
          workspaceKey: session.workspaceKey,
        }))
        .catch((error: unknown) => ({
          ok: false as const,
          message: error instanceof Error ? error.message : String(error),
        }));
    },
  );
}
