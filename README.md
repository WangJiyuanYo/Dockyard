# Dockyard 开发坞

Windows 开发工作台。打开项目后，把当前任务、下一步、文件行号和文档放在同一处。切换项目会保存现场，返回后可以先检查 Git 差异，再按需打开 IDE 和终端。核心功能在本机运行，无需账号、模型或后台 Web 服务。

## 第一次使用

从 [GitHub Releases](https://github.com/WangJiyuanYo/Dockyard/releases/latest) 下载已发布的 Windows x64 版本。在 Assets 中选择以 `-setup.exe` 结尾的安装包，或直接运行另一个 `.exe`。0.10.0 及更早版本需要手动升级一次。手动升级前请正常退出旧版，包括托盘中的实例。以下列出 0.12.2 的本地构建文件。

| 用途 | 文件 |
| --- | --- |
| 免安装，双击启动 | `release/Dockyard_0.12.2.exe` |
| Windows x64 安装包 | `release/Dockyard_0.12.2_x64-setup.exe` |
| 源码包 | `release/Dockyard_0.12.2_source.zip` |

自行构建的安装包位于 `src-tauri/target/release/bundle/nsis`，代码签名需另行处理。运行依赖 Windows WebView2，安装器可在缺失时引导下载。应用自身不需要 Node、Rust、Java。项目脚本、Git、编辑器与第三方 MCP 服务使用各自的本机工具。

1. 拖入项目文件夹，或按 `Ctrl O` 选择目录。批量扫描仅展示候选，勾选后加入。
2. 在工作台填写任务与下一步。展开「关联文件与文档」，每行填写一个文件、`路径:行号` 或网址。按 `Ctrl S` 命名当前现场。
3. 右键项目可收藏、打开或进入设置。项目设置支持分组、标签、备注、IDE 和五个环境。编辑环境变量后点击「保存变量」。生产环境在标题栏标红。
4. 按 `Ctrl J` 查看项目脚本。选择只会填入编辑器。核对具体命令、工作目录和当前环境后再执行。切换项目时任务保留，可从任务列表停止。
5. 按 `Ctrl K` 搜索项目、工具或命令。选中现场可查看当时的分支、提交、变更文件和操作摘要。点击「继续工作」选择要打开的窗口，也可取消所有打开选项，仅恢复笔记和环境。
6. 在「MCP 中心」导入 `examples/mcp/servers.json`。先按 `MCP.md` 核对服务配置再启用。示例在选择 Dockyard 源码目录为当前项目时可直接定位脚本。

默认 IntelliJ IDEA 路径为 `D:\Users\<当前用户>\PycharmProjects\IntelliJ IDEA\bin\idea64.exe`，全局与项目级都能修改。检测到 Maven、Gradle 时优先 IDEA，其他项目默认 VS Code。Windows Terminal 不可用时打开系统命令提示符。

## 0.12.2 请求与脱敏

- 从端口管理打开临时请求后，切页返回保留新地址，不带入之前的请求头和正文。HTTP 脱敏预览会匹配本次请求中已识别的凭据回显。
- MCP 搜索时只对匹配内容生成脱敏预览。运行日志的项目或环境与当前工作区不一致时，会提示先切回对应范围。
- 单条凭据无法解密时，其他凭据仍可使用。自动脱敏会等待当前范围内的凭据全部可读，避免漏掉已保存的敏感值。

## 0.12.1 空工作区导航

- `Ctrl+8` 直接打开 HTTP 调试器。没有项目也能输入完整地址、配置参数和发送请求，或从端口管理带入地址。临时草稿仅驻留内存，打开项目后清空。
- `Ctrl+9` 打开服务编排。首次使用可在此添加项目，导入后直接配置服务组。工作现场、项目资源和项目片段也有各自的项目引导。

## 0.12.0 私密空间

按 `Ctrl+Shift+L` 或在 `Ctrl+K` 搜索「私密空间」。新建凭据时可选账号密码、密钥、连接信息或私密文本。默认仅供当前项目的当前环境使用，也可选全局。保存后按字段复制，需在 Windows 对话框中确认。工作台在 30 秒后尝试清除本次复制的内容，保留后来复制的新内容。

分享配置或报错前，进入「文本脱敏」粘贴原文，按 `Ctrl+Enter` 生成预览。运行日志、HTTP 响应和 MCP 调用结果也提供脱敏入口。检查预览，选中遗漏的内容点击「脱敏选中内容」，再复制结果。保留此页，在 15 分钟内点击「还原回复」并粘贴对方返回的文本，可在本机确认后复制还原结果。

凭据由 Windows 当前账户加密保存，不向 MCP 或 Agent 提供读取权限。脱敏需要主动操作，不会拦截其他应用的请求或重写原文。规则会有遗漏，尤其是编码、拆分或跨环境的内容。详见 [私密空间使用说明](PRIVACY.md)。

## 0.11.0 应用更新

按 `Ctrl+,` 打开「设置 → 应用更新」。正式版在启动约 8 秒后检查 GitHub 最新正式版，每 24 小时至多自动检查一次。可以关闭自动检查，或随时点「检查更新」。单独以 `--tray` 运行的 MCP 不会主动检查，打开桌面后才开始调度。

- 点击状态栏的新版提示查看说明。「跳过此版」只隐藏当前版本提醒，手动检查仍能下载或撤销跳过。
- 点击「下载更新」后可切换页面或取消下载。若网络代理能打开 GitHub 但下载失败，可勾选「GitHub 下载站直连」后重试，仅对 `release-assets.githubusercontent.com` 生效。
- 安装前先保存临时草稿，停止任务和编排。点击「安装并重启」后，工作台将保存现场和偏好，再弹出原生确认框。取消安装时保留本次下载，退出应用后需要重新下载。
- 安装版启动 NSIS 升级并重启。免安装版在原目录替换正在使用的文件，保留文件名，旧程序备份为 `原文件名.旧版本号.bak`。如果存在同名备份，请先移走。目录只读时可手动下载到可写目录。
- 检查更新只访问 GitHub，不发送本地项目、凭据或工作现场。下载后和安装前都验证更新包签名与签名中的版本。Windows Authenticode 代码签名尚未配置。

## 0.10.0 日常联调

- 按 `Ctrl+8`，打开「环境设置」，保存当前环境的 Base URL、公共请求头和 Bearer Token。只需建一次 `/users/42` 这样的请求，切换到已配置的其他环境就能复用。`Ctrl+S` 保存模板，`Ctrl+Enter` 发送。凭据、跨源策略及故障排查见 [HTTP.md](HTTP.md)。
- 按 `Ctrl+K` 搜索「JWT 内容查看」，在本地解码头部和载荷，检查签发、生效与到期时间。它不验证签名，不能据此判断身份或权限。
- 搜索「JSON 路径提取」，用 `$.items[*].id` 批量取值，用 `$.items[0]["user.name"]` 访问含点号的键。保留大整数，支持压缩与复制。路径不支持任意代码、递归搜索或脚本过滤器。
- 只需 MCP 时，在已启用常驻 Agent 的情况下，从项目根目录运行 `.\release\Dockyard.exe --tray`。首次打开窗口前不创建 WebView2。已有窗口的「收起到托盘」继续保留未保存的界面状态。

## 为本机 Agent 提供常驻 MCP

1. 按 `Ctrl+3`，选择「常驻 Agent」，输入名称并勾选允许读取的项目。默认从固定端口 `18643` 开始，可另外允许查询本机端口。
2. 保留「随 Dockyard 启动」，保存并核对系统授权窗口。点「复制配置」，在可信客户端配置 Streamable HTTP。复制的内容含完整令牌，请放在客户端的安全存储中。
3. 让客户端调用 `dockyard_context`，一次查到已授权项目和工具目标。查看 Git 摘要时，把项目 `id` 作为 `projectId` 传给 `dockyard_workspace`。状态栏可直接返回管理页。
4. 点击「收起到托盘」即可隐藏窗口并保持服务运行。单击托盘图标或再次启动 Dockyard 可恢复窗口。关闭主窗口或选择「退出并停止 MCP」会停止所有监听。下次启动自动恢复已启用项。
5. 每个 Agent 有独立的端口、令牌和项目白名单。停止、重置令牌或删除只影响选定的 Agent。

在「常驻 Agent」点击「授权工具」，勾选 SSH、Kubernetes、已保存的 HTTP 请求或其他 MCP 服务。确认后沿用现有端口和令牌，客户端刷新工具列表即可调用。详细步骤与权限见 [MCP-SERVER.md](MCP-SERVER.md)。

## 0.8.2 SSH 服务器与 MCP 查询

1. 按 `Ctrl+Shift+S`，输入 Linux 主机、端口和用户名。认证方式可选「密码」「私钥文件」或「粘贴私钥」。直接粘贴时请包含 `BEGIN` 和 `END` 行。仅加密私钥需要口令。
2. 如需免输重连，勾选「记住凭据」或「记住私钥口令」，再点「连接并检查」。首次连接核对主机 SHA-256 指纹。登录成功后，Dockyard 保存配置并用当前 Windows 账户加密凭据。下次直接连接，私钥登录仍需确认。可通过「重新输入」更新，或点「忘记凭据」移除。
3. 在「Java」搜索端口、PID、应用名或路径，展开一行即可查看 JAR、工作目录、Java 程序路径和 TCP 监听端口。在「Docker」查看容器、镜像、状态、端口映射、网络和 Compose 项目与服务。点「刷新」重新读取，或用下载图标将当前视图的筛选结果和统计导出为 JSON。
4. 需要用其他客户端查询时，点击「MCP 共享」，选择「Java 进程」「完整路径」或「Docker 容器」，点「开启共享」并核对系统确认窗口。点击「复制配置」交给可信的本机 MCP 客户端。路径需单独勾选，仅在授权 Java 后可选。
5. 例如用 `dockyard_ssh_java` 传入 `{"port":8080,"refresh":true}` 查当前监听，用 `dockyard_ssh_docker` 传入 `{"port":8080}` 比对同一次采集的端口映射。详细示例见 [MCP-SERVER.md](MCP-SERVER.md)。

SSH 只读检查使用内置 Rust 客户端，Windows 无需另装 SSH 工具。在同一项目环境或独立工作区最多同时连接 12 台服务器，切换服务器时保留各自的 Java 和 Docker 清单。切换项目或环境会断开原工作区的会话，每台服务器连续 15 分钟未检查会单独断开。MCP 可对多台在线服务器分别授权。远端依赖、权限与故障排查见 [SSH.md](SSH.md)。

## 0.6.0 多连接与 MCP 共享

1. 按 `Ctrl+0` 打开 Kubernetes。选择可信的 kubeconfig，可在「预选上下文」指定 Context。点击「连接集群」，在系统窗口核对文件路径。连接后核对集群、Context 和命名空间，查看自动执行的 `get pods` 结果。
2. 同一份 kubeconfig 有多个 Context 时，用「从此配置新开…」选择另一个 Context。使用多份文件时，点「添加连接」并为新标签选择另一份 kubeconfig。逐个标签确认连接后，可来回切换、对照输出。Dockyard 只连接指定的 kubeconfig 目标，不会通过 KubeSphere 平台自动发现集群。
3. 每个标签独立匹配 `kubectl`，可同时连接不同版本的集群。切换项目或环境会断开所有标签。返回或重启后仅恢复按项目和环境保存的非敏感设置，不自动连接。没有项目时，设置仅在当前窗口内保留。
4. 在非生产项目环境里连接生产集群时，连接前勾选「标记为生产集群」。这个标记仅作用于该连接。项目环境为 `Production` 时所有连接都启用生产保护。
5. 点击 Kubernetes 页的「MCP 共享」，或按 `Ctrl+3` 打开「MCP 中心」并选择「对外共享」。勾选已成功查询 Pods 的目标，逐个决定是否开放「诊断」「集群级读取」「变更」。三项默认关闭，基础查询只列出授权目标和各自命名空间内的 Pods、Deployments、Services。授权不改变 Kubernetes RBAC。
6. 点击「开启共享」并确认范围，仅把配置交给本机可信客户端。先调用 `dockyard_kube_targets` 取得本次目标 ID。多目标操作必须指定 `target`，重启和扩缩容即使只有一个目标也必须指定。每次变更都要在原生窗口确认，生产环境或带生产标记的目标还需再次确认，缩至零副本会显示警告。

切换标签不改变授权。**任一已授权目标断开、改变 Context 或切换命名空间，都会撤销整次 MCP 共享**，包括同次授权的其他工具。再次开启临时共享后需更新凭据并重新查询目标 ID。日志和描述虽会尽力过滤，仍可能含敏感信息。Kubernetes 工具的调用示例见 [MCP-SERVER.md](MCP-SERVER.md)。

### kubectl 与本机工具

- 默认开启「自动匹配 kubectl」。按当前 Context 读取 Kubernetes 服务端版本，优先使用同一次版本的客户端，缺少时从缓存取用或从官方站下载并校验 SHA-256。改变 Context 会重新匹配，仅切换命名空间会沿用该标签的客户端。匹配过程不修改系统 PATH、kubeconfig 或集群版本。
- 受限网络可在断开该连接后通过「版本管理」预下载，或关闭自动匹配并指定 `kubectl.exe`。本机免安装目录另备 `release/tools/kubectl.exe` 用于探测，安装包与源码包均不包含该程序。版本范围、`get pods -o wide` 等命令和操作限制见 [KUBERNETES.md](KUBERNETES.md)。
- MCP 共享默认关闭，仅监听 `127.0.0.1`，每次开启生成新凭据。还可单独选择项目摘要、本机端口查询和已连接的上游工具。内置工具不提供任意命令执行或进程终止功能。上游调用需逐次确认，可能产生副作用。

## 0.3 本地联调

- 按 `Ctrl 7`，输入 `port:8080`，在 `java.exe` 所在行点「结束进程」，核对 PID、程序路径和端口后确认。无需选择项目。此操作会强制结束该进程并中断它的所有连接，完成后自动刷新。系统关键进程、其他登录会话和无法核验的进程只读。Dockyard 受管任务的「释放」会停止整棵任务树。详见 `PORTS.md`。
- `Ctrl 8` 编辑临时或项目 HTTP 请求，配置查询参数、请求头、JSON 或文本正文和超时。发送后查看状态、耗时、大小、响应头与格式化结果。项目模板可引用 `${env.name}`、`${env.KEY}` 和 `${project.name}`。生产环境和可能更改数据的请求需要再次确认。
- `Ctrl 9` 组合运行中心脚本。可先等构建成功退出，再等 API 开始监听，最后启动前端。等待期间可取消，失败后清理本批启动的进程。进程清理不会撤销已写入的文件或数据。
- 从 `Ctrl K` 搜索已保存请求，或输入 `>` 加服务组名称定位编排。打开条目、切换环境和恢复工作现场都不会自动发送请求或启动服务。

## 0.2 新功能

- 工作台的「Git 工作区」按暂存状态分组。点击文件名只读预览，右侧图标继续用 IDE 打开。可在「并排」与「行内」之间切换，支持单侧不超过 512 KiB、最多 5000 行的 UTF-8 普通文件。超限、冲突、链接、二进制文件可回 IDE 处理。
- `Ctrl J` 打开运行中心，输入 `npm run dev -- --host {{host}} --port {{port=8080}}`。填写必填参数，核对默认值及预览。保存的是模板，默认值会保留，临时输入不写入历史。参数字符和变量规则见 `RUNNER.md`。
- `Ctrl 4` 打开「智能识别」，手动粘贴内容。根据建议解码 Base64、转换时间戳或处理 JSON 等，点击结果栏「传递」可在新标签继续处理。应用不在后台读取剪贴板。
- `Ctrl 6` 新建项目片段。支持分组、收藏、全文搜索、另存副本、预览和复制。默认保持代码原样。启用「替换项目变量」后可插入 `${project.name}`、`${project.path}`、`${git.branch}`、`${git.commit}`、`${env.name}`、`${work.task}`、`${work.next}`。缺少上下文时仍可复制原文。片段不会执行或读取环境密钥，复制前请核对笔记等自由文本。

## 键盘与布局

| 快捷键 | 操作 |
| --- | --- |
| `Ctrl K` | 命令面板，支持拼音、首字母和模糊匹配，方向键选中，Enter 打开，Esc 关闭 |
| `@`、`>`、`/`、`#`、`:` | 在面板中分别限定项目、命令、MCP、工作现场、项目片段 |
| `Ctrl 1`、`Ctrl 2` | 工作台、现场 |
| `Ctrl+3` | MCP 中心，在「对外共享」选择目标和权限 |
| `Ctrl 4` 至 `Ctrl 6` | 工具箱、资源、片段 |
| `Ctrl 7`、`Ctrl 8`、`Ctrl 9` | 端口管理、HTTP 调试、服务编排 |
| `Ctrl+0` | Kubernetes 连接标签与 kubectl 命令 |
| `Ctrl+Shift+S` | SSH 服务器，按端口、应用路径或容器检索 |
| `Ctrl+Shift+L` | 私密空间。文本页内 `Ctrl+Enter` 生成预览、脱敏选区或请求还原 |
| `Ctrl O`、`Ctrl S` | 添加项目、手动保存现场。HTTP 页内 `Ctrl S` 保存当前请求或环境设置 |
| `Ctrl Enter` | 在 HTTP 页发送当前请求 |
| `Ctrl B`、`Ctrl Shift B` | 切换项目栏、工作台快捷栏。SSH 和 Kubernetes 自动隐藏项目栏，可从标题栏切换项目 |
| `Ctrl J`、`Ctrl Enter` | 切换运行面板，在命令编辑器中请求运行 |
| `Ctrl ,` | 应用及项目设置 |

拖动面板分界线调整尺寸，设置中可重置。窄窗口自动让出右侧空间。工具箱可同时打开多个标签，输入和结果仅在当前窗口内存中保留。

## GitHub 自动构建与发布

推送 `main` 的应用源码、依赖或构建配置变更会触发 [Windows 构建与发布](https://github.com/WangJiyuanYo/Dockyard/actions/workflows/windows.yml)。日常构建只生成临时文件。仅修改文档或流水线时，可以手动运行。

1. 在仓库的 **Actions → Windows 构建与发布** 点击 **Run workflow**，选择 `main`。
2. 只想试用时保持复选框未勾选。完成后进入本次运行，在页面底部 **Artifacts** 下载压缩包，保留 7 天。
3. 要公开发布时，勾选「测试通过后公开发布到 GitHub Releases」，再点击 **Run workflow**。绿色通过后，打开 **Releases** 查看 `v版本号`、安装包、免安装版、`SHA256SUMS.txt`、`latest.json` 和两个 `.sig` 签名。GitHub 也会提供对应提交的源代码归档。
4. 如果任务标红，点开失败的步骤查看日志。临时网络问题可选择 **Re-run failed jobs**。若 `main` 已更新，从最新提交重新运行。已有版本标签会阻止重复发布。

**准备下一个版本**时，在仓库根目录运行 `node scripts/release-version.mjs 0.11.1`，把示例换成新版本号。它只同步前端、Tauri、Cargo 及锁文件，不会提交或推送。运行 `node scripts/release-version.mjs` 可只检查版本。可选的更新说明放在 `.github/releases/0.11.1.md`。检查变更并提交到 `main` 后，按上述步骤发布。

流水线从锁文件安装依赖，运行前端、Node MCP、Edge 界面、Rust 格式和 Release 测试，校验 Windows 产品版本、安装包完整性及 SHA-256。只有手动发布任务能写入仓库，使用 GitHub 本次运行的临时令牌，无需配置个人令牌。原生窗口专项仍按 `TESTING.md` 在本机执行。

在下载目录运行 `Get-FileHash -Algorithm SHA256 .\Dockyard_0.11.0_x64-setup.exe`，与同一发布页的 `SHA256SUMS.txt` 对照。不同构建机产生的文件可能不同。应用内更新需要 `DOCKYARD_NSIS_SIGNING_KEY` 与 `DOCKYARD_PORTABLE_SIGNING_KEY` 两个仓库 Actions Secrets，只有手动正式发布的签名步骤读取。请妥善备份私钥，不要把它们提交到仓库或写入日志。直接更换密钥会使已发布客户端无法验签。

## 开发与打包

Windows x64，安装 Visual Studio C++ Build Tools、Windows SDK、WebView2、稳定版 Rust MSVC、Node.js 22.12+ 与 npm。当前构建机使用 Node 24、Rust 1.100.1。源码包含 `package-lock.json` 与 `src-tauri/Cargo.lock`。在 PowerShell 中进入仓库根目录。

```powershell
Set-Location -LiteralPath 'D:\codes\Dockyard'
npm ci
npm run tauri -- dev
```

开发期 Vite 仅绑定 `127.0.0.1:1420`。单独运行 `npm run dev` 可预览样式，系统接口需要 Tauri 窗口。生产版内嵌前端资源，字体与编辑器无需联网。

```powershell
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --release --manifest-path src-tauri/Cargo.toml
cargo clippy --release --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
node --test examples/mcp/ui.check.mjs
node src/runner/panel.check.mjs
node scripts/services.check.mjs
```

运行 `npm run test:all` 可依次执行前端、MCP、Rust、Edge 界面测试，构建 QA 版并操作真实桌面窗口。该命令会重置独立 QA 工作区。分组复测可用 `npm run test:unit`、`npm run test:rust`、`npm run test:ui`，详见 `TESTING.md`。

`npm test` 运行 Vitest 与真实 Node MCP 服务测试。Rust 测试需要可从 PATH 启动 `git.exe` 和 `node.exe`，会在临时目录创建测试仓库、启动受管测试进程和回环 HTTP 服务。三组单独的界面测试使用已安装的 Microsoft Edge 和模拟 IPC，测试代码不进入正式应用。

### 真实桌面验收

```powershell
npm run build:qa
npm run test:desktop -- --dialogs
npm run test:ssh
npm run test:agents
npm run test:http
node scripts/measure.mjs
```

测试构建用 `dev.dockyard.workbench.qa` 和独立的 SQLite 文件，测试会重置该标识下的项目数据。不要用测试版保存工作。桌面脚本在临时回环端口连接此测试进程的 WebView2，检查项目、现场、Git、工具、命令、端口联动、HTTP 往返、编排、布局和重启持久化。传入 `--dialogs` 会操作原生授权窗口，另行验证临时进程、MCP 及 Kubernetes 连接。后者需要放置 `release/tools/kubectl.exe`，缺失时明确跳过 UI22。截图和 `desktop-results.json` 写到 `qa-output`。`measure.mjs` 单独启动无调试连接的测试程序，稳定后采样 10 秒。

`npm run test:versions` 在同一个 QA 构建上额外验证跨集群自动下载和缓存复用。`npm run test:operations` 验证双集群同时在线、MCP 权限隔离、12 个 Kubernetes 工具的实际调用、原生变更确认和令牌撤销。两个专项串行运行，均使用临时匿名回环集群，首次匹配客户端需要连接官方发布站。准备步骤和独立的 Rust 下载测试见 `TESTING.md`。

### 正式安装包

```powershell
npm run tauri -- build --bundles nsis --ci
```

**最后运行正式构建。** `build:qa` 复用 Cargo 输出目录并将测试程序另存到 `qa-output/dockyard-qa.exe`，正式构建会重新嵌入正式标识。首次打包需要联网获取 NSIS，Tauri 会校验工具包摘要。分发前应按组织要求签名和验证安装器。

## 数据与安全

- 加密数据库在 `%LOCALAPPDATA%\dev.dockyard.workbench\dockyard.sqlite3`。备份前退出程序，恢复需要原 Windows 用户的 DPAPI 密钥。移除项目仅删除工作台内相关记录，不触碰项目文件。
- 常驻授权与令牌另存于同目录的 `mcp-agents.bin`，由当前 Windows 账户的 DPAPI 加密。恢复旧备份可能恢复旧令牌，恢复后建议重置令牌。
- 现场记录工作上下文，不保存文件内容或补丁。Git 差异比较分支、提交 ID 和变更路径及状态，无法区分同一路径、同一状态下的两次编辑。自动记录去重，每项目保留最近 40 个普通自动现场，手动与收藏不参与淘汰。
- 运行命令和本地 MCP 服务具有当前用户权限。连接、调用和命令均需核对原生提示。依赖项脚本及第三方服务自行产生的文件或网络行为超出工作台控制范围。
- 仅供自己查用的凭据请放入私密空间。需要被脚本读取的值请单独配置项目环境变量，参数中引用 `${env.KEY}`。常见凭证脱敏无法识别所有自由文本、编码后的内容或分散输出。导出和剪贴板会离开加密存储，应先人工检查。
- 暂以 Windows 为交付平台。其他平台尚需实现凭证存储、进程组和应用启动适配。MCP 的本地 Schema 校验覆盖常见字段，复杂约束以服务端为准。尚未实现多设备同步、OAuth 或 AI 代理。

## 文档索引

| 文件 | 内容 |
| --- | --- |
| `DESIGN.md` | 产品工作流、页面结构、视觉与交互约定 |
| `RESEARCH.md` | 同类工具的功能对照、官方资料与操作示例 |
| `ARCHITECTURE.md` | 持久化、IPC、模块边界和扩展方式 |
| `PRIVACY.md` | 私密凭据、脱敏、还原与剪贴板的安全边界 |
| `MCP.md` | 服务配置、真实连接测试、授权和重连 |
| `MCP-SERVER.md` | 常驻 Agent、本机临时共享、逐目标授权、工具调用示例与撤销 |
| `KUBERNETES.md` | 多 Context、多文件连接、逐连接版本匹配、命令清单及变更确认 |
| `SSH.md` | 密码与私钥登录、主机指纹、远程 Java 和 Docker 清单及 MCP 授权 |
| `RUNNER.md` | 命令模板、执行与日志生命周期 |
| `PORTS.md` | 本机端口查询、进程归属和释放限制 |
| `HTTP.md` | 接口调试、请求模板、凭证与响应限制 |
| `SERVICES.md` | 服务组配置、启动顺序、失败处理和停止 |
| `src-tauri/src/workspace/WORKSPACE.md` | 项目发现、Git 读取和打开策略 |
| `src/toolbox/TOOLBOX.md` | 工具行为、限制与注册方式 |
| `TESTING.md` | 自动化用例、复测步骤、预期结果与测试隔离 |
| `VERIFICATION.md` | Windows Release 验证记录及限制 |
