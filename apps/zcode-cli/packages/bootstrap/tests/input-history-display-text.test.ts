// 输入历史记录用户原文（docs/specs/composer-custom-command-inline-expansion.md）：
// 自定义命令在客户端展开后，sendInput 收到的是展开文本，displayText 才是用户输入。
// 修复原因：历史曾记录 promptInput.text，展开正文会进入上下方向键的历史回溯。
import { describe, expect, it, vi } from "vitest";
import { createInputFacade } from "../src/app/input-facade.js";

function makeFacade(kind: "started" | "queued") {
  const runtime = {
    getProjectId: vi.fn().mockReturnValue("project-1"),
    admitPrompt: vi
      .fn()
      .mockResolvedValue(
        kind === "started" ? { completion: Promise.resolve({}), kind, turnId: "turn-1" } : { kind },
      ),
  };
  const recordInputHistory = vi.fn().mockResolvedValue(null);
  const facade = createInputFacade({
    inputHistoryStore: {
      recordInputHistory,
      recallPreviousInputHistory: vi.fn().mockResolvedValue(null),
    } as never,
    logger: { warn: vi.fn() } as never,
    prepareUserExecutionBoundary: async () => {},
    runtime: runtime as never,
    sessionId: "s1" as never,
    traceContext: { traceId: "trace-1" } as never,
  });
  return { facade, recordInputHistory, runtime };
}

describe("sendInput 输入历史", () => {
  it("带 displayText 时记录用户原文，而不是客户端展开后的命令正文", async () => {
    const { facade, recordInputHistory, runtime } = makeFacade("started");

    await facade.sendInput("请审查 login module。", { displayText: "/review login module" });

    expect(runtime.admitPrompt).toHaveBeenCalledWith(
      "请审查 login module。",
      undefined,
      expect.objectContaining({ displayInput: "/review login module" }),
    );
    expect(recordInputHistory).toHaveBeenCalledTimes(1);
    expect(recordInputHistory).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "prompt", text: "/review login module" }),
    );
  });

  it("没有 displayText 时仍记录发送的文本", async () => {
    const { facade, recordInputHistory } = makeFacade("started");

    await facade.sendInput("普通输入");

    expect(recordInputHistory).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "prompt", text: "普通输入" }),
    );
  });

  it("忙碌时入队（steered_input）同样记录用户原文", async () => {
    const { facade, recordInputHistory } = makeFacade("queued");

    await facade.sendInput("执行部署。", { displayText: "/deploy prod" });

    expect(recordInputHistory).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "steered_input", text: "/deploy prod" }),
    );
  });
});
