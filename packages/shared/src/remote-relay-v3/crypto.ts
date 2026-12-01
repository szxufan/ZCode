import { gcm } from "@noble/ciphers/aes";
import { x25519 } from "@noble/curves/ed25519";
import { hmac } from "@noble/hashes/hmac";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha256";

import {
  RELAY_V3_ENVELOPE_ALG,
  RELAY_V3_ENVELOPE_VERSION,
  parseRelayV3Envelope,
  type RelayV3Envelope,
} from "./contract.js";

// Relay V3 端到端加密（docs/relay-server/relay-v3-design.md §4）。
// 与 OpenBitFun device_crypto.rs 同构：X25519 static-static ECDH + HKDF-SHA256
// （公钥排序对称化）+ AES-256-GCM。密钥生成、派生、加解密全部在各端完成，
// relay 进程不引入任何加密依赖（§4.1）；纯 JS 实现，Node 与浏览器同一份代码。

export const RELAY_V3_KDF_SALT = "ZCode Relay V3 device key v1";
const RELAY_V3_KID_DOMAIN = "ZCode Relay V3 kid v1";
const RELAY_V3_PAIRING_PROOF_DOMAIN = "ZCode Relay V3 pairing proof v1";
export const RELAY_V3_PAIRING_SECRET_BYTES = 32;
const RELAY_V3_PAIRING_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const RELAY_V3_PUBLIC_KEY_BYTES = 32;
export const RELAY_V3_NONCE_BYTES = 12;
export const RELAY_V3_SESSION_KEY_BYTES = 32;

/** 设备密钥指纹：SHA-256(域分隔 ‖ 公钥) 前 8 字节 hex（§4.5 kid）。 */
export function relayV3KeyId(publicKey: Uint8Array): string {
  const domain = new TextEncoder().encode(RELAY_V3_KID_DOMAIN);
  const input = new Uint8Array(domain.length + publicKey.length);
  input.set(domain);
  input.set(publicKey, domain.length);
  const digest = sha256(input);
  let hex = "";
  for (let index = 0; index < 8; index += 1) {
    hex += (digest[index] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

/** 从设备目录返回的 Base64URL 公钥计算展示/核对用指纹；非法公钥返回 null。 */
export function relayV3DeviceFingerprint(publicKeyB64: string): string | null {
  try {
    const bytes = decodeRelayV3Base64Url(publicKeyB64);
    return bytes.length === RELAY_V3_PUBLIC_KEY_BYTES ? relayV3KeyId(bytes) : null;
  } catch {
    return null;
  }
}

export interface RelayV3KeyPair {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
}

/** 生成本地 X25519 静态/一次性密钥对；私钥永不出端（§4.2）。 */
export function generateRelayV3KeyPair(): RelayV3KeyPair {
  const privateKey = new Uint8Array(RELAY_V3_PUBLIC_KEY_BYTES);
  crypto.getRandomValues(privateKey);
  return { privateKey, publicKey: x25519.getPublicKey(privateKey) };
}

/** 校验 32-byte base64url pairing secret 格式；不判断该 secret 是否属于目标端。 */
export function isValidRelayV3PairingSecret(value: string): boolean {
  if (!RELAY_V3_PAIRING_SECRET_PATTERN.test(value)) return false;
  try {
    const decoded = decodeRelayV3Base64Url(value);
    return (
      decoded.length === RELAY_V3_PAIRING_SECRET_BYTES && encodeRelayV3Base64Url(decoded) === value
    );
  } catch {
    return false;
  }
}

/** 生成被控端到控制端带外分发的 pairing secret；仅内存保存，不经 relay。 */
export function generateRelayV3PairingSecret(): string {
  const secret = new Uint8Array(RELAY_V3_PAIRING_SECRET_BYTES);
  crypto.getRandomValues(secret);
  return encodeRelayV3Base64Url(secret);
}

/**
 * 计算 terminal 准入 proof：secret 不上 wire，proof 绑定目标 SID 与 terminal 公钥。
 * 这使 relay 不能把一次合法 proof 挪用到自己选择的公钥上。
 */
export function computeRelayV3PairingProof(
  secret: string,
  deviceSid: string,
  terminalPublicKeyB64: string,
): string | null {
  if (!isValidRelayV3PairingSecret(secret)) return null;
  try {
    const secretBytes = decodeRelayV3Base64Url(secret);
    const terminalPublicKey = decodeRelayV3Base64Url(terminalPublicKeyB64);
    if (terminalPublicKey.length !== RELAY_V3_PUBLIC_KEY_BYTES) return null;
    const sidBytes = new TextEncoder().encode(deviceSid);
    const message = new Uint8Array(
      RELAY_V3_PAIRING_PROOF_DOMAIN.length + 1 + sidBytes.length + 1 + terminalPublicKey.length,
    );
    let offset = 0;
    for (const chunk of [
      new TextEncoder().encode(RELAY_V3_PAIRING_PROOF_DOMAIN),
      new Uint8Array([0]),
      sidBytes,
      new Uint8Array([0]),
      terminalPublicKey,
    ]) {
      message.set(chunk, offset);
      offset += chunk.length;
    }
    return encodeRelayV3Base64Url(hmac(sha256, secretBytes, message));
  } catch {
    return null;
  }
}

/** 被控端在进入 matched 前校验 proof；缺失/畸形/不匹配都返回 false。 */
export function verifyRelayV3PairingProof(
  secret: string,
  deviceSid: string,
  terminalPublicKeyB64: string,
  pairingProof: string | undefined,
): boolean {
  if (!pairingProof || !RELAY_V3_PAIRING_SECRET_PATTERN.test(pairingProof)) return false;
  const expected = computeRelayV3PairingProof(secret, deviceSid, terminalPublicKeyB64);
  if (!expected) return false;
  try {
    const actual = decodeRelayV3Base64Url(pairingProof);
    const expectedBytes = decodeRelayV3Base64Url(expected);
    if (actual.length !== RELAY_V3_PAIRING_SECRET_BYTES) return false;
    // 拒绝 Base64URL 的非规范末位别名；MAC 比较固定长度、不提前返回。
    if (encodeRelayV3Base64Url(actual) !== pairingProof) return false;
    return constantTimeEqual(actual, expectedBytes);
  } catch {
    return false;
  }
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

function isAllZero(bytes: Uint8Array): boolean {
  for (const byte of bytes) if (byte !== 0) return false;
  return true;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    if (a[index] !== b[index]) return (a[index] ?? 0) - (b[index] ?? 0);
  }
  return a.length - b.length;
}

export type RelayV3CryptoFailureKind = "invalid-public-key" | "invalid-envelope" | "decrypt-failed";

const ENVELOPE_AAD_DOMAIN = "ZCode Relay V3 data v1:";
const textEncoder = new TextEncoder();

/**
 * 信封方向绑定 AAD：发送方用自己的角色、接收方用对端角色。这样 device 发出的
 * 密文被原样反射回 device 时会因 AAD 不匹配而解密失败，避免双向同构协议的反射/重放。
 */
export function relayV3EnvelopeAad(role: "device" | "terminal"): Uint8Array {
  return textEncoder.encode(`${ENVELOPE_AAD_DOMAIN}${role}`);
}

export class RelayV3CryptoError extends Error {
  constructor(readonly kind: RelayV3CryptoFailureKind) {
    super(kind);
    this.name = "RelayV3CryptoError";
  }
}

/**
 * 会话密钥派生（§4.3）：
 *   shared = X25519(本地私钥, 对端公钥)（拒绝全零等退化点）
 *   info   = sort_bytes(本地公钥 ‖ 对端公钥) —— 排序使两端得同一 key
 *   key    = HKDF-SHA256(salt="ZCode Relay V3 device key v1", ikm=shared, info) → 32B
 */
export function deriveRelayV3SessionKey(
  privateKey: Uint8Array,
  peerPublicKey: Uint8Array,
): Uint8Array {
  if (peerPublicKey.length !== RELAY_V3_PUBLIC_KEY_BYTES) {
    throw new RelayV3CryptoError("invalid-public-key");
  }
  let shared: Uint8Array;
  try {
    shared = x25519.getSharedSecret(privateKey, peerPublicKey);
  } catch {
    throw new RelayV3CryptoError("invalid-public-key");
  }
  if (isAllZero(shared)) throw new RelayV3CryptoError("invalid-public-key");
  const localPublicKey = x25519.getPublicKey(privateKey);
  const [first, second] =
    compareBytes(localPublicKey, peerPublicKey) <= 0
      ? [localPublicKey, peerPublicKey]
      : [peerPublicKey, localPublicKey];
  const info = new Uint8Array(RELAY_V3_PUBLIC_KEY_BYTES * 2);
  info.set(first);
  info.set(second, first.length);
  return hkdf(sha256, shared, new TextEncoder().encode(RELAY_V3_KDF_SALT), info, 32);
}

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export function encodeRelayV3Base64Url(bytes: Uint8Array): string {
  let result = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const byte0 = bytes[index] ?? 0;
    const byte1 = bytes[index + 1];
    const byte2 = bytes[index + 2];
    result += BASE64URL_ALPHABET[byte0 >> 2];
    result += BASE64URL_ALPHABET[((byte0 & 0x03) << 4) | ((byte1 ?? 0) >> 4)];
    if (byte1 === undefined) break;
    result += BASE64URL_ALPHABET[((byte1 & 0x0f) << 2) | ((byte2 ?? 0) >> 6)];
    if (byte2 === undefined) break;
    result += BASE64URL_ALPHABET[byte2 & 0x3f];
  }
  return result;
}

const BASE64URL_LOOKUP: Record<string, number> = {};
for (let index = 0; index < BASE64URL_ALPHABET.length; index += 1) {
  BASE64URL_LOOKUP[BASE64URL_ALPHABET[index]!] = index;
}

export function decodeRelayV3Base64Url(value: string): Uint8Array {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of value) {
    const digit = BASE64URL_LOOKUP[char];
    if (digit === undefined) throw new RelayV3CryptoError("invalid-envelope");
    buffer = (buffer << 6) | digit;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(bytes);
}

/** 加密明文为密文信封（§4.4/§4.5）；每条消息随机 12 字节 nonce，GCM tag 附在密文尾。 */
export function sealRelayV3Envelope(
  sessionKey: Uint8Array,
  plaintext: Uint8Array,
  kid: string,
  aad: Uint8Array = new Uint8Array(0),
): RelayV3Envelope {
  const nonce = new Uint8Array(RELAY_V3_NONCE_BYTES);
  crypto.getRandomValues(nonce);
  const ciphertext = gcm(sessionKey, nonce, aad).encrypt(plaintext);
  return {
    v: RELAY_V3_ENVELOPE_VERSION,
    alg: RELAY_V3_ENVELOPE_ALG,
    kid,
    nonce: encodeRelayV3Base64Url(nonce),
    ct: encodeRelayV3Base64Url(ciphertext),
  };
}

/**
 * 解密密文信封。未知 alg 或解密失败按协议错误抛出（transport 记录
 * decrypt-failed 并断开重建，不静默丢弃，§4.5）。
 */
export function openRelayV3Envelope(
  sessionKey: Uint8Array,
  envelope: unknown,
  aad: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const parsed = parseRelayV3Envelope(envelope);
  if (!parsed) throw new RelayV3CryptoError("invalid-envelope");
  const nonce = decodeRelayV3Base64Url(parsed.nonce);
  const ciphertext = decodeRelayV3Base64Url(parsed.ct);
  try {
    return gcm(sessionKey, nonce, aad).decrypt(ciphertext);
  } catch {
    throw new RelayV3CryptoError("decrypt-failed");
  }
}
