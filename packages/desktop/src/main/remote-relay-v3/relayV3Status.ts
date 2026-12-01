import type { RelayV3DesktopStatus, RelayV3KeyPair } from "@zcode/shared/remote-relay-v3";

import { buildRelayV3StatusQrUrl, resolveRelayV3QrBaseUrl } from "./relayV3Qr.js";

// 被控端状态投影的纯构造函数：从 manager 的运行态事实生成 renderer 可见快照。
// 不持有状态、不产生副作用；secret 仅作为副本交给本机 UI 展示。

export function buildRelayV3DesktopStatus(input: {
  phase: RelayV3DesktopStatus["phase"];
  restored: boolean;
  failure?: RelayV3DesktopStatus["failure"];
  account: RelayV3DesktopStatus["account"];
  deviceSid: string | null;
  deviceMid: string;
  pairingSecret: string | null;
  requirePairingProof: boolean;
  loginGateDismissed: boolean;
  endpointOrigin: string | null;
  staticPageBaseUrl: string | null;
  keyPair: RelayV3KeyPair | null;
  hostname?: string;
  appVersion?: string;
}): RelayV3DesktopStatus {
  const qrReady =
    (input.phase === "waiting" || input.phase === "active") && input.deviceSid !== null;
  const baseUrl = resolveRelayV3QrBaseUrl(input.endpointOrigin, input.staticPageBaseUrl);
  return {
    phase: input.phase,
    restored: input.restored,
    ...(input.failure ? { failure: input.failure } : {}),
    account: input.account,
    deviceSid: input.deviceSid,
    deviceMid: input.deviceMid,
    qrUrl: qrReady
      ? buildRelayV3StatusQrUrl({
          baseUrl,
          deviceSid: input.deviceSid,
          deviceMid: input.deviceMid,
          keyPair: input.keyPair,
          hostname: input.hostname,
          appVersion: input.appVersion,
        })
      : null,
    pairingSecret: input.pairingSecret,
    requirePairingProof: input.requirePairingProof,
    loginGateDismissed: input.loginGateDismissed,
    relayOrigin: input.endpointOrigin,
  };
}
