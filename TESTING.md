# Dockyard 回归测试

## 在线更新

- 前端执行 `npm run test:unit -- src/updater.test.tsx`。Rust 执行 `cargo test --release --locked --manifest-path src-tauri/Cargo.toml updater::`。测试覆盖启动间隔、跳过与重查、任务和保存保护、下载地址约束、版本比较与备份保护。
- 正式签名完成后，流水线单独运行默认忽略的 `updater::tests::signed_artifacts`。它用程序内置公钥检查两套发行文件、签名版本、交叉使用密钥与修改文件时的拒绝行为。
- 在最新版本已发布的情况下，运行 `npm run build:qa` 后执行 `node scripts/update-desktop.mjs --current` 验证「已是最新版本」。若系统代理无法连接 GitHub 文件站，可追加 `--direct`。此测试需要真实网络，测试工作区不应保存个人信息。
- 发布后从 GitHub Actions 手动运行「Windows 在线升级验证」。在 GitHub 托管的独立 Windows 主机上，将当前代码构建成版本号为 0.10.0 的 QA 程序，操作设置界面连接真实 GitHub，下载安装当前免安装版，检查重启和新文件摘要。原始 0.10.0 没有更新功能，不能直接用来做这个测试。该流程不向用户机器安装程序。

## 运行方式

在 Windows x64 的交互式桌面中，从源码目录运行。按 `README.md` 准备构建环境，确保能从 PATH 调用 `git.exe`、`node.exe`、`pwsh.exe` 和 `cargo`，并安装 Edge 与 WebView2。首次解压源码后执行 `npm ci`。

```powershell
npm run test:all
```

该命令依次运行前端与 Node、Rust、Edge、QA 构建、常规桌面回归、常驻 Agent、HTTP 和私密空间专项，失败时停止。Kubernetes 版本、多集群操作和 SSH 专项可按下表单独运行。单独复测桌面操作时，产品源码变动后应先重建 QA 程序。不要同时运行多个 QA 实例。

| 命令 | 范围 |
| --- | --- |
| `npm run test:unit` | Vitest，前端状态和数据处理，模拟 Tauri 接口 |
| `node --test examples/mcp/server.check.mjs` | Node 示例服务，真实 stdio 子进程和回环 Streamable HTTP |
| `npm run test:rust` | Rust Release，使用锁文件，包含单元及本机集成测试 |
| `npm run test:ui` | Edge 中的 MCP 中心、运行面板、服务组与端口联动，真实界面、模拟 IPC |
| `npm run build:qa` | 检查 TypeScript、构建前端、编译独立标识的 Tauri Release |
| `npm run test:desktop -- --dialogs` | 通过 Playwright 连接 QA 程序的 WebView2，操作两次启动的真实窗口，取消命令、MCP、HTTP 和编排授权，并取消和确认结束临时回环进程 |
| `npm run test:desktop -- --dialogs --connections` | 仅重置 QA 数据并复测 Kubernetes、MCP 共享和 WebView 错误。复用 `build:qa` 的产物 |
| `node scripts/kube-fixture.mjs` | 独立验证真实 kubectl 版本、配置、对象查询、命名空间和 Pod 日志。需要 `release/tools/kubectl.exe` |
| `npm run test:versions` | 复用 QA 构建，运行 UI22、UI23、UI24 和 WebView 错误检查。UI24 首次运行会访问 Kubernetes 官方发布站 |
| `node scripts/kube-fixture.mjs --operations` | 真实 kubectl 对两个匿名回环 API 执行诊断、变更及拒绝用例 |
| `npm run test:operations` | 复用 QA 构建，运行 UI22、UI23、UI25 和 WebView 错误检查。首次匹配 `v1.20.15` 需要联网 |
| `npm run test:ssh` | 复用 QA 构建，运行 UI26–UI29、UI37 和 WebView 错误检查。使用本机临时 SSH 服务和临时身份，独立于 `test:all` |
| `npm run test:ssh -- --credentials` | 单独运行 UI29 及 WebView 错误检查，验证真实进程重启后的凭据复用和删除 |
| `npm run test:ssh -- --multi` | 单独运行 UI37 及 WebView 错误检查，验证两台服务器独立连接及 MCP 授权 |
| `npm run test:mcp-http` | 复用 QA 构建，运行 UI38。验证保存的 HTTP 请求可从 MCP 调用、写操作确认、回环凭据回显脱敏、请求覆盖被拒绝和切换环境撤销 |
| `npm run test:agents` | 复用 QA 构建，单独运行 UI30。验证两个常驻 Agent、托盘、项目切换及跨进程授权 |
| `npm run test:http` | UI36、UI31–UI33 和 UI16。三个独立回环 HTTP 服务覆盖临时请求和两个项目环境，验证导航、跨进程复用与轮换、同名头覆盖、跨源禁用、401 诊断、JWT 和 JSON 路径。结果写入 `qa-output/desktop-http.json` |
| `npm run test:privacy` | UI34、UI35 与 UI16。使用独立 QA 标识和随机临时凭据，覆盖两次真实桌面启动，结果写入 `qa-output/desktop-privacy.json` |

## 私密空间专项

- `npx vitest run src/privacy` 验证项目范围、排序、编辑时保留字段、字节限制、错误文本、禁用复制和预览安全渲染。
- `npm run test:rust -- privacy::` 验证 DPAPI 存储、数据库内容及事务回滚、项目删除、字面匹配与自动规则、选择补充、混合会话拒绝、限时失效、输出膨胀限制和剪贴板状态机。过期测试直接调整会话截止时间。
- `npm run test:ui` 在 Edge 用模拟 IPC 检查 MCP 搜索匹配、运行日志的项目和环境范围、切换窗口可见性后保留预览。UI31 在真实桌面验证 HTTP 当前视图、JSON 路径筛选、无效路径禁用与请求次数不变。
- UI34 新建四类凭据，检查修改多行密钥、编辑留空、地址保留、收藏、筛选、取消原生复制、跨环境和跨项目隔离。UI35 重启后检查工作区和元数据没有正文，验证同值复用、选区替换、紧凑布局、回复校验与取消、清空后无法再追加旧映射，最后删除本轮条目。
- 桌面测试拦截普通预览复制，原生凭据及还原复制只点取消。失败报告只保留阶段和脚本位置。不要使用真实密码、密钥或内网地址运行测试。
- 可单独运行 `cargo test --release --locked --manifest-path src-tauri/Cargo.toml privacy::clipboard::win32::tests::isolated_clipboard -- --ignored --exact --nocapture`。该项默认忽略。在子进程新建并验证非交互式窗口站及桌面后，检查实际 Unicode 内容、历史和云排除标志，分别等待 30 秒验证自动清除和新内容保留。无法新建独立窗口站时会在访问剪贴板前失败，禁止改用当前桌面运行。

## 隔离与报告

- 桌面脚本在修改数据前校验应用标识 `dev.dockyard.workbench.qa`。每次执行会重置这个测试工作区，请勿在 QA 版保存个人项目。正式版数据与 `release` 中的正式程序独立。
- 导入通过 Tauri 拖放事件传递真实路径。Git 用例在 `qa-output` 下新建临时仓库，检查完毕后恢复 QA 配置并移除临时仓库。不要在回归期间操作测试窗口。
- `--dialogs` 使用 `scripts/cancel-dialog.ps1` 核对可执行文件路径、进程号和对话框标题后取消授权。省略该参数且未设置 `DOCKYARD_DIALOGS` 时跳过原生弹窗检查。查看报告中的 `dialogs` 可区分两种模式。
- UI21 首次取消后重新点击「结束进程」。`scripts/confirm-port-fixture.ps1` 只确认由同一测试驱动创建的 QA 实例和临时进程，逐项校验进程父子关系、随机标记、标题、程序路径、PID 与回环地址。任一项不符即失败。测试成功或失败都会清理其创建的监听进程。
- UI21 默认用临时 Node 进程。可选的 Java 场景需要 `java.exe -m jdk.httpserver --help` 可用。在 PowerShell 中设置 `$env:DOCKYARD_QA_JAVA = '1'` 后运行 `npm run test:desktop -- --dialogs`，再用 `Remove-Item Env:DOCKYARD_QA_JAVA` 还原。该模式仅向 `127.0.0.1` 提供临时空目录，优先使用 8080，已被占用则由系统分配端口。应用本身和默认回归不依赖 JDK。
- UI22 使用 `release/tools/kubectl.exe`。源码压缩包不含此文件，需先按 `KUBERNETES.md` 准备可信版本，缺少时跳过该组。脚本使用临时目录中的匿名 kubeconfig 和随机本机回环 API，拒绝所有非 GET 操作。确认脚本核对 QA 进程、父进程、文件路径、配置哈希和回环目标。变更一律取消。无需个人集群、云账号或生产凭据。
- UI23 只允许 QA 实例在自动分配的回环端口共享规定的测试范围。通过内存拦截「复制配置」读取临时令牌，不写系统剪贴板或测试报告。`scripts/confirm-share-fixture.ps1` 核对弹窗、QA 程序及父进程，仅同意指定测试地址和随机 `echo` 参数。示例上游计数器核对取消时没有实际转发。
- UI24 仅在指定 `--versions` 时运行。使用两个不同端口的匿名本机 API，旧集群同时带有代理路径前缀和 `+k3s1` 版本后缀。核对实际 Pod 请求中的客户端版本、缓存文件身份与 SHA-256。缓存保留在 QA 应用目录，已有可信版本时验证复用，不删除缓存。
- UI25 仅在指定 `--operations` 时运行。先检查 `Production` 项目强制保护，再在 `Test` 环境中单独标记第二个连接为生产目标。操作范围限定为随机临时配置中的两个匿名回环端点。旧端点只允许 GET，新端点只接受 `default/dockyard-api` 的重启和调整为 3 个副本。确认脚本逐次核对 QA 程序及父进程、随机标识、完整配置、回环地址、目标、环境、命名空间和命令。测试结束即丢弃模拟状态。测试不读取个人 kubeconfig。
- 各组报告分别保存在 `qa-output/desktop-full.json`、`qa-output/desktop-versions.json` 和 `qa-output/desktop-operations.json`。两个专项共用 QA 数据目录，须串行执行。
- `qa-output/desktop-results.json` 记录最近一次桌面运行的状态、各组耗时、两次首次绘制和项目切换耗时。失败时查看终端堆栈及 `failure.png`（窗口仍可截图时）。如果 `test:all` 在桌面阶段前停止，旧的桌面报告不会更新，需核对 `started`。
- `build:qa` 会复用 Cargo 输出目录。发布前执行 `npm run tauri -- build --ci --bundles nsis` 恢复正式应用标识。测试结果与未覆盖范围见 `VERIFICATION.md`。

## 常驻 Agent 专项

```powershell
npm run build:qa
npm run test:agents
npm run test:desktop -- --dialogs --connections
```

UI30 重置隔离的测试工作区，导入两个真实目录。原生对话框驱动核对 QA 可执行文件、父进程、随机名称和本机端口。客户端以 HTTP 调用 `initialize`、`tools/list` 和 `tools/call`。脚本在页面内存中截获配置，令牌不会进入系统剪贴板或报告。重启后验证固定授权和关闭自启的效果，轮换后旧令牌应返回 401。报告见 `qa-output/desktop-agents.json`，截图见 `qa-output/agents*.png`。

在名称为 `Dockyard`、具有 Git 提交的源码目录中，可用独立 Node 客户端进行 MCP 探测。请先构建 QA 并关闭其他测试实例。测试会重置专用 QA 工作区。

```powershell
$env:DOCKYARD_MEASURE = '1'
$env:DOCKYARD_PROBE = '1'
try { npm run test:agents } finally {
  Remove-Item Env:DOCKYARD_MEASURE, Env:DOCKYARD_PROBE
}
```

`scripts/agent-probe.mjs` 在独立进程中通过 stdin 接收临时端点和凭据，使用 Node HTTP 完成 MCP 握手、按输入模式发现参数和工具调用。验证授权项目、当前提交、进程归属、跨项目拒绝和无凭据 401。输出只含白名单字段，禁止把令牌加到命令行或报告。`qa-output/desktop-agents.json` 的 `metrics.agentProbe` 与 `git rev-parse HEAD` 对照。

`metrics.trayIdle` 是连着调试器、已有窗口收起后的样本。`metrics.agentIdle` 与 `metrics.trayOnlyIdle` 分别是无调试器启动首页、带 `--tray` 启动且尚未打开窗口的样本。测量时均运行两个端点，采样前后查 PID。后者还要求 WebView2 子进程数为零，并验证再次启动恢复同一 PID 的窗口，原凭据和监听仍有效。设置 `DOCKYARD_MEASURE` 时各采样 10 秒，未设置时只做轻量模式的 2 秒冒烟检查。单独测首页可运行 `node scripts/measure.mjs`。

UI23 使用回环 `echo` 工具验证共享接入、Agent 直接授权、逐次确认与真实转发。检查 `dockyard_context` 仅列出已授权目标，撤销、停止共享和切换项目后可继续查询白名单项目。Rust 专项检查端口冲突、密文损坏、目录身份变化、直接授权隔离及 Kubernetes 路由撤销。

## 0.8 SSH 与 MCP 专项

```powershell
npx vitest run src/ssh src/mcp/share
cargo test --release --locked --manifest-path src-tauri/Cargo.toml ssh::
npm run build:qa
npm run test:ssh
```

UI26 在随机回环端口启动 `ssh2` 测试服务器。测试每次生成临时密码、主机密钥、加密 Ed25519 私钥及无口令 RSA 私钥。原生确认脚本核对 QA 程序、父进程、地址、用户名、指纹及临时密钥哈希。测试端只接受 `sh -s`，将接收的脚本与当前源码统一为 LF 换行并逐字节比对后返回测试清单，不执行客户端输入。任何采集脚本改动后都需重新构建。检查错误密码、错误口令、主机换钥时未提交凭据、指纹移除、查询取消、响应截断、权限告警、项目环境隔离和敏感数据不落库。筛选结果后打开并取消原生 JSON 导出窗口，单元测试另行核对跨页导出内容。报告在 `qa-output/desktop-ssh.json`。

UI27 使用另一台临时回环 SSH 服务，核对原生授权弹窗的地址、账号、端口和每项权限。测试客户端通过 `initialize`、`tools/list` 和 `tools/call` 实际调用 Tauri 内嵌 MCP 服务。检查仅 Java、Java 加路径与 Docker 及本机端口、仅 Docker 三种组合，覆盖隐藏字段搜索、非法参数、分页、刷新异常、状态同步、共享停止、重连不继承、远端断线时的在途调用和旧令牌撤销。窄窗口断言复制配置位于首屏，复制 URL 与停止共享处于同一行。截图在 `qa-output/ssh-share-*.png`。

UI28 通过 WebView2 操作「粘贴私钥」。使用本轮临时生成的加密 Ed25519、RSA OpenSSH、RSA PKCS#1 和加密 PKCS#8 私钥，服务器实际验签。检查公钥误填、错误口令、取消信任、`Ctrl+Enter`、原生确认范围、配置保存与重选、清空输入、切换目标和离页。仅用无敏感信息的文字测试显示切换。深浅色和 850×590 窗口截图为 `qa-output/ssh-inline*.png`，不包含密钥。

UI29 在同一测试服务存活期间先后启动三个独立 QA 进程，分别测试记住三种凭据、重启后复用和更新、忘记后再次重启。使用 `load_state` 验证服务器记录中只有随机引用，删除弹窗逐字核对临时测试账号和回环地址。Rust 测试另外覆盖 DPAPI 密文损坏、身份及指纹不匹配、SQLite 事务回滚和无引用记录清理。

以下两组独立检查可在 Linux 开发机运行。第一组需要 JDK 17 或更新版本、`ss` 和常用命令行工具。它在临时目录运行两个 Java 进程，只采集这两个 PID，验证 IPv4、IPv6、JAR 文件名、工作目录、主类和无 `ss` 时的回退。Docker 部分使用临时命令替身。第二组需要 Python 3 和本机可信 Docker CLI 的绝对路径。脚本将客户端连接到临时 Unix socket 上的测试接口，校验实际模板、全部九个字段和包含已停止容器的请求。两组均不访问宿主机 Docker 守护进程。

```sh
sh src-tauri/src/ssh/inventory/test_linux.sh
python3 -I scripts/ssh-docker-check.py "$(command -v docker)"
```

## 0.6 多集群与 MCP 专项

```powershell
npm exec -- vitest run src/kube src/mcp/share
cargo test --release --locked --manifest-path src-tauri/Cargo.toml -- kube:: mcp::host::
node scripts/kube-fixture.mjs --operations
npm run build:qa
npm run test:operations
```

前端检查旧配置升级、同一配置的多个 Context、独立文件、连接切换、过期请求与权限回收。后端检查会话和命名空间绑定、生产环境判定、过期授权、拒绝额外字段、参数范围和输出过滤。UI25 使用与 UI24 相同的两个客户端版本，验证真实 MCP HTTP 请求和原生弹窗。没有相应客户端时请先按下节准备。

## 0.5 版本管理专项

UI22 和 UI24 需要官方 Windows amd64 版 `v1.38.0`，以便与固定的回环服务端版本一致。源码包不含客户端，解压后将官方文件放在 `release/tools/kubectl.exe`，SHA-256 应为 `c3e0e4e867cb37aa0e84cb40d7a371701381d9d456798d5fa723dc3b440fbd63`。测试脚本会在连接前校验该值。获取和验证步骤见 [Kubernetes Windows 安装说明](https://kubernetes.io/docs/tasks/tools/install-kubectl-windows/)。缺文件时 UI22 会报告跳过，显式要求的 UI24 会失败。

```powershell
npm run test:unit -- src/kube
cargo test --release --locked --manifest-path src-tauri/Cargo.toml kube::
cargo test --release --locked --manifest-path src-tauri/Cargo.toml official_ -- --ignored --nocapture
npm run build:qa
npm run test:versions
```

前两条不需访问发布站。前端覆盖策略与项目环境隔离、进度和取消、过期响应、重试、失效会话和共享时机。Rust 覆盖版本与分支校验、发行商后缀、补丁排序、重定向限制、缓存损坏与恢复、上下文撤权和文件变更。第三条读取 1.20–1.30 的官方分支清单和 Windows amd64 SHA-256，并单独下载官方 `v1.23.17` 至临时目录，检查校验值、客户端自报版本、没有外部客户端时的缓存复用和匿名配置解析。这两项联网测试默认忽略。`npm run test:all` 不依赖版本下载服务。

## 0.4 新增单元和本机测试

| 模块 | 前端 | Rust | 关键断言 |
| --- | ---: | ---: | --- |
| Kubernetes | 17 | 22 | 作用域与环境隔离、资源别名、参数白名单、连接信任、变更确认、文件校验、取消、超时、进程回收和终端输出处理 |
| MCP 共享 | 23 | 5 | 摘要字段、预览遮盖、端口限制、连接代次、无效授权、回环身份检查、真实 rmcp 客户端工具发现与 UDP 查询 |

## 0.3 新增单元和本机测试

| 模块 | 前端 | Rust | 关键断言 |
| --- | ---: | ---: | --- |
| `ports` | 12 | 13 | 真实回环 TCP/UDP、双栈去重、排除已建立连接、归属比对、地址转换、筛选、取消与终止单个外部进程、身份伪造与确认期间端口易主 |
| `http`、`http_client` | 31 | 9 | 请求模板、地址及字段校验、临时草稿、响应保护、真实 GET/POST、授权拒绝、重定向、超时和流式大小限制 |
| `services`、`runner::services` | 7 | 6 | 原生授权前预检、真实 PowerShell 服务端口归属、双服务同时运行、按序等待、失败清理、取消、跨项目隔离与防止重复启动 |

## 0.2 新增单元和本机测试

| 文件 | 新增数 | 关键断言 |
| --- | ---: | --- |
| `src/snippetModel.test.ts` | 6 | 旧版工作区可读，收藏与组合查找有效，原文保留，动态替换限于白名单且无递归，识别缺失值与输出过长 |
| `src/runner/model.test.ts` | 4 | 参数去重与默认值、CMD 和 PowerShell 环境传参、保留模板、拒绝冲突与不安全字符 |
| `src/toolbox/transfer.test.tsx` | 24 | 每次传递新建标签，目标面板载入输入与正确模式，检查 JSON、时间戳、URL、Base64、无效输入与链式转换 |
| `src-tauri/src/workspace/git_diff.rs` | 3 | 在临时仓库核对 HEAD、索引和工作文件，拒绝越界及忽略文件，处理空文件、二进制、超限和中文路径 |

## 0.1 工作区回归用例

表中参数化输入分别计数，共 19 项。前端用例在 `src/store.test.ts`，数据库用例在 `src-tauri/src/storage.rs`，目录识别用例在 `src-tauri/src/workspace/tests.rs`。

| 编号 | 输入与步骤 | 预期 |
| --- | --- | --- |
| U01–02 | 项目 A 读取未完成时切到 B，等待 B 返回，再让 A 成功或失败 | 保留 B 的信息和技术栈，忽略过期错误 |
| U03 | 修改 A 的任务和环境，选中命令与 MCP 工具后切到 B | A 自动保存现场，B 无旧任务，后端只收到监听与检查请求 |
| U04 | 混合导入无权限目录、大小写和分隔符不同的同一路径与已有项目 | 去重、保留有效目录并报告失败数量 |
| U05–06 | 取消目录选择，或返回扫描候选项 | 取消时不扫描，扫描成功后等待用户选择 |
| U07 | 指定项目 IDEA 路径及文件行号，清空项目路径再打开 | 首次使用项目配置并传递行号，随后继承全局配置 |
| U08 | 快速连续编辑并推进虚拟时钟到最后一次修改后 380 ms | 仅保存最后版本，再次刷新不重复写入 |
| U09 | 阻塞第一次写入并请求第二次保存，依次释放 | 写入串行，最新版本完成前不显示已保存 |
| U10 | 模拟磁盘写入失败，随后重试 | 保留待写数据，重试成功后清除错误 |
| U11–13 | 分别载入截断 JSON、未知版本和空项目集合字段 `null` | 显示错误，禁止用默认数据覆盖原数据库 |
| R01 | 临时 SQLite 连续保存两个版本 | 仅有一条记录，解密后得到最新内容 |
| R02 | 已有有效状态时写入超过 32 MiB 的数据 | 拒绝写入，旧状态仍可读 |
| R03 | SQLite 进入只读模式后写入，恢复可写后重试 | 失败时保留原记录，恢复后写入成功 |
| R04 | 同一目录放置 pnpm、Maven、Gradle、Python 和 Cargo 标记 | 识别全部环境，pnpm 不误报为 npm |
| R05 | 构造 160 个合法脚本和多个非法名称 | 仅返回 128 个合法名称 |
| R06 | 解析含中文空格的 `.Md` 文件、双扩展名可执行文件和缺失文件 | 正确解析文档，拒绝危险扩展名和不存在的路径 |

## 真实桌面操作

`scripts/desktop.mjs` 启动 QA 实例，导入源码根目录和 `src-tauri`，保存现场后切换项目，校验任务隔离、拼音搜索、主题及脚本回填。`scripts/workflows.mjs` 执行以下分组。在 UI09 与 UI10 之间，将视口缩到 850×590，检查标题栏宽度，恢复旧任务并正常关闭、重启应用。

| 编号 | 操作 | 预期 |
| --- | --- | --- |
| UI01 | 右键收藏项目，编辑分组和标签，分别搜索有效和无效标签，再取消收藏 | 收藏标记、筛选结果、空状态及分组正确 |
| UI02 | 输入错误变量名，纠正后保存 Dev 变量，切到 Production，再返回 Dev 编辑并取消 | 标记错误行、生产环境警示可见、变量隔离且取消不覆写 |
| UI03 | 新增文档，改名、收藏、筛选，切换项目 | 修改生效，另一项目看不到该资源 |
| UI04 | `Ctrl K` 输入 `@`，用方向键和回车切换项目，打开 `>` 后按 Esc | 选中项可移动，退出后不打开运行面板 |
| UI05 | 输入非法 JSON，再压缩有效 JSON，展开树形节点并新建同工具标签 | 显示语法错误，压缩值准确，新标签为空且原标签保留结果 |
| UI06 | 对中文文本作 Base64 编解码，收藏后筛选 | 编码与 Node 参考值一致，解码还原原文，筛选仅显示收藏项 |
| UI07 | 保存 `echo dockyard-qa`，切换项目搜索，返回后用 `>` 回填，尝试运行并取消 | 项目隔离，回填不启动，取消后无进程和历史 |
| UI08 | 保存非法 HTTP 地址，再添加项目专属 stdio 服务，取消连接，收藏并用 `/` 搜索 | 拒绝非法地址，显示取消提示，其他项目不可见，回到原项目可定位服务 |
| UI09 | 鼠标拖宽项目栏 28 像素，用 `Ctrl B` 折叠再展开 | 宽度误差不超过 2 像素 |
| UI10 | 重启，检查项目栏、资源、命令、工具、MCP、片段、环境变量、请求和服务组 | 配置、收藏、请求模板、步骤顺序和宽度保留，临时标签、响应和参数清空 |
| UI11 | 在空 Git 仓库保存现场，写入 `未提交 笔记.md`，用 `#` 查找旧现场并仅恢复工作台 | 自动发现新文件，首页、详情、恢复框均有差异提示，恢复前任务可追溯，文件内容和 HEAD 不变，无运行任务 |
| UI12 | 保存交接模板，切换环境并收藏，跨项目查找，用 `:` 打开原片段，再另存和删除副本 | 输出随环境改变，片段按项目隔离，原文模式不替换变量，原片段保留 |
| UI13 | 智能识别 Base64，解码含中文的 JSON，再将结果传给格式化工具 | 自动选中解码模式，新增两个标签，输入与格式化结果准确 |
| UI14 | 更新包含两个同名端口参数的脚本，输入非法字符，改成合法值后切换环境和项目 | 只有一个输入框，显示错误，两个位置联动，恢复默认值且没有启动进程 |
| UI15 | 在 UI11 临时仓库内预览未跟踪文件，测试脚本将它暂存再修改，分别检查并排和行内差异 | 工作与暂存版本清晰区分，预览未改变 HEAD、暂存内容和工作文件 |
| UI16 | 汇总两个窗口测试期间捕获的异常和控制台错误 | 两类错误均为空 |
| UI17 | 查找临时 Node 回环服务，过滤协议、地址族和 PID，刷新后点 HTTP | 进程归属与端口正确，外部进程显示「结束进程」，跳转只填地址 |
| UI18 | 发送带项目请求头和环境变量的 GET，查看三种响应视图，保存，切换环境，取消慢请求、测试超时及拒绝 POST，跨项目切换 | 回环服务器收到预期请求，取消 POST 不联网，项目草稿隔离，命令面板始终打开已保存版本 |
| UI19 | 保存两步服务组，调序、改参数，从冲突步骤进入端口管理，再改为成功退出并取消授权 | 首次预检拦截，跳转按端口筛选，取消后无任务，步骤仅在本项目可见，响应与临时参数未写入数据库 |
| UI20 | 视口缩至 850×590，打开三个新页面与服务组编辑器 | 一级导航完整可见，各页无横向溢出，端口行的复制、HTTP、结束进程均未越界，可正常关闭编辑器 |
| UI21 | 导入项目前切到浅色，按数字搜索独立临时服务，在原生对话框先取消、再确认结束进程 | 无需项目即可操作，取消后 PID 和监听保留，确认后退出码为 1，列表自动刷新，仍保留搜索条件，提示已结束及未发现占用 |
| UI22 | 取消再信任临时配置，查询 Pods，通过 MCP 读授权列表，切换命名空间，查服务与日志，拒绝越权参数，取消重启，断开再连接并切环境 | 真实 kubectl 只发 GET，旧共享失效，输出可筛选，切环境后不保留旧连接，原配置可回读 |
| UI23 | 启动回环 MCP 上游，授权摘要、端口及单个工具，从外部客户端初始化、发现、取消及确认调用，停止并重新共享后切项目 | 无令牌和带 Origin 的访问被拒，收到选定工具与真实 PID，转发仅发生一次，凭据未持久化，重新开启轮换令牌，跨项目撤销 |
| UI24 | 用 `v1.38.0` 探测 `v1.20.8+k3s1`，通过 MCP 查询，切换时取消并重试，再切回，断开改手动并打开版本列表 | 匹配 `v1.20.15` 后桌面与 MCP 查询都使用旧版。取消时撤销旧共享并暂停操作，重试成功，切回复用缓存。手动模式提示偏差，禁用 1.19 下载，校验已安装版本并检查窄屏 |
| UI25 | 同一 kubeconfig 新开两个连接，在左侧选择或按方向键切换，按集群授予不同权限，执行 11 个工具，确认和取消生产变更 | 左侧显示在线数量和生产标记，两目标使用独立版本和输出。仅确认后向指定回环端点发送变更。撤销后令牌失效，历史和配置中无日志与令牌 |
| UI26 | 连接本机隔离 SSH 服务，取消首次信任，再用密码和加密私钥登录。展开 Java 与 Docker 明细、按端口查询、刷新、取消和切换环境 | 凭据错误和指纹变化被拒绝。正常显示清单和告警。更换环境隔离服务器配置，未把密码、密钥口令或清单写入项目 |
| UI27 | 从 SSH 进入对外共享，逐次授权并用 Streamable HTTP 调用工具。刷新、返回界面、断开并重连 | 未授权工具不可见，路径不可检索。清单时间和内容同步。断开撤销整次共享，重连需另行授权 |
| UI28 | 选择「粘贴私钥」，使用加密及无口令的 OpenSSH、PEM 私钥登录并断开 | 主机签名验证和清单读取成功。私钥、口令未进入配置，切换目标或提交后输入清空并重新遮挡 |
| UI29 | 保存密码、私钥文件口令和粘贴的加密私钥，重启后登录，替换密码，忘记并再次启动 | 无需回填明文。更新失败保留旧凭据，更新成功后新密码可用。忘记后再次登录需重新输入 |
| UI30 | 创建两个 Agent，切换项目，收起到托盘，重新打开、停止、重启、编辑、轮换和删除 | 各自仅能读取授权数据，原令牌在轮换后失效，删除后释放端口，深浅色及窄窗口布局可用 |
| UI31 | 启动两个不同端口的本机 HTTP 服务，为 Local 与 Dev 分别存储随机凭据。保存相对路径、复制、筛选结果并触发 401 | 每个服务收到自己的 Header 和 Token，筛选不重发，失败展示业务错误和追踪 ID，保存后的配置不回显机密 |
| UI32 | 重启应用，直接复用两套配置。覆盖同名头、关闭继承、跨端口发送，轮换后忘记 Token | 重启后可用，目标站点接收正确凭据。关闭继承或跨源时不带公共头和 Token，忘记令牌不会删除自定义头，其他环境不受影响 |
| UI33 | 从命令面板进入 JWT，检查到期后清空，切到 JSON 路径提取，筛选 `$.items[*].id` | 原始令牌不写入工作区，结果命中两项，`9007199254740993` 原样保留 |
| UI34 | 无项目时新建全局凭据，导入两个项目，创建账号、密钥及连接信息，编辑、收藏、取消复制并切换环境和项目 | 输入超限会完整保留并拒绝保存，编辑不回显已存值。全局凭据可用，其他项目或环境的凭据不可见 |
| UI35 | 重启后用命令面板打开文本脱敏，检查重复替换、手动选区、预览复制、回复还原取消、清空及删除 | 预览不含临时凭据，补充选区保留原映射，清空后拒绝复用，紧凑窗口操作按钮可见，工作区无凭据内容 |
| UI36 | 未添加项目时依次点 HTTP 调试和服务编排，检查其他项目页、命令面板、端口预填、临时请求、切页及首次导入 | 相对地址被拦截，预填后直接切页保留新地址、清除旧请求头。首次 GET 无认证和租户头。第二次手动带入随机令牌，回显默认隐藏，脱敏预览不出现令牌且不重发。临时输入不写入工作区，导入后仍在编排页 |
| UI37 | 在独立工作区连接两个随机回环 SSH 服务，用左侧服务器列表切换清单，测试单目标及多目标授权 | 列表显示当前服务器、在线状态和临时配置。单目标授权不受另一台服务器刷新或断开影响。多目标调用必须指定 `target`，只能读取该目标获准的清单。断开已授权目标后令牌失效 |
| UI38 | 通过 MCP 调用两个固定的回环 HTTP 请求，尝试覆盖地址，确认 POST，再切换环境 | 请求参数保持固定，凭据只发送给所选接口。可选的正文隐藏凭据回显，切换环境后令牌失效 |
| UI39 | 在窄窗口打开 SSH、Kubernetes 和设置，通过标题栏查看项目选择，再返回工作台 | 页面贴齐导航轨，隐藏项目栏，避免横向溢出。项目和环境入口可用，返回后恢复原先的展开状态及宽度 |

编号用于稳定引用。UI21 最先执行，UI12–14 和 UI17–20 在首次关闭前执行，UI15 复用 UI11 的临时仓库，UI11 的耗时包含 UI15。UI16 最后执行。`scripts/development.mjs` 创建随机本机回环 HTTP 服务并在完成或失败后关闭。截图包括 `qa-output/ports-external-light.png`、`qa-output/ports-terminated.png`、`qa-output/ports-compact.png`、`qa-output/http.png`、`qa-output/service-plan.png` 和 `qa-output/git-diff.png`。

## 补充验证

Edge 用例检查 MCP 嵌套参数、校验、结果视图、快捷方式、会话隔离，以及运行面板窄屏、两万行日志虚拟滚动、筛选和后台同步。`scripts/services.check.mjs` 在独立的 Edge 页面模拟 Tauri IPC，检查分步就绪、运行时切换环境、日志跳转、拒绝停止、确认期间进程身份变化、释放一个任务和停止其余任务。额外模拟 `java.exe` 占用 8080，验证取消、错误后刷新、单 PID 终止请求和同端口其他占用提示。这个用例没有访问本机进程表或真实任务。

Rust 和 Node 测试独立验证真实进程及协议通信。桌面回归仅对 UI21 创建的专用服务确认结束进程。命令执行、非测试 MCP 服务、集群写入、HTTP 写入与编排启动只验证取消，未操作系统文件选择框、外部 IDE 或安装器。
