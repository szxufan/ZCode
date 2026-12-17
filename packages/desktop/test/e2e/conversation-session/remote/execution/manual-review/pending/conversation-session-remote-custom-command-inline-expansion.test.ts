// CMDX-03：远程 workspace 下本机的用户命令直接出现在 / 面板，并可在输入框内展开
// （docs/specs/composer-custom-command-inline-expansion.md 验收场景 3）。
// manual-review/pending：依赖 SSH + Docker 远程 harness（ZCODE_E2E_SSH_*），本机无法回放验证。
// 不接模型 provider：只断言客户端侧的面板目录与输入框展开；展开文本到达模型的链路由
// composer/conversation-session-custom-command-inline-expansion 的 CMDX-01/02 覆盖。
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { clearAppData, getE2EAppDataPaths } from "#e2e/helpers/desktop-app";
import {
  connectSSHWorkspace,
  prepareSSHConnectionPage,
  readSSHRuntimeConfig,
} from "#e2e/helpers/ssh-remote-p0";
import {
  clickV4SlashOption,
  getV4ComposerText,
  getV4SlashOptionIds,
  prepareV4ConversationE2E,
  setV4ComposerText,
} from "#e2e/helpers/v4-conversation";

const CASE_MARKER = "E2E_CMDX_03_REMOTE";
const LOCAL_BODY = "Remote fixture: local user command $ARGUMENTS.";
const commandName = `e2e-cmdx-remote-${Date.now()}`;
// 本机 ~/.zcode/commands：远端主机上没有这个文件，候选只能来自客户端目录里的本机用户级命令。
const commandPath = join(getE2EAppDataPaths().homeDir, ".zcode", "commands", `${commandName}.md`);

describe(`${CASE_MARKER}: 远程 workspace 使用本机用户命令`, () => {
  before(async () => {
    await mkdir(join(commandPath, ".."), { recursive: true });
    await writeFile(
      commandPath,
      [
        "---",
        "description: E2E CMDX remote local-user command",
        "argument-hint: [target]",
        "---",
        LOCAL_BODY,
        "",
      ].join("\n"),
      "utf8",
    );
  });

  after(async () => {
    await rm(commandPath, { force: true });
    await browser.electron.restoreAllMocks();
    await clearAppData();
  });

  it("CMDX-03 远程项目的 / 面板出现本机用户命令，选中后在输入框内展开", async function () {
    this.timeout(20 * 60_000);
    const config = readSSHRuntimeConfig(CASE_MARKER);
    const workspacePath = config.workspacePaths[0];

    await prepareSSHConnectionPage(CASE_MARKER);
    await prepareV4ConversationE2E({ skipProvider: true });
    await connectSSHWorkspace({ caseMarker: CASE_MARKER, config, workspacePath });

    await waitForSlashOption(commandName);
    await clickV4SlashOption(`slash:${commandName}`);
    await browser.waitUntil(async () => (await getV4ComposerText()) === LOCAL_BODY, {
      timeout: 15_000,
      timeoutMsg: `${CASE_MARKER}: 远程 workspace 里本机用户命令没有在输入框内展开`,
    });
  });
});

/**
 * 等命令出现在 / 面板，并让面板停在打开、候选就绪的状态。
 * 客户端目录在面板打开时按需重读，距上次读取不足 5 秒不重复；这里反复开关面板直到候选出现。
 */
async function waitForSlashOption(name: string, timeout = 30_000) {
  const optionId = `slash:${name}`;
  await browser.waitUntil(
    async () => {
      await setV4ComposerText(`/${name}`);
      if ((await getV4SlashOptionIds()).includes(optionId)) return true;
      await setV4ComposerText("");
      return false;
    },
    { timeout, timeoutMsg: `${CASE_MARKER}: / 面板没有出现命令候选: ${optionId}` },
  );
}
