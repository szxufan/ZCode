// CMDX：输入框内展开自定义命令（docs/specs/composer-custom-command-inline-expansion.md）。
// manual-review/pending。`/` 面板选中用户命令后正文直接写进输入框并可编辑；手打 `/名字 参数`
// 在客户端发送前展开，会话里仍显示原文。远程 workspace 的场景（CMDX-03）依赖 SSH/Docker harness，
// 见 remote/execution/manual-review/pending/conversation-session-remote-custom-command-inline-expansion。
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_WORKSPACE, clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import {
  countUpstreamRequestsContaining,
  getUpstreamRequestEvidence,
  waitForUpstreamRequest,
} from "#e2e/helpers/conversation-session-network";
import { startDraftFromProject } from "#e2e/helpers/project-sidebar";
import {
  assertVisibleV4UserMessagesNotContaining,
  clickV4QueueItemSendNow,
  clickV4Send,
  clickV4SlashOption,
  getV4ComposerText,
  getV4Messages,
  getV4QueueItems,
  getV4SlashOptionIds,
  hasV4SlashPanel,
  prepareV4ConversationE2E,
  sendV4Prompt,
  setV4ComposerText,
  waitForV4AssistantMessageContaining,
  waitForV4Pane,
  waitForV4QueueCount,
  waitForV4UserMessageContaining,
} from "#e2e/helpers/v4-conversation";

const CASE_TIMEOUT_MS = 180_000;
// 标题旁路与压缩请求不属于本例断言的模型请求。
const REQUEST_EXCLUDES = ["Generate a concise title", "CRITICAL: Respond with TEXT ONLY"];
const runId = Date.now();
const userCommandDir = join(getE2EAppDataPaths().homeDir, ".zcode", "commands");
const projectCommandDir = join(DEFAULT_WORKSPACE, ".zcode", "commands");
const inline = {
  name: `e2e-cmdx-inline-${runId}`,
  body: "Inline fixture: review $ARGUMENTS and check $1.",
};
const typed = {
  name: `e2e-cmdx-typed-${runId}`,
  body: "Typed fixture: review $ARGUMENTS, focusing on $1.",
};
const queued = {
  name: `e2e-cmdx-queued-${runId}`,
  body: "Queued fixture: deploy $ARGUMENTS.",
};
// 与保留名同名的用户命令：不能出现在 / 面板，也不能被展开。
const SHADOW_BODY = "SHADOW_MARKER: this user command must never be offered or expanded.";
// 正文以触发符结尾：写入后光标紧跟其后，不能被当成新的 slash / skill / 引用查询。
const triggerTails = ["/preview-target", "$ARGUMENTS", "@reviewer"].map((tail, index) => ({
  body: `Trigger fixture.\n${tail}`,
  name: `e2e-cmdx-tail-${index}-${runId}`,
  tail,
}));
const createdPaths: string[] = [];

describe("CMDX 输入框内展开自定义命令", () => {
  before(async function () {
    this.timeout(CASE_TIMEOUT_MS);
    await prepareV4ConversationE2E();

    // 文件在应用启动后写入：客户端目录靠面板打开时的按需刷新读到（spec「新鲜度」）。
    await writeUserCommand(
      inline.name,
      [
        "---",
        "description: E2E CMDX inline expansion",
        "skills: e2e-cmdx-skill",
        "argument-hint: [target]",
        "---",
        inline.body,
        "",
      ].join("\n"),
    );
    await writeUserCommand(
      typed.name,
      ["---", "description: E2E CMDX typed expansion", "---", typed.body, ""].join("\n"),
    );
    await writeUserCommand(
      queued.name,
      ["---", "description: E2E CMDX queued expansion", "---", queued.body, ""].join("\n"),
    );
    for (const item of triggerTails) {
      await writeUserCommand(
        item.name,
        ["---", "description: E2E CMDX trigger tail", "---", item.body, ""].join("\n"),
      );
    }
    for (const name of ["goal", "plan"]) {
      await writeCommand(
        join(projectCommandDir, `${name}.md`),
        ["---", `description: E2E CMDX shadow ${name}`, "---", SHADOW_BODY, ""].join("\n"),
      );
    }
  });

  beforeEach(async function () {
    this.timeout(CASE_TIMEOUT_MS);
    await startDraftFromProject(DEFAULT_WORKSPACE);
  });

  after(async () => {
    await Promise.all(createdPaths.map((path) => rm(path, { force: true })));
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("CMDX-01：面板选中用户命令后在输入框内展开，可编辑；发送的是改后的正文", async function () {
    this.timeout(CASE_TIMEOUT_MS);

    await waitForSlashOption(inline.name);
    await clickV4SlashOption(`slash:${inline.name}`);

    // 展开文本 = skills 提示行 + 正文：不带 Agent 侧的命令头，占位符原样保留。
    const expanded = await waitForComposerTextContaining(
      inline.body,
      "选中后输入框没有展开命令正文",
    );
    expect(expanded).toContain("Required skills: `e2e-cmdx-skill`.");
    expect(expanded).toContain(
      "Before following the command body, call the Skill tool for `e2e-cmdx-skill`.",
    );
    expect(expanded).not.toContain("Run custom command");
    expect(expanded).not.toContain("Command source");
    expect(expanded).not.toContain(`/${inline.name}`);
    // 选中只写入输入框，不发送。
    expect(await countUpstreamRequestsContaining("Inline fixture")).toBe(0);

    // 光标停在文末：直接续打就是在展开文本上修改。
    await browser.keys(" then summarize E2E_CMDX_EDIT");
    await waitForComposerTextContaining("E2E_CMDX_EDIT", "展开文本上续打的修改没有进入输入框");

    await clickV4Send();
    await waitForUpstreamRequest(
      { includes: [inline.body, "E2E_CMDX_EDIT"], excludes: REQUEST_EXCLUDES },
      "发送的内容不是编辑后的展开正文",
      60_000,
    );
    const request = await readRequestIncluding(["E2E_CMDX_EDIT"]);
    const lastUserMessage = lastUserMessageText(request);
    expect(lastUserMessage).toContain(`${inline.body} then summarize E2E_CMDX_EDIT`);
    expect(lastUserMessage).toContain("Before following the command body, call the Skill tool for");
    expect(lastUserMessage).not.toContain("Run custom command");
    await waitForV4UserMessageContaining("E2E_CMDX_EDIT");
    await waitForV4AssistantMessageContaining("E2E_CMDX_INLINE_DONE", 60_000);
    await waitForV4Pane((snapshot) => !snapshot.canStop, "CMDX-01 没有回到 idle", 60_000);
  });

  it("CMDX-02：手打 /名字 参数 直接发送，模型收到替换后的正文，会话里显示原文", async function () {
    this.timeout(CASE_TIMEOUT_MS);

    await waitForSlashOption(typed.name);
    const typedText = `/${typed.name} E2E_CMDX_LOGIN module`;
    await sendV4Prompt(typedText);

    await waitForUpstreamRequest(
      {
        includes: ["Typed fixture: review E2E_CMDX_LOGIN module, focusing on E2E_CMDX_LOGIN."],
        excludes: REQUEST_EXCLUDES,
      },
      "手打命令没有在发送前展开",
      60_000,
    );
    const lastUserMessage = lastUserMessageText(
      await readRequestIncluding(["focusing on E2E_CMDX_LOGIN"]),
    );
    expect(lastUserMessage).not.toContain("Run custom command");
    expect(lastUserMessage).not.toContain("Command source");
    expect(lastUserMessage).not.toContain(`/${typed.name}`);

    // displayText：会话气泡显示原文，而不是展开后的正文。气泡把 `/名字 参数` 渲染成命令标签，
    // 显示名首字母大写且不带斜杠（如 `E2e-Cmdx-Typed-… E2E_CMDX_LOGIN module`），按大小写不敏感匹配。
    await waitForUserMessageMatching(
      new RegExp(`${typed.name}\\s+e2e_cmdx_login module`, "i"),
      "会话气泡没有显示手打的命令原文",
    );
    await assertVisibleV4UserMessagesNotContaining("Typed fixture: review");
    await waitForV4AssistantMessageContaining("E2E_CMDX_TYPED_DONE", 60_000);
    await waitForV4Pane((snapshot) => !snapshot.canStop, "CMDX-02 没有回到 idle", 60_000);
  });

  it("CMDX-04：Agent 忙时手打命令同样在发送前展开，排队项与模型请求都是展开文本", async function () {
    this.timeout(CASE_TIMEOUT_MS);

    await waitForSlashOption(queued.name);
    await sendV4Prompt("E2E_CMDX_SLOW 慢慢回答");
    await waitForV4Pane(
      (snapshot) =>
        snapshot.canStop && snapshot.sessionId !== "draft" && snapshot.sessionId !== null,
      "首轮没有进入 running",
      45_000,
    );

    await sendV4Prompt(`/${queued.name} E2E_CMDX_STAGING`);
    await waitForV4QueueCount(1, 30_000);
    const [item] = await getV4QueueItems();
    expect(item).toBeDefined();
    // 已知限制（spec「不在本次范围」）：排队项显示展开文本，不保留 `/名字` 原文。
    expect(item!.text).toContain("Queued fixture: deploy E2E_CMDX_STAGING.");
    expect(item!.text).not.toContain(`/${queued.name}`);

    expect(await clickV4QueueItemSendNow(item!.queueItemId)).toBe(true);
    await waitForUpstreamRequest(
      { includes: ["Queued fixture: deploy E2E_CMDX_STAGING."], excludes: REQUEST_EXCLUDES },
      "立即发送的排队命令没有以展开文本到达模型",
      60_000,
    );
    await waitForV4AssistantMessageContaining("E2E_CMDX_QUEUED_DONE", 60_000);
    await waitForV4Pane((snapshot) => !snapshot.canStop, "CMDX-04 没有回到 idle", 60_000);
  });

  it("CMDX-05：内置命令与 App 命令仍写入标签；与保留名同名的用户命令不出现", async function () {
    this.timeout(CASE_TIMEOUT_MS);

    await setV4ComposerText("/goal");
    await browser.waitUntil(async () => (await getV4SlashOptionIds()).includes("slash:goal"), {
      timeout: 15_000,
      timeoutMsg: "/ 面板没有出现内置 /goal",
    });
    // goal.md 用户命令被过滤：同名候选只有一个，来自 Agent 目录。
    expect(
      (await getV4SlashOptionIds()).filter((optionId) => optionId.toLowerCase() === "slash:goal"),
    ).toHaveLength(1);
    await clickV4SlashOption("slash:goal");
    const goalText = await waitForComposerTextContaining("goal", "选中 /goal 后输入框没有写入标签");
    expect(goalText).not.toContain("SHADOW_MARKER");

    await setV4ComposerText("/plan");
    await browser.waitUntil(async () => (await getV4SlashOptionIds()).includes("app-slash:plan"), {
      timeout: 15_000,
      timeoutMsg: "/ 面板没有出现 App 命令 /plan",
    });
    // plan.md 用户命令不进客户端目录：没有 slash:plan 候选。
    expect(await getV4SlashOptionIds()).not.toContain("slash:plan");

    await setV4ComposerText("");
  });

  it("CMDX-06：应用打开期间新建或修改的命令文件，重新打开 / 面板即可见，展开的是当前正文", async function () {
    this.timeout(CASE_TIMEOUT_MS);

    const lateName = `e2e-cmdx-late-${runId}`;
    await writeUserCommand(
      lateName,
      ["---", "description: E2E CMDX late command", "---", "Late fixture $ARGUMENTS.", ""].join(
        "\n",
      ),
    );
    await writeUserCommand(
      queued.name,
      [
        "---",
        "description: E2E CMDX queued expansion",
        "---",
        "Queued fixture v2: $ARGUMENTS.",
        "",
      ].join("\n"),
    );

    // 面板每次打开校验目录新鲜度：反复开关面板，直到读到刚写入和刚修改的命令。
    await waitForSlashOption(lateName);
    await clickV4SlashOption(`slash:${lateName}`);
    await waitForComposerTextContaining("Late fixture $ARGUMENTS.", "新建的命令没有在输入框内展开");

    await waitForSlashOption(queued.name);
    await clickV4SlashOption(`slash:${queued.name}`);
    await waitForComposerTextContaining("Queued fixture v2: $ARGUMENTS.", "展开的是修改前的旧正文");
  });

  it("CMDX-07：展开文本以触发符结尾时，选中后面板不会重新打开", async function () {
    this.timeout(CASE_TIMEOUT_MS);

    // 正文常以 `$ARGUMENTS`、`@xxx`、`/xxx` 结尾，写入后光标紧跟其后。之后的 focus 等只改选区的
    // 更新不能把它当成新的 slash / skill / 引用查询；用户修改这段文本后才恢复正常的触发行为。
    for (const item of triggerTails) {
      await waitForSlashOption(item.name);
      await clickV4SlashOption(`slash:${item.name}`);
      await waitForComposerTextContaining(item.tail, `${item.tail}: 没有在输入框内展开`);
      // 写入后面板要到下一帧（focus）才可能重开，稳定一会儿再读。
      await browser.pause(1500);
      if (await hasV4SlashPanel()) {
        throw new Error(`${item.tail}: 展开后候选面板重新打开`);
      }
      expect(await getV4ComposerText()).toBe(item.body);
    }
  });
});

async function writeUserCommand(name: string, body: string): Promise<string> {
  return writeCommand(join(userCommandDir, `${name}.md`), body);
}

async function writeCommand(path: string, body: string): Promise<string> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, body, "utf8");
  createdPaths.push(path);
  return path;
}

/**
 * 等命令出现在 / 面板，并让面板停在打开、候选就绪的状态。
 * 客户端目录在面板打开时按需重读，距上次读取不足 5 秒不重复；这里反复开关面板直到候选出现。
 */
async function waitForSlashOption(commandName: string, timeout = 30_000) {
  const optionId = `slash:${commandName}`;
  await browser.waitUntil(
    async () => {
      await setV4ComposerText(`/${commandName}`);
      if ((await getV4SlashOptionIds()).includes(optionId)) return true;
      await setV4ComposerText("");
      return false;
    },
    { timeout, timeoutMsg: `/ 面板没有出现命令候选: ${optionId}` },
  );
}

async function waitForComposerTextContaining(
  expected: string,
  timeoutMsg: string,
  timeout = 15_000,
): Promise<string> {
  let latest: string | null = null;
  await browser.waitUntil(
    async () => {
      latest = await getV4ComposerText();
      return (latest ?? "").includes(expected);
    },
    { timeout, timeoutMsg: `${timeoutMsg}; latest=${JSON.stringify(latest)}` },
  );
  return latest ?? "";
}

/** 等某条用户消息的可见文本匹配正则；失败时带上最近读到的消息，便于区分「没发送」和「渲染不符」。 */
async function waitForUserMessageMatching(pattern: RegExp, timeoutMsg: string, timeout = 60_000) {
  let latest: Awaited<ReturnType<typeof getV4Messages>> = [];
  await browser.waitUntil(
    async () => {
      latest = await getV4Messages("user");
      return latest.some((message) => pattern.test(message.text));
    },
    { timeout, timeoutMsg: `${timeoutMsg}; latest=${JSON.stringify(latest)}` },
  );
}

/** 读最近一条命中 marker 的模型请求（排除标题旁路与压缩请求）。 */
async function readRequestIncluding(markers: string[]) {
  const evidence = await getUpstreamRequestEvidence({
    includes: markers,
    excludes: REQUEST_EXCLUDES,
  });
  return evidence.at(-1);
}

/** 模型请求里最后一条 user 消息的文本：展开后的命令正文应当出现在这里。 */
function lastUserMessageText(request: { requestJson?: unknown } | undefined): string {
  const messages = (
    request?.requestJson as { messages?: Array<{ role?: string; content?: unknown }> } | null
  )?.messages;
  const lastUser = [...(messages ?? [])].reverse().find((message) => message.role === "user");
  return typeof lastUser?.content === "string"
    ? lastUser.content
    : JSON.stringify(lastUser?.content ?? null);
}
