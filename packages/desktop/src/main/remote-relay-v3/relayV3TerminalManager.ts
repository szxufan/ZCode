import { randomUUID } from "node:crypto";

import { MessageChannelMain } from "electron";
import WebSocket from "ws";

import {
  computeRelayV3PairingProof,
  decodeRelayV3Base64Url,
  decodeRelayV3BridgePortMessage,
  deriveRelayV3SessionKey,
  encodeRelayV3Base64Url,
  encodeRelayV3BridgePortMessage,
  generateRelayV3KeyPair,
  isValidRelayV3PairingSecret,
  parseRelayV3AppPayload,
  parseRelayV3RpcFrame,
  parseRelayV3RpcFrameAck,
  relayV3BridgePortEventToMessage,
  relayV3DeviceFingerprint,
  RELAY_V3_WS_PATH,
  relayV3KeyId,
  RelayV3AcknowledgedRpc,
  RelayV3ConnectionError,
  RelayV3HttpClient,
  RelayV3TransportCore,
  type RelayV3Device,
  type RelayV3TerminalStatus,
  type RelayV3WorkspaceSummary,
  type RelayV3TransportSocket,
  type RelayV3TransportState,
} from "@zcode/shared/remote-relay-v3";

import type { RelayV3AccountService } from "./relayV3AccountService.js";
import type { MessagePortLike, RelayV3DeviceManagerLogger } from "./relayV3DeviceManager.js";

// Relay V3 桌面控制端（P4，设计 §6）：桌面作为 terminal 连接同账号的其他电脑。
// 与被控端（device manager）互相独立：连接、密钥、配对状态、退避互不干扰。
// 复用 §5.2 terminal 协议（与手机完全相同，relay 与被控端不感知控制端类型）；
// 控制端不启动 Host/Agent——RPC port 终结在控制端 renderer（等价手机浏览器），
// replayable attachment 在被控端 Host（由被控端 main 分配）。

export type RelayV3TerminalPhase = RelayV3TerminalStatus["phase"];

export interface RelayV3TerminalBridgeSession {
  bridgeSessionId: string;
  workspaceKey: string;
  bridgeGeneration: number;
  port: MessagePortLike;
}

export interface RelayV3TerminalManagerOptions {
  logger: RelayV3DeviceManagerLogger;
  getRelayConfig: () => { endpointOrigin: string | null };
  /** 与 device manager 共用的 relay 账号服务。 */
  account: RelayV3AccountService;
  /** 本机稳定设备标识；连接前硬拒绝自连。 */
  getOwnDeviceMid: () => string;
  fetchImpl?: typeof fetch;
  /** bridge ready 后把 port 交给控制端 renderer（main→renderer 投递）。 */
  deliverBridgePort: (session: RelayV3TerminalBridgeSession) => void;
  createMessageChannel?: () => { port1: MessagePortLike; port2: unknown };
  onStatusChanged?: (status: RelayV3TerminalStatus) => void;
}

export class RelayV3TerminalManager {
  private phase: RelayV3TerminalPhase = "idle";
  private target: { deviceSid: string; name: string | null } | null = null;
  private failure: { message?: string } | undefined;
  private workspaces: RelayV3WorkspaceSummary[] = [];
  private readonly bridges = new Map<
    string,
    { adapter: RelayV3AcknowledgedRpc; port: MessagePortLike }
  >();
  private transportCore: RelayV3TransportCore | null = null;
  private connectQueue: Promise<void> = Promise.resolve();
  private connectRequestId = 0;
  private connectionGeneration = 0;
  private pendingConnection: {
    resolve: () => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private devicePublicKeyB64: string | null = null;
  private keyPair = generateRelayV3KeyPair();
  private pendingBootstrap: ((workspaces: RelayV3WorkspaceSummary[]) => void) | null = null;
  private pendingBridge: {
    bridgeSessionId: string;
    workspaceKey: string;
    resolve: (session: RelayV3TerminalBridgeSession) => void;
    reject: (error: Error) => void;
  } | null = null;

  constructor(private readonly options: RelayV3TerminalManagerOptions) {}

  getStatus(): RelayV3TerminalStatus {
    return {
      phase: this.phase,
      target: this.target,
      ...(this.failure ? { failure: this.failure } : {}),
      workspaces: this.workspaces,
      activeBridgeCount: this.bridges.size,
    };
  }

  /** IPC 层的设备授权批准（§5.5）需要 relay origin 与账号 access。 */
  getRelayOrigin(): string | null {
    return this.options.getRelayConfig().endpointOrigin;
  }

  async getAccessToken(): Promise<string | null> {
    return this.options.account.getAccessToken();
  }

  private setPhase(phase: RelayV3TerminalPhase, failure?: { message?: string }): void {
    this.phase = phase;
    this.failure = failure;
    this.options.onStatusChanged?.(this.getStatus());
  }

  /** 列出同账号设备；本机记录保留给 renderer 标记，但连接会被硬拒绝。 */
  async listDevices(): Promise<RelayV3Device[]> {
    const baseUrl = this.options.getRelayConfig().endpointOrigin;
    const access = await this.options.account.getAccessToken();
    if (!baseUrl || !access) {
      throw new RelayV3ConnectionError("auth-required", false);
    }
    const client = new RelayV3HttpClient({ baseUrl, fetch: this.options.fetchImpl });
    return client.request("list", { bearer: access });
  }

  /** 列表→按 SID 连接；实际握手固定使用 UI 已核验的公钥，不能二次信任目录结果。 */
  async connectByDeviceSid(
    deviceSid: string,
    pairingSecret: string,
    devicePublicKeyB64: string,
    expectedFingerprint?: string,
  ): Promise<void> {
    // 取消 token 必须覆盖列表请求本身，disconnect/切 endpoint 不能等列表返回后再被绕过。
    const requestId = ++this.connectRequestId;
    const devices = await this.listDevices();
    if (requestId !== this.connectRequestId) throw new Error("terminal connect cancelled");
    const device = devices.find((item) => item.device_sid === deviceSid && item.online);
    if (!device) throw new Error(`device offline or not found: ${deviceSid}`);
    const actualFingerprint = relayV3DeviceFingerprint(devicePublicKeyB64);
    if (!actualFingerprint) throw new Error("invalid public key");
    if (expectedFingerprint && actualFingerprint !== expectedFingerprint.toLowerCase()) {
      throw new Error("public key fingerprint mismatch");
    }
    await this.connect({ ...device, public_key: devicePublicKeyB64 }, pairingSecret, requestId);
  }

  /** 串行连接，避免并发调用创建多个未被引用的 transportCore。 */
  async connect(
    device: Pick<RelayV3Device, "device_sid" | "device_mid" | "public_key" | "meta">,
    pairingSecret: string,
    requestId = ++this.connectRequestId,
  ): Promise<void> {
    const run = this.connectQueue.then(() => {
      if (requestId !== this.connectRequestId) throw new Error("terminal connect cancelled");
      return this.connectNow(device, pairingSecret, requestId);
    });
    this.connectQueue = run.catch(() => undefined);
    return run;
  }

  private async connectNow(
    device: Pick<RelayV3Device, "device_sid" | "device_mid" | "public_key" | "meta">,
    pairingSecret: string,
    requestId: number,
  ): Promise<void> {
    if (!isValidRelayV3PairingSecret(pairingSecret)) throw new Error("invalid pairing secret");
    const ownDeviceMid = this.options.getOwnDeviceMid();
    if (ownDeviceMid && device.device_mid === ownDeviceMid) {
      throw new Error("cannot connect to this device");
    }
    const generation = ++this.connectionGeneration;
    await this.disconnectNow();
    if (requestId !== this.connectRequestId) throw new Error("terminal connect cancelled");
    const baseUrl = this.options.getRelayConfig().endpointOrigin;
    if (!baseUrl) throw new Error("relay endpoint not configured");
    this.target = {
      deviceSid: device.device_sid,
      name: device.meta?.name ?? null,
    };
    this.workspaces = [];
    this.devicePublicKeyB64 = device.public_key;
    this.keyPair = generateRelayV3KeyPair();
    const devicePublicKey = decodeRelayV3Base64Url(device.public_key);
    this.setPhase("connecting");
    const core = new RelayV3TransportCore({
      role: "terminal",
      kid: relayV3KeyId(devicePublicKey),
      log: (event, fields) => this.options.logger.debug(`relay-v3-terminal:${event}`, fields),
      openConnection: () => this.openSocket(baseUrl),
      buildAuthInit: () => {
        const pairingProof = computeRelayV3PairingProof(
          pairingSecret,
          device.device_sid,
          encodeRelayV3Base64Url(this.keyPair.publicKey),
        );
        if (!pairingProof) throw new Error("invalid pairing secret");
        return {
          type: "auth_init",
          device_sid: device.device_sid,
          terminal_public_key: encodeRelayV3Base64Url(this.keyPair.publicKey),
          pairing_proof: pairingProof,
        };
      },
      deriveSessionKey: () => deriveRelayV3SessionKey(this.keyPair.privateKey, devicePublicKey),
      onState: (state) => {
        if (generation === this.connectionGeneration) this.handleState(state);
      },
      onAppPayload: (payload) => {
        if (generation === this.connectionGeneration) this.handlePayload(payload);
      },
      onProtocolFault: (kind) =>
        this.options.logger.warn("relay-v3 terminal protocol fault", { kind }),
    });
    this.transportCore = core;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.failConnection(new Error("terminal connection timeout"));
      }, 20_000);
      this.pendingConnection = { resolve, reject, timer };
      try {
        core.start();
      } catch (error) {
        this.failConnection(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async disconnect(): Promise<void> {
    this.connectRequestId += 1;
    this.connectionGeneration += 1;
    await this.disconnectNow();
  }

  private async disconnectNow(): Promise<void> {
    this.transportCore?.stop();
    this.transportCore = null;
    for (const bridge of this.bridges.values()) {
      bridge.adapter.dispose();
      bridge.port.close();
    }
    this.bridges.clear();
    this.pendingBootstrap = null;
    this.pendingBridge?.reject(new Error("terminal disconnected"));
    this.pendingBridge = null;
    this.pendingConnection?.reject(new Error("terminal disconnected"));
    if (this.pendingConnection) clearTimeout(this.pendingConnection.timer);
    this.pendingConnection = null;
    this.target = null;
    this.devicePublicKeyB64 = null;
    this.workspaces = [];
    this.setPhase("idle");
  }

  private failConnection(error: Error): void {
    this.connectionGeneration += 1;
    this.transportCore?.stop();
    this.transportCore = null;
    this.pendingConnection?.reject(error);
    if (this.pendingConnection) clearTimeout(this.pendingConnection.timer);
    this.pendingConnection = null;
    this.devicePublicKeyB64 = null;
    this.pendingBootstrap = null;
    this.pendingBridge?.reject(error);
    this.pendingBridge = null;
    for (const bridge of this.bridges.values()) {
      bridge.adapter.dispose();
      bridge.port.close();
    }
    this.bridges.clear();
    this.workspaces = [];
    this.setPhase("error", { message: error.message });
  }

  /** matched 后取目标设备 workspace 列表（bootstrap）。 */
  async fetchWorkspaces(): Promise<RelayV3WorkspaceSummary[]> {
    if (this.phase !== "active" && this.phase !== "waiting") {
      throw new Error("terminal not connected");
    }
    if (this.workspaces.length > 0) return this.workspaces;
    return await new Promise<RelayV3WorkspaceSummary[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingBootstrap = null;
        reject(new Error("bootstrap timeout"));
      }, 15_000);
      this.pendingBootstrap = (workspaces) => {
        clearTimeout(timer);
        resolve(workspaces);
      };
      if (
        !this.transportCore?.send({
          zcode_type: "bootstrap-request",
          terminal_client_id: `desktop_${randomUUID()}`,
          terminal_kind: "desktop-terminal",
        })
      ) {
        clearTimeout(timer);
        this.pendingBootstrap = null;
        reject(new Error("terminal transport not paired"));
      }
    });
  }

  /** 对目标 workspace 建立 bridge；port 投递给控制端 renderer。 */
  async openWorkspaceBridge(workspaceKey: string): Promise<RelayV3TerminalBridgeSession> {
    if (!this.transportCore) throw new Error("terminal not connected");
    const bridgeSessionId = `bs_${randomUUID()}`;
    return await new Promise<RelayV3TerminalBridgeSession>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingBridge = null;
        reject(new Error("workspace bridge timeout"));
      }, 15_000);
      this.pendingBridge = {
        bridgeSessionId,
        workspaceKey,
        resolve: (session) => {
          clearTimeout(timer);
          resolve(session);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      const sent = this.transportCore!.send({
        zcode_type: "workspace-bridge-open",
        bridge_session_id: bridgeSessionId,
        workspace_key: workspaceKey,
        terminal_client_session_id: `controller_${randomUUID()}`,
      });
      if (!sent) {
        clearTimeout(timer);
        this.pendingBridge = null;
        reject(new Error("terminal transport not paired"));
      }
    });
  }

  dispose(): void {
    void this.disconnect();
  }

  // ---------------------------------------------------------------------------

  private handleState(state: RelayV3TransportState): void {
    if (state.phase === "waiting") {
      this.setPhase("waiting");
      return;
    }
    if (state.phase === "matched") {
      this.setPhase("active");
      // relay 的 matched 只表示路由配对；目标 device 只有通过 proof 校验后才会返回
      // 加密 bootstrap-response，因此连接命令以该响应作为真实准入成功边界。
      void this.fetchWorkspaces()
        .then(() => {
          this.pendingConnection?.resolve();
          if (this.pendingConnection) clearTimeout(this.pendingConnection.timer);
          this.pendingConnection = null;
        })
        .catch((error: unknown) => {
          this.failConnection(error instanceof Error ? error : new Error(String(error)));
        });
      return;
    }
    if (state.phase === "failed") {
      this.failConnection(new Error(state.failure?.message ?? "terminal connection failed"));
    }
  }

  private handlePayload(value: unknown): void {
    const frame = parseRelayV3RpcFrame(value);
    if (frame) {
      this.bridges.get(frame.bridge_session_id)?.adapter.receive(frame);
      return;
    }
    const ack = parseRelayV3RpcFrameAck(value);
    if (ack) {
      this.bridges.get(ack.bridge_session_id)?.adapter.receive(ack);
      return;
    }
    const payload = parseRelayV3AppPayload(value);
    if (!payload) return;
    switch (payload.zcode_type) {
      case "bootstrap-response":
        this.workspaces = payload.workspaces;
        this.pendingBootstrap?.(payload.workspaces);
        this.pendingBootstrap = null;
        this.options.onStatusChanged?.(this.getStatus());
        return;
      case "workspace-list-response":
      case "workspace-list-updated":
        this.workspaces = payload.workspaces;
        this.options.onStatusChanged?.(this.getStatus());
        return;
      case "workspace-bridge-ready": {
        const pending = this.pendingBridge;
        if (!pending || payload.bridge_session_id !== pending.bridgeSessionId) return;
        this.pendingBridge = null;
        this.attachBridge(pending, payload.bridge_generation);
        return;
      }
      case "workspace-bridge-error": {
        const pending = this.pendingBridge;
        this.pendingBridge = null;
        pending?.reject(new Error(`workspace bridge error: ${payload.code}`));
        return;
      }
      case "bridge-degraded": {
        const bridgeSessionId = payload.bridge_session_id;
        if (!bridgeSessionId) return;
        const bridge = this.bridges.get(bridgeSessionId);
        if (bridge) {
          this.bridges.delete(bridgeSessionId);
          bridge.adapter.dispose();
          bridge.port.close();
          this.options.onStatusChanged?.(this.getStatus());
        }
        return;
      }
      default:
        return;
    }
  }

  private attachBridge(
    pending: {
      bridgeSessionId: string;
      workspaceKey: string;
      resolve: (session: RelayV3TerminalBridgeSession) => void;
    },
    bridgeGeneration: number,
  ): void {
    const { bridgeSessionId, workspaceKey, resolve } = pending;
    const channel = this.options.createMessageChannel?.() ?? new MessageChannelMain();
    const adapter = new RelayV3AcknowledgedRpc({
      bridgeSessionId,
      sendPayload: (frame) => {
        this.transportCore?.send(frame as unknown as Record<string, unknown>);
      },
      onMessage: (message) => {
        const decoded = decodeRelayV3BridgePortMessage(message);
        if (!decoded) return;
        if (decoded.kind === "rpc") {
          channel.port1.postMessage(new Uint8Array(decoded.bytes));
        } else {
          channel.port1.postMessage({
            __zcodeRpcControl: "connection-flow-v1",
            state: decoded.state,
          });
        }
      },
      onDegraded: () => {
        const bridge = this.bridges.get(bridgeSessionId);
        if (bridge) {
          this.bridges.delete(bridgeSessionId);
          bridge.adapter.dispose();
          bridge.port.close();
        }
      },
    });
    this.bridges.set(bridgeSessionId, { adapter, port: channel.port1 });
    channel.port1.on("message", (event) => {
      const message = relayV3BridgePortEventToMessage(event.data);
      if (message) adapter.send(encodeRelayV3BridgePortMessage(message));
    });
    channel.port1.once("close", () => {
      const bridge = this.bridges.get(bridgeSessionId);
      if (bridge) {
        this.bridges.delete(bridgeSessionId);
        bridge.adapter.dispose();
      }
    });
    channel.port1.start();
    const session: RelayV3TerminalBridgeSession = {
      bridgeSessionId,
      workspaceKey,
      bridgeGeneration,
      port: channel.port1,
    };
    this.options.deliverBridgePort(session);
    resolve(session);
  }

  private async openSocket(baseUrl: string): Promise<RelayV3TransportSocket> {
    const access = await this.options.account.getAccessToken();
    if (!access) throw new RelayV3ConnectionError("auth-required", false);
    const client = new RelayV3HttpClient({ baseUrl, fetch: this.options.fetchImpl });
    const { token } = await client.request("relayToken", { bearer: access }, { role: "terminal" });
    const wsOrigin = baseUrl.replace(/^http/, "ws");
    const url = `${wsOrigin}${RELAY_V3_WS_PATH}?token=${encodeURIComponent(token)}`;
    return await new Promise<RelayV3TransportSocket>((resolve, reject) => {
      const socket = new WebSocket(url);
      const failTimer = setTimeout(() => {
        socket.terminate();
        reject(new RelayV3ConnectionError("relay-unavailable", true));
      }, 15_000);
      socket.once("open", () => {
        clearTimeout(failTimer);
        resolve({
          send: (text) => socket.send(text),
          close: () => socket.close(),
          onMessage: (listener) => {
            const handler = (data: WebSocket.RawData) => listener(data.toString());
            socket.on("message", handler);
            return () => socket.off("message", handler);
          },
          onClose: (listener) => {
            const handler = () => listener();
            socket.once("close", handler);
            return () => socket.off("close", handler);
          },
        });
      });
      socket.once("error", (error) => {
        clearTimeout(failTimer);
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }
}
