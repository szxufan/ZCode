import { describe, expect, it } from "vitest";

import {
  computeRelayV3PairingProof,
  encodeRelayV3Base64Url,
  generateRelayV3KeyPair,
  generateRelayV3PairingSecret,
  isValidRelayV3PairingSecret,
  verifyRelayV3PairingProof,
} from "@zcode/shared/remote-relay-v3";

// pairing proof 是桌面互控的 terminal 准入信任锚；relay 只透传 proof，不持有 secret。

describe("Relay V3 pairing secret/proof", () => {
  const secret = generateRelayV3PairingSecret();
  const deviceSid = "d_pairing_test";
  const terminalPublicKey = encodeRelayV3Base64Url(generateRelayV3KeyPair().publicKey);

  it("生成 43 字符 base64url secret，格式校验拒绝畸形输入", () => {
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isValidRelayV3PairingSecret(secret)).toBe(true);
    expect(isValidRelayV3PairingSecret("short")).toBe(false);
    expect(isValidRelayV3PairingSecret("!".repeat(43))).toBe(false);
  });

  it("proof 对相同输入确定，且绑定 secret / deviceSid / terminal 公钥", () => {
    const proof = computeRelayV3PairingProof(secret, deviceSid, terminalPublicKey);
    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(computeRelayV3PairingProof(secret, deviceSid, terminalPublicKey)).toBe(proof);
    expect(
      computeRelayV3PairingProof(generateRelayV3PairingSecret(), deviceSid, terminalPublicKey),
    ).not.toBe(proof);
    expect(computeRelayV3PairingProof(secret, "d_other", terminalPublicKey)).not.toBe(proof);
    const otherKey = encodeRelayV3Base64Url(generateRelayV3KeyPair().publicKey);
    expect(computeRelayV3PairingProof(secret, deviceSid, otherKey)).not.toBe(proof);
  });

  it("校验缺失/错误/畸形 proof 均拒绝，正确 proof 通过", () => {
    const proof = computeRelayV3PairingProof(secret, deviceSid, terminalPublicKey)!;
    expect(verifyRelayV3PairingProof(secret, deviceSid, terminalPublicKey, proof)).toBe(true);
    expect(verifyRelayV3PairingProof(secret, deviceSid, terminalPublicKey, undefined)).toBe(false);
    expect(verifyRelayV3PairingProof(secret, "d_other", terminalPublicKey, proof)).toBe(false);
    expect(verifyRelayV3PairingProof(secret, deviceSid, "short", proof)).toBe(false);
    expect(verifyRelayV3PairingProof(secret, deviceSid, terminalPublicKey, "bad!")).toBe(false);
  });

  it("拒绝解码后相同但非规范的 Base64URL 末位别名", () => {
    const proof = computeRelayV3PairingProof(secret, deviceSid, terminalPublicKey)!;
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const lastIndex = alphabet.indexOf(proof.at(-1)!);
    const alias = `${proof.slice(0, -1)}${alphabet[lastIndex ^ 1]}`;
    expect(alias).not.toBe(proof);
    expect(verifyRelayV3PairingProof(secret, deviceSid, terminalPublicKey, alias)).toBe(false);
  });
});
