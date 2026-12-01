# Relay V3 自托管设计与架构

状态：P0 已实现（`relay-server/` 全量 + `packages/shared/src/remote-relay-v3/` 协议/加密模块 + `fake-relay-v3` fixture 与双跑一致性矩阵）；P1 已实现（桌面 device：`packages/desktop/src/main/remote-relay-v3/` 登录/身份/transport/manager + IPC 面、`packages/ui/src/remote-relay-v3/` 设置节、`AppSettings.relayV3` 字段、fake-relay 集成测试 `packages/desktop/test/relayV3DeviceManager.test.ts`）；P2 已实现（`packages/web` 新工程：`/remote/v4` 登录/设备列表/连接/会话页 + terminal 一次性密钥 transport + ChannelClient over E2E rpc-frame，产物交 `RELAY_STATIC_DIR` 托管，集成测试 `packages/web/test/terminalTransport.test.ts`；完整 v4 会话 UI 栈（SessionPane/Root）接入为后续增强，数据通路已完整）；P4 已实现（桌面控制端：`packages/desktop/src/main/remote-relay-v3/relayV3TerminalManager.ts` + IPC/端口投递 + `packages/ui/src/remote-relay-v3/useRelayV3Terminal.ts` 设备切换器，集成测试 `packages/desktop/test/relayV3TerminalManager.test.ts`；控制端任务首页/会话页宽屏布局复用 P2 同级数据通路，完整 Root 接入为后续增强）；R4 已实现（设备授权接入 + daemon transport + 分块帧数据面，spec 见 [relay-v3-data-plane.md](./relay-v3-data-plane.md)；R3 外壳退役随存量 daemon 升级推进，见 §9 R4）。本文是 Relay V3 的产品规则、协议契约、状态所有权与验收边界的 spec 源；实现后随行为变更同步更新。已落地的两处契约澄清：§5.2 auth_init 两角色均携带 `device_sid`；relay 在 `pair_status_ack` 中向 device 透传 `terminal_public_key`。

V3 是全新协议，**不兼容现有闭源 Relay V2**，不与 V2 共存或灰度迁移：客户端（桌面 main、手机 Web、Android 壳）一次性切换到 V3，V2 transport 与其 OAuth 登录链路在客户端切换完成后移除。本文不承担 V2 兼容义务，契约设计只以 V3 自身需求为准；V2 文档（[Relay V2 共享契约与配对](../web-remote-control/relay-v2-pairing.md)）仅作语义参考。

## 1. 背景与目标

### 背景

当前手机远控使用外部共享 Relay（Relay V2），契约定义在闭源 zcode-server 仓库（见 [Relay V2 共享契约与配对](../web-remote-control/relay-v2-pairing.md)）。存在两个结构性问题：

1. **消息明文过 relay**。V2 的 `data.payload` 以明文 JSON 透传，relay（及其运维方）可见任务内容、权限请求等全部业务数据。
2. **服务端不可控**。relay 实现、部署、账号体系（OAuth）均在仓库外，无法自部署、无法演进协议。

OpenBitFun（`C:\Users\xufan\Trae\OpenBitFun`）证明了替代形态可行：relay 只转发端到端加密的密文，账号（手机号+短信验证码）由 relay 自有，设备目录（含公钥）供同账号对端取用，relay 全程不见明文。

### 目标

- 仓库内新增自托管 relay：TypeScript + Fastify，代码位于根目录 `relay-server/`。
- **一步到位引入端到端加密**：`data` 消息以 X25519 + HKDF-SHA256 + AES-256-GCM 加密，relay 只见密文。
- 登录改造为 relay 自有账号：手机号 + 短信验证码（Aliyun SMS），与桌面端模型供应商 OAuth 解耦。
- **桌面互控**：桌面 App 既能作为被控端（device），也能作为控制端（terminal）连接同账号的其他电脑，在桌面 UI 中浏览与操作目标设备的任务。
- **确立"运行时即设备"的架构终态**：远端 source-server daemon 经设备授权（§5.5）注册为与桌面同权的一等 relay 设备，为 R4 退役 R3 的 SSH 部署/隧道外壳铺路（§9 R4）。
- 协议与客户端（桌面 main、手机 Web、Android 壳）的全部代码收敛到本仓库，契约可用同一套 fixture/一致性测试覆盖。
- 全新协议、无历史包袱：字段、端点、错误码按 V3 自身需求设计，不保留 V2 字段兼容层。

### 非目标（本期不做）

- 不改变业务所有权：relay 不保存 task、workspace、stream、已提交输入；桌面 `desktop-continuous` 与手机 `web-remote-replayable` 的 owner、snapshot/gap、host attachment、CommandInbox 边界全部不变。本项是纯 transport 层替换。
- 不做多实例水平扩展（单进程单写 SQLite，内存持有在线连接与配对 owner；扩容路径见 §10 开放问题）。
- 桌面互控不重写 Agent runtime：控制端桌面不启动独立 Host/Agent，只消费目标设备经 relay 同步的任务视图（边界详见 §6）。
- 不做手机原生 App（Android 壳继续承载 `/remote` Web 页面）。
- 不做前向保密（static-static ECDH 无 FS），算法字段预留升级位（§4.6）。
- 局域网直连模式不在本期，架构上不排除（relay 实现天然可嵌入）。

## 2. 总体架构

```text
手机浏览器（terminal，X25519 私钥本地）──┐
                                        │  同账号设备目录取对端公钥
桌面 App（控制端 terminal，§6）──────────┤
                                        ▼
              Relay V3（relay-server/，Fastify + ws + SQLite）
                职责：账号/短信、JWT、设备目录（含公钥）、配对、密文透传、限流
                                        │
                                        ▼
              目标桌面 main（device transport，X25519 私钥本地）
                └─ attachment 调度 → 目标窗口共享 Host 的 workspace scope → 同一 task runtime owner
                                        ^
              目标桌面 renderer（continuous）─┘
```

一台桌面可以同时具备两种角色：作为 **device**（被控端）接受手机/其他桌面的控制，作为 **terminal**（控制端）连接其他电脑；两个方向的连接、密钥与配对状态互相独立。R4 起，source-server daemon 经 §5.5 设备授权同样作为 device 接入（headless 环境，无 GUI），桌面与手机均以控制端身份 attach 它——届时 R3 的 SSH 部署/隧道外壳退役，SSH 降级为可选的部署便利路径。

### 仓库布局

| 位置 | 内容 |
| --- | --- |
| `relay-server/` | 新增 pnpm workspace 包 `@zcode/relay-server`（需在 `pnpm-workspace.yaml` 的 `packages` 中追加 `relay-server`）。`src/`（auth、sms、devices、ws、limits、db、admin）、`tests/`、`Dockerfile`、`docker-compose.yml`（P3）。 |
| `packages/shared/src/remote-relay-v3/` | V3 协议类型、严格解析、信封编解码、加密模块（`crypto.ts`，基于 `@noble/curves` + `@noble/ciphers` + `@noble/hashes`，纯 JS，Node 与浏览器同一实现）；测试 fixture `fake-relay-v3` 以测试子路径导出，不进浏览器 bundle。 |
| `packages/desktop` main | device transport 升级 V3 + relay 账号登录。 |
| `packages/web` | `/remote/v4` 登录页改为手机号+验证码表单；terminal transport 升级 V3。 |
| `docs/relay-server/` | 本 spec 及后续验收记录。 |

注：本 fork 已移除上游 `packages/web` 手机应用（commit 3c86dba8）；P2 的 `/remote/v4` 页面在本仓库属**新建**工作而非改造，落地时以当时仓库结构为准。

### 所有权一览

| 状态 | 唯一 owner |
| --- | --- |
| 账号、短信验证码、refresh token 家族 | relay SQLite |
| 设备记录（MID/SID/公钥/在线态） | relay（在线态为内存事实，SQLite 存注册事实） |
| `(SID, role)` 当前连接 owner、一次性 ws token | relay 进程内存 |
| 控制端选中态（当前设备/任务，§6） | 控制端桌面本地（与被控端 renderer 选中态互不回写） |
| X25519 私钥 | 各端本地，永不出端（桌面存 main 进程；手机存页面会话内存） |
| 配对状态、消息加解密 | 各端 transport |
| 桌面互控 pairing secret（仅内存） | 被控端 main（renderer 只展示副本，relay 永不持有） |
| 设备身份持久化（SID/账号/endpoint/私钥） | 桌面 AppSettings（新增 relay 账号与设备身份字段，私钥只落本地用户数据目录） |

## 3. 账号与登录

### 3.1 账号模型

- 账号 = 手机号（E.164，唯一）。首次验证码登录成功即建号（与 OpenBitFun 一致）；可后置设置密码作为短信不可用时的登录方式（`relay-admin set-password` 或登录后设置）。桌面与手机 Web 的共享 HTTP 客户端接受恰好 11 位且以 1 开头的大陆裸手机号，在发送验证码和验证码登录请求前统一归一化为 `+86` 前缀；服务端存储与协议仍只使用 E.164。
- `RELAY_LOCAL_REGISTRATION=open|closed`：closed 时新手机号不可自注册，仅 `relay-admin add-user --phone <number>` 预建账号。
- 账号与桌面模型供应商账号（Z.AI/BigModel OAuth）**完全无关**。桌面欢迎页与设置节使用同一套 relay 登录区（手机号+验证码表单），不触碰 OAuth credential；`auth-required` 语义为"远控等待 relay 账号登录"，复用现有 manager 状态机。
- **应用级登录替换**：relay 账号同时承担桌面应用登录，替换原 Z.AI/BigModel OAuth 应用登录；欢迎页与侧边栏账号菜单里的 relay 登录入口改为 relay 登录（原「连接使用」），OAuth 登录与欢迎页 API Key 表单移除。模型凭证改由用户用 fork 自有「连接派 / linkpi」模板在设置页填写。契约与验收见 [relay-login.md](../ui/relay-login.md)。
- 应用启动门禁只依据 `RelayV3DesktopStatus.restored`、`account` 与 `loginGateDismissed`，不依据 `phase`（`idle` 无法区分首次安装/已登出/恢复前）；main 在 `restoreOnLaunch()` 的 finally 中广播恢复完成态。欢迎页可「跳过」：标志持久化在 `relayV3.loginGateDismissed`，登出不重置，语义见 [relay-login.md](../ui/relay-login.md)。
- 无 GUI 设备（R4 起的 source-server daemon）不走短信登录，经 §5.5 设备授权由同账号已认证设备批准接入。

### 3.2 短信验证码

- 发送通道：Aliyun Dysmsapi，凭据来自 `RELAY_SMS_*` 环境变量。完整配置必须实例化真实 `AliyunSmsTransport`；未配置时验证码接口返回 503（密码登录仍可用）——与 OpenBitFun 行为一致。运营商或网络发送失败返回 502 与 `sms send failed`，共享客户端保留该业务错误，不得误报为 `relay-unavailable`；服务端记录不含手机号、验证码、凭据和请求 URL 的失败类别日志。
- 开发/测试通道：`RELAY_SMS_PROVIDER=test` 且非生产构建时，验证码不真正外发，仅返回给测试接缝；生产构建禁用 test provider，验证码不写日志。
- 验证码 6 位数字、5 分钟有效、单次使用；存储为加盐哈希。发送限流：每 IP 每分钟 5 条、60 秒重发冷却、每手机号每天 10 条。校验限流：每 IP 每分钟 10 次，连续失败按账号指数锁定（5 次失败锁 5 分钟起步）。

### 3.3 Token

- 登录/刷新签发 `{access_token, refresh_token}`：access 为 JWT（HS256，10 分钟，claims 仅 `sub`/`exp`/`iat`/`jti`）；refresh 为 32 字节随机串的哈希落库，30 天有效。
- refresh 旋转：每次刷新旧 token 失效并签发新 token，构成家族；**已旋转 token 的重放撤销整个家族**（防盗号续期）。
- access JWT 额外携带 `fam`（当前 refresh 家族 ID，10 分钟内有效）。登出按 `fam` 只撤销当前家族；旧版无 `fam` 的 access 才回退为撤销账号全部家族。这样同一 relay 账号下的手机网页与桌面远控互不影响。
- `Authorization: Bearer <access>` 用于所有设备/目录接口；ws 一次性 token（60 秒、原子消费）契约见 §5.2。token 不进二维码、不写日志。

### 3.4 登录时序

```mermaid
sequenceDiagram
    participant C as 客户端（桌面弹窗 / 手机登录页）
    participant R as Relay V3
    C->>R: POST /v3/auth/sms-code {phone}
    R-->>C: accepted（限流内）
    C->>R: POST /v3/auth/login {phone, code}
    R-->>C: {access, refresh, account}
    C->>R: POST /v3/auth/refresh {refresh}
    R-->>C: 新 {access, refresh}（旧 refresh 失效，重放撤销家族）
```

- **登录后的状态广播**：`signed-in` 必须由 main `RelayV3DeviceManager` 广播一次完整状态（含账号摘要），使已经挂载的设置节无需重新进入即可启用启动按钮；广播与随后的 auto-start 状态推送保持幂等。

### 3.5 桌面端服务器地址（relay origin）

桌面端不内置任何 relay 地址：未配置时账号登录请求失败、被控端不可启动（`no-endpoint`）。地址的唯一录入口是设置界面，不再要求手改 `setting.json`。

- **入口**：设置 → 远程控制 → 「Relay 服务器地址」，位于设置节首行。显式「保存」（或输入框回车）生效，未保存的输入只是 renderer 本地草稿；该行纳入设置搜索（定位 id `settings.remoteControl.server.address`）。
- **未保存草稿门禁**：地址草稿与当前事实不同时，renderer 必须阻止发送验证码、验证码登录和启动远控，并提示先保存；不得把草稿地址直接传给命令，也不得静默保存（保存不同地址会登出并重置设备身份）。
- **格式**：带协议头的 http(s) origin（`https://relay.example.com`、`http://10.0.0.2:8080`），不含路径、查询、片段与凭据。main 用 `normalizeRelayV3EndpointOrigin` 归一化为 `URL.origin`（去尾斜杠、主机小写、去默认端口）；缺协议头或其他非法输入返回 `invalid-origin`，界面就地提示且不落盘。
- **所有权与写路径**：运行期 `AppSettings.relayV3.endpointOrigin` 的唯一写入口是 main `relayV3DeviceManager.configureEndpoint`（IPC `RelayV3ConfigureEndpoint`）；renderer 只提交原始输入，并经 `status.relayOrigin` 读取事实。`staticPageBaseUrl` 不在界面暴露，仍只经 AppSettings 配置（部署期确定，§5.4）。
- **凭据归属**：账号会话（access/refresh）与设备身份（SID/公钥）只对签发它们的 relay 有效。保存一个与当前地址不同的值等同「停止远控 + 登出」：被控端 transport 与 bridge 释放、启用意图清除、控制端连接断开、已注册设备身份丢弃；之后需在新地址重新登录并手动启动。
- **登出语义**：`RelayV3AccountService.logout` 的本地会话清空与 `signed-out` 通知同步完成，远端 refresh 家族撤销在后台尽力而为、调用方不等待。原因：旧 relay 不可达时远端撤销要等 15s 超时，若本地登出随之延后，迟到的 `signed-out` 会停掉切换后新建立的连接。
- **事件顺序**（不可颠倒：新地址若先落盘，旧 refresh token 会在下一次刷新或启动恢复时被发给新服务器）：

```mermaid
sequenceDiagram
    participant UI as 设置节（renderer）
    participant M as relayV3DeviceManager（main）
    participant R as 旧 relay
    participant S as AppSettings.relayV3
    participant T as 控制端 manager
    UI->>M: configureEndpoint(raw)
    M->>M: 归一化；等于当前地址则 no-op 返回
    M->>M: stop()：停 transport、释放 bridge、清除启用意图
    M->>M: logout()：本地会话清空并通知 signed-out
    M->>R: POST /v3/auth/logout（后台尽力而为，地址取自尚未改写的配置）
    M->>M: 丢弃已注册设备身份（SID 与密钥对）
    M->>S: patch endpointOrigin
    M-->>UI: 广播状态（relayOrigin = 新地址）
    M->>T: disconnect()
```

- **启用意图持久化**：`startAuthorized` 在启动被接受后立即写入 `relayV3.lastEnabled`，不能只在进入 `waiting` 时异步写入；用户显式 `stop()` 或切换地址时清除。进程重启后只需账号凭据有效且 renderer 已同步 workspace 快照即可恢复；最后目标只作初始定位，不要求目标仍在当前窗口列表中。
- **幂等与并发**：归一化后等于当前地址为 no-op（不登出、不写盘）。启动流程在注册等待期间被打断（stop/登出/切换地址）时不再拉起 transport（返回 `stopped`）：其后迟到的注册成功不保留（relay 侧补偿删除，旧 relay 签发的 SID 不得写入已重置的设备身份），迟到的注册失败也不改写状态。
- **验收**：manager 集成测试 `packages/desktop/test/relayV3DeviceManager.test.ts`（登出请求命中旧地址且早于落盘、设备身份重置、非法地址与 no-op 无副作用）；桌面 E2E `settings/general/settings-remote-control-endpoint.test.ts`（保存后回显与落盘、非法地址就地报错不落盘）。

## 4. 端到端加密

### 4.1 信任模型

- relay 负责**认证**（账号、设备目录、同账号隔离）与**可用性**（透传、配对），**不保证机密性**——密钥协商所需信息均为公钥，relay 无私钥不可解密。
- relay 可在目录响应中替换设备公钥从而实施 MITM，这与 OpenBitFun 的信任边界相同。信任锚必须由带外渠道提供：二维码携带设备公钥指纹短哈希，手机扫码连接前比较二维码指纹与 relay 目录公钥指纹，不一致必须拒绝；直接选择设备时必须展示目录公钥指纹，并允许用户输入带外核对的指纹，输入后不一致必须拒绝连接。仅展示 relay 返回的指纹不构成信任锚。
- 密钥生成、派生、加解密全部在各端完成；relay 进程不引入任何加密依赖，`data` 信封对其为不透明字符串（仅校验长度与 JSON 结构）。

### 4.2 密钥生成与分发

- **桌面 device**：首次注册时本地生成 X25519 静态密钥对，注册请求携带公钥（base64url 32 字节）。私钥保存在 main 进程（持久化设备身份时一并持久化私钥，存于用户数据目录，不进同步设置）。重新注册即换新密钥对并产生新 SID——密钥轮换与设备轮换同生命周期。
- **terminal（手机浏览器或桌面控制端）**：每次控制会话生成一次性 X25519 密钥对，`auth_init` 携带 `terminal_public_key`（信封元数据，明文可见——它本来就是公钥）。手机页面关闭即弃；桌面控制端随控制连接生命周期，断开重连重新生成，不持久化。
- **（R4）source-server daemon**：`zcode server login` 时本地生成静态密钥对，公钥经 §5.5 设备授权请求上报，批准时刻完成"账号 ↔ 公钥 ↔ 设备记录"绑定；私钥落 server root（0600），重装即换新密钥对并产生新设备记录。
- **公钥获取**：手机经认证的 `GET /v3/device` 取得目标设备的 `public_key`；桌面从 terminal 的 `auth_init` 取得 terminal 公钥。双方均可本地推导同一会话密钥，无需额外往返。
- **terminal 准入（桌面互控）**：被控端 main 每次启动 transport 生成 32-byte random pairing secret，只存内存并经本机 UI 复制给桌面控制端。控制端在 `auth_init` 携带 `pairing_proof = HMAC-SHA256(secret, domain ‖ device_sid ‖ terminal_public_key)`；relay 只透传 proof，不持有 secret。被控端派生会话密钥前必须校验；失败为 `pairing-failed`，不做设备身份重注册。手机 Web 页面由 relay 提供，不能安全承载 secret；默认兼容模式允许无 proof 的旧 terminal，被控端 UI 必须强警告恶意 relay 可伪装 terminal。

### 4.3 会话密钥派生

与 OpenBitFun `device_crypto.rs` 同构（已验证的方案，直接采纳）：

```text
shared   = X25519(本地私钥, 对端公钥)
info     = sort_bytes(本地公钥 ‖ 对端公钥)   ← 排序使推导对称，两端得同一 key
salt     = "ZCode Relay V3 device key v1"
key      = HKDF-SHA256(salt, shared, info)  → 32 字节 AES-256-GCM 密钥
```

- 校验对端公钥可贡献性（拒绝全零等退化点），失败按 `AUTH_FAILED` 处理。
- 密钥仅存内存，配对重建（断线重连、terminal 刷新、对端重注册）时重新派生。

### 4.4 消息加密

- 算法：AES-256-GCM，每条消息随机 12 字节 nonce；密文附 16 字节 GCM tag。明文为桌面 renderer 与手机页面交换的既有业务 JSON 序列化字节，业务层不感知加密。
- 方向绑定 AAD：GCM 附加认证数据为 `"ZCode Relay V3 data v1:" + 发送方角色`（`device`/`terminal`），不进信封 JSON，由收发双方按各自角色推导（发送用自己的角色，接收用对端角色）。device 发出的密文被原样反射回 device 时因 AAD 不匹配解密失败，防双向同构协议的反射/重放。AAD 属密文兼容性的一部分：新旧版本端点互发会 `decrypt-failed` 断开重建，升级需两端同版。
- 单条 `data` 消息（含密文膨胀：nonce、GCM tag、信封字段）上限 1 MiB。

### 4.5 信封

V3 的 `data` 消息外层结构为 `{payload, client_ts}`（上行）/ `{payload, server_ts}`（下行），`payload` 为密文信封：

```json
{
  "v": 3,
  "alg": "x25519-hkdfsha256-aes256gcm-v1",
  "kid": "<设备密钥指纹，8 字节 hex>",
  "nonce": "<base64url 12 字节>",
  "ct": "<base64url 密文>"
}
```

- relay 只校验 `payload` 为合法 JSON 对象且总长在预算内，不解析字段。
- 接收端按 `alg` 分派；未知 `alg` 或解密失败计为协议错误（transport 记录 `decrypt-failed` 并断开重建，不静默丢弃）。
- `kid` 用于多密钥共存（重注册窗口期旧消息到达），首版即携带，避免后续加字段。

### 4.6 已知限制

- static-static ECDH 无前向保密：设备静态私钥泄露可解密其参与过协商的会话（会话密钥仅存内存，terminal 侧随页面消亡；桌面侧风险与设备本身失陷等同）。`alg` 字段为后续 ephemeral 握手预留升级位。
- 恶意 relay 可自签 terminal token 并把自身公钥交给被控端；仅靠 relay 认证无法防御该场景。桌面互控必须启用 pairing proof；默认手机 Web 兼容模式保留该风险，界面必须明确警告。
- 手机公钥经 `auth_init` 明文传递，伪造 terminal 公钥本身不能完成 ECDH；但 relay 可提交自己持有私钥的公钥，因此 proof 是 terminal 准入信任锚。

## 5. Relay V3 协议契约

所有接口前缀 `/v3`，成功信封 `{code: 0, msg: string, data: T}`，失败信封 `{code: 非零整数, msg: string, data?: null}`；HTTP 非 2xx 可能无 JSON 正文，调用方必须同时检查 HTTP 状态与业务 `code`。

### 5.1 HTTP

| 方法与路径 | 认证 | 请求 | 成功 data |
| --- | --- | --- | --- |
| `POST /v3/auth/sms-code` | 无 | `{phone: E.164}` | `null` |
| `POST /v3/auth/login` | 无 | `{phone, code}` 或 `{phone, password}` | `{access, refresh, account: {id, phone_masked}}` |
| `POST /v3/auth/refresh` | 无 | `{refresh}` | 新 `{access, refresh}` |
| `POST /v3/auth/logout` | Bearer | 无 | `null`（按 access 的 `fam` 只撤销当前家族） |
| `POST /v3/device` | Bearer | `{device_mid: ≤128字符, public_key: base64url 32B}` | 设备记录 |
| `GET /v3/device` | Bearer | 无 | 当前账号设备记录数组 |
| `POST /v3/device/delete` | Bearer | `{device_sid}` | `null`（仅离线设备可删、删除幂等、越权返回 `no permission`；同时撤销该设备授权取得的 refresh 家族） |
| `POST /v3/relay/token` | Bearer | `{role: "device" \| "terminal"}` | `{token, expires_in: 60}`（30 次/分钟/IP） |
| `POST /v3/device-auth/request` | 无 | `{public_key: base64url 32B}` | `{user_code, device_code, expires_in: 900}` |
| `POST /v3/device-auth/preview` | Bearer | `{user_code}` | `{public_key, fingerprint, device_mid, expires_in}`（只读，不批准） |
| `POST /v3/device-auth/approve` | Bearer | `{user_code}` | `{device: 设备记录}`（凭据经 poll 交付给发起方） |
| `POST /v3/device-auth/poll` | 无 | `{device_code}` | 未批准：`{status: "pending"}`；已批准：`{access, refresh, device}`；过期：业务错误码 |

设备记录：`{device_sid, device_mid, public_key, online, created_at, meta: {name?, platform?, version?}}`。注册不接收 `meta` 与 `online`；同 MID 每次注册产生新 SID 与新公钥绑定。device 在 WS `auth_init` 上报的合法 `meta` 必须写入设备行并由设备列表返回，使控制端显示机器名而不是 UUID。

### 5.2 WebSocket

入口 `/v3/relay/ws?token=...`（一次性 token：16 字节随机、22 字符 Base64URL、绑定账号与角色、60 秒有效、Upgrade 前原子消费、失败不恢复，过期不影响已建立的连接）。

心跳与超时：客户端每 4~6 秒（基准 5,000ms，±1,000ms 随机）发送 `pair_status_query` 或心跳，ACK deadline 15s，watchdog 独立计时；握手（auth_init → auth_ack）有 15s deadline。

| 方向 | 消息 | 字段 |
| --- | --- | --- |
| 客户端 → relay | `auth_init` | 两角色均必填 `device_sid`（≤128 UTF-8 字节，配对按 (SID, role) 路由）；device 可选 `meta`、可选 `client_ts`（Unix 秒）；terminal 必填 `terminal_public_key`（base64url 32 字节）、可选 `pairing_proof`（base64url 32 字节）、可选 `client_ts` |
| 客户端 → relay | `pair_status_query` | 可选 `client_ts` |
| 客户端 → relay | `data` | 必填 `payload`（密文信封，§4.5）、可选 `client_ts` |
| relay → 客户端 | `auth_ack` | `device_sid`、`terminal_sid`、`pair_status`、可选 `server_ts` |
| relay → 客户端 | `pair_status_ack` | `terminal_sid`、`pair_status`、可选 `terminal_public_key` 与 `pairing_proof`（matched 且接收方为 device 时，由 relay 从 terminal 的 `auth_init` 原样透传，§4.2）、可选 `server_ts` |
| relay → 客户端 | `data` | `payload`、可选 `server_ts` |
| relay → 客户端 | `error` | `code`、可选 `message`、可选 `server_ts` |

`terminal_sid` 允许空字符串或缺省：device 的 auth ACK 为空，terminal 的 auth ACK 是分配的 SID；查询 ACK 是对端 terminal SID，推送 ACK 为空。`pair_status` 仅 `waiting | matched`。错误码仅 `AUTH_FAILED | WRONG_PARAM | KICKED | INTERNAL | DEVICE_OFFLINE`。时间戳为非负整数 Unix 秒，不参与授权。

配对 owner 语义（纳入一致性测试）：relay 是设备、一次性 token、连接与 `(SID, role)` 当前 owner 的唯一事实源。先验证归属，再替换同角色旧 owner、发送 `KICKED` 并关闭旧连接；旧连接异步 close 不得移除新 owner。未认证不能发 data/query，重复认证或非法字段关闭连接。设备断开时通知 terminal `waiting`、`DEVICE_OFFLINE` 并关闭；terminal 断开仅通知 device `waiting`。数据只发给同 SID 的另一角色，relay 不读取、不解析 payload 内容（仅校验为合法 JSON 对象且长度在预算内）。

terminal 角色不区分客户端类型：手机浏览器与桌面控制端（§6）使用完全相同的 terminal 协议。**同一设备同时最多一个 active terminal**：新 terminal 配对成功后，relay 向旧 terminal 发送 `error KICKED` 并关闭其连接；旧 terminal 的共享 transport 对 `KICKED` 直接进入 `session-conflict` 终态，不再退避重连抢回 owner，避免两个 terminal 交替上线造成 `waiting`/`matched` 振荡。被顶替方须由用户显式重新连接；后到者优先避免被控端维护多份会话密钥与扇出。多 terminal 并发列于 §10 开放问题。

### 5.3 二维码与页面入口

- 二维码参数集为 `sid`、`mid`、`name`、`app_version`、`fingerprint`（均为可选路由提示；`fingerprint` 为设备公钥短哈希），base URL 指向 relay 自带的静态页面（§5.4），默认必须是 `<endpointOrigin>/remote/v4/`（尾斜杠保证相对资源路径正确）；解析函数拒绝未知参数、非法指纹与带凭据的链接。桌面侧必须同时展示二维码、可点击的完整链接和复制按钮，供不能扫码时手动打开。
- 手机登录页为手机号+验证码表单（复用现有登录卡片页头规格）；无跨域 OAuth 回跳，`appReturnTo`、nonce/CSRF 机制不需要（登录即本站请求，CSRF 由同源 + JSON body + 限流覆盖，刷新 token 重放防护见 §3.3）。

### 5.4 静态资源

relay 通过 `RELAY_STATIC_DIR` 指向 `/remote/v4` 手机页面静态产物目录，使自部署实例"扫码即用"。未配置该目录时二维码生成入口在桌面侧提示不可用；生产部署建议始终配置，并由反向代理直接缓存静态资源。

### 5.5 设备授权（headless 设备接入）

为无 GUI 环境（远端服务器、容器、WSL）提供不依赖短信登录的接入通道：daemon 侧发起请求，同账号已认证设备批准。信任建立点在**批准时刻**——relay 在批准时才完成"账号 ↔ 公钥 ↔ 设备记录"绑定，此前该公钥不进入设备目录。

```mermaid
sequenceDiagram
    participant S as 远端 daemon（无 GUI）
    participant R as Relay V3
    participant A as 已认证设备（桌面弹窗 / 手机）
    S->>S: zcode server login → 本地生成 X25519 密钥对
    S->>R: POST /v3/device-auth/request {public_key}
    R-->>S: {user_code, device_code, expires_in: 900}
    S-->>用户: 终端显示输入码与授权地址
    A->>R: 登录态下 POST /v3/device-auth/approve {user_code}
    Note over A: 批准界面显示设备公钥指纹短哈希，用户核对后确认
    R-->>A: {device: 设备记录}
    S->>R: POST /v3/device-auth/poll {device_code}
    R-->>S: {access, refresh, device}
    A-->>S: 批准后经 relay E2E 下发 Provider 配置（可选，复用 Provisioning 语义）
```

规则与边界：

- `user_code` 为 8 位数字、单次使用、15 分钟过期；`device_code` 为 32 字节随机串，仅发起方持有。request/poll/approve 限流见 §8；`poll` 在批准前返回 `pending`，过期返回业务错误码，发起方重新发起即换新密钥对。
- 批准界面**必须**先经 `device-auth/preview` 取得请求方公钥指纹（SHA-256 前 8 字节 hex）并展示，用户与 headless 终端显示的指纹核对一致后再调用 approve；preview 不改变请求状态。headless 接入没有面对面扫码的带外通道，指纹核对该场景下的必选项，同时是 §10 公钥替换 MITM 问题的解法。
- 批准动作不向批准方交付发起方凭据；daemon 经 `poll` 取得自己的 `{access, refresh}`，refresh token 家族语义与 §3.3 一致（落 server root 0600，重启免重登，任何同账号已认证设备可删除该设备实现远程吊销）。
- 同一账号下待批准请求上限 8 条，超出拒绝新 request；批准成功后同 user_code 的其他 pending 请求不受影响。
- Provider 配置引导复用现有 Provisioning 单向下发语义：批准后由批准设备经 relay E2E 通道推送一份配置，daemon 端零新增配置逻辑；远端配置的自权威化管理属 R4 后续，不阻塞接入。

## 6. 桌面互控（desktop ↔ desktop）

### 6.1 角色与入口

- 桌面控制端就是一个 terminal，复用 §5.2 的 terminal 协议、一次性 token、配对与加密栈；relay 与被控端不感知控制端是手机还是桌面。
- 入口不扫码：桌面控制端登录 relay 账号后，经认证的 `GET /v3/device` 列出同账号设备，选择在线目标设备 → `POST /v3/relay/token {role: "terminal"}` → WS 配对（§5.2），每一步与手机 terminal 相同。
- 一台桌面可同时持有两种角色：本地 renderer 的 `desktop-continuous` 主链路（作为被控端被手机/其他桌面控制）与自身作为控制端的 replayable 链路互相独立，两个方向的连接、密钥、配对状态、退避互不干扰。
- 本机识别与自连：设备列表保留本机记录用于辨识；renderer 以状态中的本机 `deviceMid` 与设备 `device_mid` 比较，本机显示「本机」标记并禁用连接，main 的 terminal manager 在建立连接前也必须硬拒绝同 MID 自连，不能只依赖界面禁用。

### 6.2 能力边界（第一版）

- 控制端可：浏览目标设备已有工作区与任务、打开会话、发送输入、新建任务、处理权限与交互请求——与手机 terminal 能力对齐。
- 控制端不可：启动独立 Host/Agent/runtime（任务一律在目标设备执行，控制端不落地业务状态）；新建 SSH/WSL/Docker 连接或管理目标设备的工作区连接（与手机边界一致；目标设备断开的远程工作区由被控端自身重连，控制端只展示状态）。
- UI 第一版范围：设备切换器 + 任务首页 + 会话聊天页（宽屏布局）。文件管理器、终端直连等更重的表面经 attachment capability 约束默认关闭，后续版本评估。
- 指纹核对必须绑定到具体目标设备：列表逐项展示该设备的公钥指纹；用户点击连接后针对该设备单独确认/输入带外指纹，禁止用一个全局输入框暗示所有设备共享同一指纹。未输入带外指纹时允许连接，但界面不得暗示已完成校验。
- 工作区发现时序：控制端进入 `active` 后由 main 自动发送 `bootstrap-request`；收到 `bootstrap-response` 后写入 `status.workspaces` 并立即广播，renderer 只消费该状态投影。`workspace-list-updated` 继续增量刷新同一份状态，不再要求用户手动触发；连接后列表为空时界面给出明确提示。

### 6.3 同步语义

- 控制端的任务同步**复用 `web-remote-replayable` 语义**：控制端 main 承载与手机等价的 replayable attachment（快照对齐、gap 恢复、断线重放），不新增第三种链路语义；`desktop-continuous` 仍只属于被控端本地 renderer。
- 控制端选中态（当前设备、当前任务）是控制端本地状态，不影响被控端 renderer 的选中态；被控端 renderer 也不感知控制端操作（与手机远控一致）。
- 输入 admission、权限请求的 owner 仍在目标设备 runtime（`CommandInbox` 串行 admission、host attachment 路由、stale run 防护全部不变）；控制端只投递输入与消费事件。

### 6.4 时序

```mermaid
sequenceDiagram
    participant A as 桌面 A（控制端 terminal）
    participant R as Relay V3
    participant B as 桌面 B（被控端 device）
    A->>R: 登录 relay 账号 → GET /v3/device（取列表与公钥）
    A->>R: POST /v3/relay/token {role: terminal}
    A->>R: ws auth_init {terminal_public_key, pairing_proof}
    R-->>A: auth_ack matched
    R-->>B: pair_status_ack matched
    Note over R,B: 若 B 已有旧 terminal：旧 terminal 收 KICKED 并进入终态（后到者优先，不自动抢回）
    A->>R: data(密文信封)
    R->>B: data(密文信封)
    B->>A: data(密文信封)
```

### 6.5 验收

- 桌面 A 控制桌面 B：同账号选设备、从 B 设置页复制 pairing secret、在 A 确认卡粘贴后配对；proof 校验通过后才能密文会话收发。B 断开 relay 时 A 显示设备离线并停止输入入口。
- 被控端 `requirePairingProof=true` 时只允许带有效 proof 的 desktop terminal；手机 Web 无 secret，必须被拒绝。默认 `false` 为手机 Web 兼容模式，界面必须强警告。
- 双向并发：A 被 C（手机）控制的同时作为控制端控制 B，两条链路互不干扰（A 的本地 renderer 不受 A 控制端角色影响）。
- 后到者优先：B 已与手机配对时 A 发起控制，手机侧收到 `KICKED` 并停止自动重连，需用户重新发起连接；A 断开后 B 恢复 waiting。
- 控制端断线重连按 replayable 语义恢复，刷新选中态不串到被控端。

## 7. 数据模型（SQLite，`node:sqlite`，WAL）

| 表 | 关键列 |
| --- | --- |
| `accounts` | `id`、`phone_e164`（唯一）、`password_scrypt?`、`status`、`created_at` |
| `sms_codes` | `phone`、`code_hash`、`purpose`、`expires_at`、`used`、`request_ip`、`created_at`（TTL 清理任务） |
| `devices` | `sid`（主键）、`account_id`、`device_mid`、`public_key`、`meta`、`created_at`、`deleted_at` |
| `refresh_tokens` | `token_hash`、`family_id`、`account_id`、`expires_at`、`rotated_from`、`revoked_at`、`device_sid?`（设备授权取得的家族绑定设备，删除设备时按此撤销） |

在线态、配对 owner、一次性 token 均为进程内存事实，不入库；进程重启后设备显示离线，客户端按既有退避重连，无需恢复逻辑。数据库路径 `RELAY_DB_PATH` 必填，缺失则启动失败（fail closed，沿用 OpenBitFun 约束）。

## 8. 资源限额与部署

限额为编译期常量（对齐 OpenBitFun 思路，规模按自部署下调）：

| 资源 | 限额 |
| --- | --- |
| 鉴权请求体 | 16 KiB，超限 413 |
| 并发 HTTP 请求 | 512，超限 503 |
| 验证码发送 / 登录尝试 | §3.2 限流表 |
| 设备授权 | user_code 8 位数字、15 分钟、单次使用；request 5 次/分钟/IP、每账号待批准上限 8 条；poll 30 次/分钟/device_code；approve 10 次/分钟/IP |
| refresh 旋转 | 30/分钟/IP；重放撤销家族 |
| relay 一次性 token | 30/分钟/IP；进程内未消费 token 由后台清理任务回收 |
| WS 连接 | 256/进程；握手 15s deadline；ping 5s±1s / pong 45s 超时 |
| WS 单消息 | 1 MiB（含密文膨胀预算） |
| WS 出站队列 | 128 条/连接；2s 内无法入队即丢弃该帧 |
| 设备数 / 活跃凭据 | 64 / 256 每账号，数据库原子准入 |
| 密文单条 | 4 MiB 上限（含信封），超限 413 |

部署（P3）：Dockerfile 多阶段构建 + docker-compose + 反向代理样例（Caddy）；仅暴露 TLS 入口；`RELAY_PORT`/`RELAY_DB_PATH`/`RELAY_STATIC_DIR`/`RELAY_SMS_*`/`RELAY_LOCAL_REGISTRATION`/`RELAY_JWT_SECRET`/`RELAY_TRUST_PROXY` 为配置面。进程完成监听后必须向 stdout 输出一条含端口号的启动成功日志，启动失败向 stderr 输出错误并非零退出，以便容器运维区分运行中与静默退出；日志不得包含密钥、token 或请求 URL，Fastify 全量请求日志保持关闭。`RELAY_TRUST_PROXY` 用于在反向代理后恢复真实客户端 IP（Fastify `trustProxy`，建议填反代所在 CIDR 或 `true` 且保证反代是唯一入口）；未配置时按直连地址限流。`RELAY_SMS_PROVIDER` 允许 `aliyun`/`test`/`none`，`none` 时验证码接口返回 503、密码登录仍可用，生产构建仍禁用 `test`。`relay-admin` CLI：`list-users`、`add-user --phone --password-stdin`、`delete-user --phone`、`set-password --phone --password-stdin`、`list-devices --phone`。

## 9. 实施里程碑

加密逻辑全部位于客户端；relay 对密文无感知，因此 relay 可一次交付完整版（P0 即含公钥字段与信封透传）。各里程碑之间无兼容性过渡：V3 客户端只连 V3 relay。

### P0 relay-server 完整实现

- Fastify + `ws` + `node:sqlite`，§3/§5/§7/§8 全量落地；加密无关，无需加密依赖。
- 一致性测试：新建 `fake-relay-v3` fixture（参照现有 `fake-relay-v2` 的测试接缝模式：真实 loopback HTTP/WS、注入故障、调用/消息留存），并以同一套用例回放真实 relay——fixture 与真实实现共用验收矩阵，杜绝两套行为。
- 验收：fixture/真实 relay 双跑全绿；限流、refresh 家族撤销、fail-closed 启动、`relay-admin` 流程有测试；`pnpm typecheck`/`pnpm lint` 通过；`pnpm-workspace.yaml`、typecheck 工程引用、lint 范围纳入 relay-server。

### P1 桌面 device V3

- main：relay 账号登录（弹窗手机号+验证码表单）、设备注册携带公钥、私钥持久化、transport V3（加密信封收发、解密失败断开重建、重连先关旧连再取新 token）。
- AppSettings 新增 relay 账号与设备身份字段；`auth-required`/`error` 状态语义映射遵循现有 manager 状态机。
- 验收：桌面 E2E 覆盖登录→注册→配对→密文收发→登出清理；私钥不进日志、不进设置同步。

### P2 手机 Web + Android 壳

- `/remote/v4` 登录页改手机号+验证码；terminal 生成一次性密钥、`auth_init` 携带公钥、data 加解密。
- Android 壳 URL 策略：生产包放行 V3 relay origin（构建期注入）。
- 验收：390px/1024px × 深浅主题 × 中英文登录/设备列表/聊天回归；真机密文链路联调；relay serve 静态页面的自部署"扫码即用"验证。

### P3 部署与客户端收口

- Docker/compose/TLS、staging 真机联调、生产 V3 实例上线。
- 客户端全面切至 V3 后，移除桌面与手机 Web 的 V2 transport、OAuth 远控登录链路（`web-remote-login.md` 的回跳机制、`fake-relay-v2` 的生产引用），相关文档归档。

### P4 桌面互控

- 控制端 terminal transport（复用 P1 的 V3 加密栈与状态机，新增"作为控制端连接目标设备"的启动/停止/状态机实例）、设备切换器 UI、任务首页与会话页宽屏布局（§6.2 范围）。
- 被控端无 relay 侧改动（terminal 协议已泛化），仅需验证单 active terminal 替换语义与被控端多来源（手机 + 桌面）配对切换。
- 验收：§6.5 全部场景；控制端与被控端 `desktop-continuous` / replayable 双语义回归；架构检查确认控制端不新增跨域导入（控制端 main 复用现有 attachment/bridge 路径，不经 renderer 直连）。

### R4 source-server 即设备（R3 外壳退役）

R4 已实现（2026-11-04）：`zcode server login`（`packages/zcode-server-cli/src/relay-v3/`，request→批准→poll 交付凭据，凭据/私钥落 server root 0600）；daemon device transport（`deviceTransport.ts`，serve 启动钩子 `ZCODE_RELAY_V3_ORIGIN` + 凭据存在时拉起，任务事件 `device-event` 推送面）；数据面分块帧（`packages/shared/src/remote-relay-v3/chunk-frame.ts`，spec 见 [relay-v3-data-plane.md](./relay-v3-data-plane.md)：512 KiB 帧、双层 CRC、信用窗口、断点续传）；桌面批准入口（设置节「批准无屏设备」按 user_code 批准并回显公钥指纹）。测试：`packages/zcode-server-cli/test/relayV3DeviceAuth.test.ts`（批准/过期/无凭据不启动）+ `packages/shared/test/remote-relay-v3/chunk-frame.test.ts`。

**R3 外壳退役边界（未完成，随 daemon 版本 rollout 推进）**：SSH/WSL/Docker Transport Adapter 与 `connectServerRemote` 隧道主链当前保留——存量 Source 尚未升级到具备设备授权能力的 daemon，按本节「同一 Source 不同时暴露两条接入路径」的约束，退役在存量 daemon 升级后一次性执行（移除 `ssh2 forwardOut`/stdio 桥/ingress token/capability ticket/compatibility manifest 协商）。局域网直连模式（数据面 spec §5）同为后续增强。

V3 交付后的目标架构：远端 source-server daemon 经 §5.5 设备授权注册为与桌面同权的一等 relay 设备，桌面与手机均以控制端身份 attach 它。届时 R3 的部署/传输外壳整体退役。

**退役范围**：SSH/WSL/Docker Transport Adapter 的隧道与握手职责（`ssh2 forwardOut`、stdio 桥、ingress token、一次性 capability ticket、双端 compatibility manifest 协商、`connectServerRemote` 隧道主链）。SSH 降级为可选便利路径：桌面检测到可达 SSH 时执行"部署 + 自动弹出设备授权批准"，仅是 UI 便利，不再是架构依赖。

**平移保留的 R3 资产**（与传输层无关，原样继续使用）：

- `serve --daemon` 生命周期：launchd/systemd --user 注册、detached fallback、`ensureDaemon`（R2/R3 已实现的 daemon 保活语义，见 `docs/architecture/r3-source-server-remote-architecture.md` §2）；
- Provider Provisioning 单向下发语义（批准时经 relay E2E 推送，§5.5）；
- running-task guard、远端原子升级与失败回滚（`zcode update --from-archive`）。

**数据面协议扩展**（R4 立项条件，设计另立 spec）：

1. 二进制分块帧：文件上传下载走带流控与断点续传的分块传输，不再受 JSON 信封约束；终端流保持现有信封（小帧）。
2. 局域网直连 relay 模式（§1 非目标中提及的嵌入形态）作为大文件兜底与 relay 不可用时的降级路径。
3. 远端任务事件（完成/权限请求）经 relay 推送为控制端一等通知，补齐 R3"任务完成推送"缺口。

**验收边界**：headless 三环境（SSH 便利路径、WSL 命令行、Docker exec）完成 device-auth 接入并跑通密文任务链路；远程吊销（手机删除设备）即时生效；数据面分块传输在弱网下可续传。与 §1 总纲一致，R4 不做长期双链并存：daemon 升级到具备设备授权能力的版本即注册为 relay 设备，存量 R3 连接随客户端版本升级一次性迁移，同一 Source 不同时暴露两条接入路径。

## 10. 开放问题

1. **公钥替换 / relay 伪装 terminal**：headless 设备授权在批准界面强制公钥指纹核对（§5.5）；手机扫码连接强制比较二维码指纹与目录公钥指纹；桌面互控通过 pairing proof 绑定 terminal 公钥。默认 `requirePairingProof=false` 为手机 Web 兼容模式，恶意 relay 仍可伪装 terminal；该风险必须在界面明示，只有开启 proof 才关闭。
2. **短信成本**：自部署者需自备 Aliyun 凭据；closed-registration + `relay-admin` 预建账号是默认兜底，是否够用待观察。
3. ~~桌面 relay 账号与 OAuth 账号并存的设置页信息架构（两个"登录"概念需要 UI 区分），P1 前与设计对齐。~~ **已决定（应用登录替换）**：relay 账号成为唯一应用级登录，OAuth 应用登录移除；OAuth 服务仅保留给 provider 运行时、Coding Plan webview 与 CLI。详见 [relay-login.md](../ui/relay-login.md)。
4. **多实例扩展**：单进程假设（内存 owner）上限约 256 连接；若需扩容，路径是把 owner/token 迁到 Redis 并引入 sticky 路由，本期不做、接口设计不预设阻碍。
5. **JWT 算法**：单实例 HS256 + 环境变量密钥已够；若未来多实例，换 EdDSA 并公钥化校验。
6. **多 terminal 并发**：第一版单 active terminal（后到者优先，§5.2）。家庭/团队"多人同时看一台电脑"需要设备侧维护多份会话密钥与扇出广播，涉及被控端 transport 较大改动；若 P4 后有真实需求再立项。
7. **数据面分块帧与流控**：R4 的文件传输需要二进制分块、流控与断点续传设计（信封格式、密钥派生是否分域），另立 spec；局域网直连模式作为兜底路径同步立项。

## 11. 风险登记

| 风险 | 缓解 |
| --- | --- |
| V3 契约在设计期就写死，真机联调暴露字段错误 | fixture 与真实 relay 共用一致性矩阵；P1 起用假 relay 先行开发，P3 真机收口 |
| 客户端两端（桌面/手机）协议版本漂移 | 信封 `v`/`alg` 严格校验，未知值按协议错误断开；两端共享同一 shared 协议模块与 fixture，不各自手写编解码 |
| 私钥持久化位置不当（进同步/进日志） | 仅存 main 进程用户数据目录；回归测试断言不出现在设置同步与日志（含 `debug` 级） |
| 限流缺失导致自部署实例被刷 | §8 限额为编译期常量，P0 即带测试；部署文档强制反代 TLS |
| 设备授权被钓鱼滥用（诱导用户批准恶意公钥） | 批准界面强制显示公钥指纹与设备摘要（§5.5）、approve 二次确认、request/poll/approve 三级限流、每账号待批准上限 |
