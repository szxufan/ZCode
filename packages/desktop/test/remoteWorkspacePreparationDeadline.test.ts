import { describe, expect, it, vi } from "vitest";
import {
  REMOTE_WORKSPACE_DIRECTORY_UNAVAILABLE_ERROR_CODE,
  REMOTE_WORKSPACE_DIRECTORY_UNRESPONSIVE_ERROR_CODE,
} from "@zcode/shared";
import type { IFileService } from "@zcode/services";
import {
  bindRemoteWorkspaceIdentityWithDeadline,
  prepareRemoteWorkspaceIdentity,
  type RemoteWorkspaceIdentityInput,
} from "../src/host/remoteWorkspacePreparation.js";

const INPUT: RemoteWorkspaceIdentityInput = {
  workspacePath: "/home/dev/project",
  stableWorkspaceIdentity: "remote:server:00000000-0000-4000-8000-000000000000:/home/dev/project",
};

function never(): Promise<never> {
  return new Promise(() => undefined);
}

describe("远程项目目录无响应截止", () => {
  it("直接身份登记超过截止时间时报无响应错误并可重试", async () => {
    const bind = vi.fn(async () => await never());

    await expect(
      bindRemoteWorkspaceIdentityWithDeadline(INPUT, bind, { timeoutMs: 20 }),
    ).rejects.toMatchObject({
      code: REMOTE_WORKSPACE_DIRECTORY_UNRESPONSIVE_ERROR_CODE,
      retryable: true,
    });
    expect(bind).toHaveBeenCalledTimes(1);
  });

  it("截止内完成时透传结果，并把合并后的截止信号交给登记操作", async () => {
    const bind = vi.fn(async (input: RemoteWorkspaceIdentityInput) => {
      expect(input.signal).toBeDefined();
    });

    await expect(
      bindRemoteWorkspaceIdentityWithDeadline(INPUT, bind, { timeoutMs: 1_000 }),
    ).resolves.toBeUndefined();
    expect(bind).toHaveBeenCalledTimes(1);
  });

  it("调用方已取消时登记操作立即中止，不等截止", async () => {
    const controller = new AbortController();
    controller.abort();
    const bind = vi.fn(async (input: RemoteWorkspaceIdentityInput) => {
      input.signal?.throwIfAborted();
    });

    await expect(
      bindRemoteWorkspaceIdentityWithDeadline({ ...INPUT, signal: controller.signal }, bind, {
        timeoutMs: 60_000,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("连接阶段 prepare：远端 readdir 挂起时截止报无响应，登记不被调用", async () => {
    const fileService = { readdir: vi.fn(async () => await never()) } as unknown as Pick<
      IFileService,
      "readdir"
    >;
    const bind = vi.fn(async () => undefined);

    await expect(
      prepareRemoteWorkspaceIdentity(fileService, INPUT, bind, { timeoutMs: 20 }),
    ).rejects.toMatchObject({ code: REMOTE_WORKSPACE_DIRECTORY_UNRESPONSIVE_ERROR_CODE });
    expect(bind).not.toHaveBeenCalled();
  });

  it("目录缺失时快速报目录不可用，不发登记", async () => {
    const fileService = {
      readdir: vi.fn(async () => {
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      }),
    } as unknown as Pick<IFileService, "readdir">;
    const bind = vi.fn(async () => undefined);

    await expect(
      prepareRemoteWorkspaceIdentity(fileService, INPUT, bind, { timeoutMs: 1_000 }),
    ).rejects.toMatchObject({ code: REMOTE_WORKSPACE_DIRECTORY_UNAVAILABLE_ERROR_CODE });
    expect(bind).not.toHaveBeenCalled();
  });
});
