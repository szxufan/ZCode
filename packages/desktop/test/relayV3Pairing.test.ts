import { describe, expect, it } from "vitest";

import {
  computeRelayV3PairingProof,
  encodeRelayV3Base64Url,
  generateRelayV3KeyPair,
} from "@zcode/shared/remote-relay-v3";

import {
  createRelayV3DevicePairingVerifier,
  RelayV3PairingSecretBox,
} from "../src/main/remote-relay-v3/relayV3Pairing.js";

// 被控端 pairing proof 策略：缺 secret/错 proof 拒绝；仅兼容模式允许无 proof。

function createFixture() {
  const box = new RelayV3PairingSecretBox();
  const secret = box.rotate();
  const deviceSid = "d_pairing";
  const terminalPublicKey = encodeRelayV3Base64Url(generateRelayV3KeyPair().publicKey);
  const proof = computeRelayV3PairingProof(secret, deviceSid, terminalPublicKey)!;
  const verifier = (required: boolean) =>
    createRelayV3DevicePairingVerifier({
      secretBox: box,
      getDeviceSid: () => deviceSid,
      isProofRequired: () => required,
    });
  return { box, verifier, terminalPublicKey, proof };
}

describe("RelayV3DevicePairingVerifier", () => {
  it("有效 proof 通过，错误 proof 拒绝", () => {
    const { verifier, terminalPublicKey, proof } = createFixture();
    expect(verifier(true)({ terminalPublicKey, pairingProof: proof })).toBe(true);
    expect(verifier(false)({ terminalPublicKey, pairingProof: proof })).toBe(true);
    const wrongProof = `${proof[0] === "A" ? "B" : "A"}${proof.slice(1)}`;
    expect(verifier(true)({ terminalPublicKey, pairingProof: wrongProof })).toBe(false);
  });

  it("缺失 proof：兼容模式准入，强制模式拒绝；畸形 proof 不能借兼容模式绕过", () => {
    const { verifier, terminalPublicKey } = createFixture();
    expect(verifier(false)({ terminalPublicKey })).toBe(true);
    expect(verifier(true)({ terminalPublicKey })).toBe(false);
    expect(verifier(false)({ terminalPublicKey, pairingProof: "bad!" })).toBe(false);
  });

  it("stop 清空 secret 后，任何 proof 都拒绝", () => {
    const { box, verifier, terminalPublicKey, proof } = createFixture();
    box.clear();
    expect(verifier(false)({ terminalPublicKey })).toBe(true);
    expect(verifier(false)({ terminalPublicKey, pairingProof: proof })).toBe(false);
  });
});
