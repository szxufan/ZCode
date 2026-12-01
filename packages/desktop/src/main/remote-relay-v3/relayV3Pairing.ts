import {
  generateRelayV3PairingSecret,
  verifyRelayV3PairingProof,
  type RelayV3TransportCoreOptions,
} from "@zcode/shared/remote-relay-v3";

// 桌面互控带外配对事实（§6）：secret 只在被控端 main 内存中轮换与保存；
// UI 通过状态投影展示给本机用户，relay 永远拿不到 secret。proof 缺失是否
// 准入由 requirePairingProof 策略决定；一旦提交 proof 则必须验证通过。

export class RelayV3PairingSecretBox {
  private secret: string | null = null;

  /** 每次启动 transport 轮换；stop/dispose 后清空，网络重连不轮换。 */
  rotate(): string {
    this.secret = generateRelayV3PairingSecret();
    return this.secret;
  }

  get(): string | null {
    return this.secret;
  }

  clear(): void {
    this.secret = null;
  }
}

export function createRelayV3DevicePairingVerifier(options: {
  secretBox: RelayV3PairingSecretBox;
  getDeviceSid: () => string | null;
  isProofRequired: () => boolean;
}): NonNullable<RelayV3TransportCoreOptions["verifyPairing"]> {
  return ({ terminalPublicKey, pairingProof }) => {
    // 兼容模式允许无 proof 的旧手机 Web；一旦收到 proof 就必须有效，
    // 不能用“兼容模式”让畸形 proof 绕过校验。
    if (!pairingProof) return !options.isProofRequired();
    const secret = options.secretBox.get();
    const deviceSid = options.getDeviceSid();
    if (!secret || !deviceSid || !terminalPublicKey) return false;
    return verifyRelayV3PairingProof(secret, deviceSid, terminalPublicKey, pairingProof);
  };
}
