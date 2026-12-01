import { RelayV3HttpClient, type RelayV3HttpClientOptions } from "@zcode/shared/remote-relay-v3";

import { persistRelayV3DeviceSid } from "./relayV3DeviceIdentity.js";

// 注册与补偿删除的纯流程（§4.2/§5.2）：注册期间被打断或本地保存失败时必须
// 在远端补偿删除，避免新 SID 留下不可控设备记录。状态归属仍在 device manager。

export interface RelayV3DeviceRegistrationInput {
  baseUrl: string;
  accessToken: string;
  fetchImpl?: RelayV3HttpClientOptions["fetch"];
  deviceMid: string;
  publicKeyB64: string;
  configDir?: string;
  isAborted?: () => boolean;
  warn: (message: string, fields?: Record<string, unknown>) => void;
}

async function compensateDelete(
  input: RelayV3DeviceRegistrationInput,
  deviceSid: string,
): Promise<void> {
  const client = new RelayV3HttpClient({ baseUrl: input.baseUrl, fetch: input.fetchImpl });
  try {
    await client.request("delete", { bearer: input.accessToken }, { device_sid: deviceSid });
  } catch (deleteError) {
    input.warn("relay-v3 compensate delete failed", { deleteError });
  }
}

export async function registerRelayV3Device(
  input: RelayV3DeviceRegistrationInput,
): Promise<string> {
  const client = new RelayV3HttpClient({ baseUrl: input.baseUrl, fetch: input.fetchImpl });
  if (input.isAborted?.()) throw new Error("relay-v3 registration aborted");
  const device = await client.request(
    "register",
    { bearer: input.accessToken },
    { device_mid: input.deviceMid, public_key: input.publicKeyB64 },
  );
  // 注册期间 stop/登出/切换地址：新 SID 不得落盘；切地址后旧 relay 的 SID 会失效。
  if (input.isAborted?.()) {
    await compensateDelete(input, device.device_sid);
    throw new Error("relay-v3 registration aborted");
  }
  try {
    persistRelayV3DeviceSid(device.device_sid, input.configDir);
  } catch (error) {
    await compensateDelete(input, device.device_sid);
    throw error;
  }
  return device.device_sid;
}
