# 技术架构与实施计划

## Windows 应用更新

`src/updater.ts` 管理启动间隔、跳过的版本和本次会话进度。`src-tauri/src/updater/` 根据程序的 NSIS 标记选择安装版或免安装版。前端只能发起检查并按版本操作已选定的更新，无法传入文件路径、下载地址、公钥或启动命令。请求只走 HTTPS，逐次校验 GitHub 跳转地址，限制清单为 64 KiB、程序为 64 MiB。免安装版使用独立公钥，两个渠道均由 Tauri Updater 验证签名和受签名保护的版本。

更新文件验签后进入匿名临时文件，安装前重新读取并验签。运行器在安装确认期间拒绝启动任务。安装版交给 NSIS，免安装版先在同一文件系统写好新程序，保留旧程序并在替换失败时尝试恢复。安装需用户在原生对话框中确认，退出或重启会清理本次临时下载。

## 应用结构

React 负责可视状态和工具交互，Zustand 协调项目、历史与窗口。WebView 只通过有限 Tauri IPC 接触操作系统。Rust 模块按工作区、数据存储、MCP 与运行器划分。拓展入口沿用命令检索条目、工具注册表和独立的传输层，未来资源、提示词、OAuth、代理或工作流必须单独授权。

## 数据设计

个人单窗口工作区以 SQLite 单行事务持久化。`state(id INTEGER PRIMARY KEY, payload BLOB, updated INTEGER)` 内的版本化 JSON 先由当前 Windows 用户 DPAPI 加密，避免明文进入 SQLite 日志。项目以 UUID 标识，记录根目录、技术栈、五套环境变量、首选 IDE、备注、任务、资源与快照。历史记录通过项目 ID 关联。日志正文、工具原始响应与运行中的句柄不进入快照。窗口布局、主题及偏好和项目一起保存。外部编辑的代码只读，命令输出有独立的生命周期。

## 私密空间与脱敏

- `src/privacy` 只在页面组件内保留输入、预览、选区和回复。`private_list` 返回标识、显示名称、类型、范围、收藏和地址存在标志。`private_save` 仅更新用户提供的字段。私密内容不放进 Zustand、工作区 JSON、命令面板索引、工作现场或 MCP 工具清单。主窗口加载时请求关闭 WebView2 密码保存和表单自动填充。
- `src-tauri/src/privacy` 在可见主窗口接收请求。前端先等待工作区保存，Rust 在 SQLite 事务中复核当前项目与环境。`private_entries(id, project, environment, payload)` 的全局行将两个范围列设为 `NULL`。身份、范围、名称、类型、收藏和正文一起经过 Windows 当前用户 DPAPI 加密，解密后校验标识与范围。工作区保存事务同时清理失去项目的记录。
- `private_mask` 对当前范围的已存值用分批 Aho-Corasick 查找，按需追加格式规则。合并相交范围后按原文切片生成随机占位符。预览内的手动选区按字面匹配，已有占位符不参与替换。`sessions` 允许最多四个并行预览，按 UUID 和作用域隔离。15 分钟到期，补充选区不会续期。关闭预览调用 `private_forget`，收起到托盘、页面重载和窗口销毁时 Rust 主动清理。
- `private_list` 对不可解密的条目仅返回不可用标记。`private_mask` 对相同范围的凭据保持完整读取要求，并接受 HTTP 当前视图中已识别的回显值。异步请求登记映射前检查会话版本，避免清空后旧任务再次插入。
- `private_copy` 和 `private_restore` 需要系统对话框确认，确认后复查范围和会话。复制前再次检查字段值和确认文本。还原仅扫描一次，校验全部占位符及最终输出尺寸。两者直接在 Rust 中写入 Win32 剪贴板，只向前端返回布尔值。先写入历史与云排除标志，再写 Unicode 文本。清理前同时核对窗口句柄、随机标记和剪贴板序列号，标记读取暂时失败时有限重试，拒绝覆盖后来的值。

## 交付顺序与验证

1. 建立信息架构、数据边界和安全默认值，检查本机编译条件。
2. 建立桌面外壳、主题、导航与快捷键，检查缩放与构建。
3. 导入真实目录并检验 Git、现场保存、恢复和重启持久化。
4. 用本地测试服务验证 MCP 连接、发现、调用与断开。
5. 联调命令、工具、搜索与环境，验证隔离、失败和取消。
6. 运行自动化测试，检查 Release 桌面窗口并生成 Windows 安装包。

## 模块与调用方向

`visibility.ts` 合并浏览器可见性和 Rust 发出的 `dockyard-tray` 事件。即使 WebView2 仍报告可见，收起到托盘后也暂停非必要轮询、合并项目变更，恢复时刷新。运行中心没有活动任务时不连续请求状态，有任务时前台每 600 ms、收起面板每 1.5 秒、隐藏窗口每 5 秒同步。隐藏的日志视图释放前端副本，回到面板后从 Rust 的限量日志重建，保留清屏位置和筛选条件。常驻 MCP 的查询与授权由 Rust 独立处理。

| 所属层 | 模块 | 职责 |
| --- | --- | --- |
| React | `App.tsx`、`Shell.tsx` | 页面切换、可调整面板、窗口事件、延迟挂载 |
| Zustand | `store.ts`、`model.ts` | 项目切换、快照去重、持久化队列、Git 刷新代次 |
| React | `Palette.tsx`、`suggestions.ts` | 汇聚项目、内置工具、命令、资源、当前可见的 MCP 项和历史 |
| Rust | `workspace` | 限额扫描、只读 Git、事件合并、分类型启动 |
| Rust | `storage.rs`、`dialogs.rs` | DPAPI、SQLite、原生选择与确认、受限文本导出 |
| Rust + React | `runner` | 受管进程、独立输出管道、内存日志、虚拟列表 |
| Rust + React | `ports.rs`、`ports/` | Windows IP Helper 读取本机绑定，关联进程与任务，向 HTTP 编辑器传递本机地址 |
| Rust + React | `http_client.rs`、`http/` | 临时请求、项目模板、受限 reqwest 客户端、原生确认、取消和响应展示 |
| Rust + React | `runner/services.rs`、`services/` | 脚本引用、顺序启动、就绪检查、事件回传和失败回收 |
| Rust + React | `mcp` | rmcp 会话、按需发现、参数校验、可信操作边界及多视图结果 |
| Rust + React | `kube` | 本机文件探测、受限 kubectl 进程、连接与请求的生命周期、资源及日志查询、变更确认 |
| React | `kube/workspace.ts`、`kube/Connections.tsx`、`kube/session.ts` | 按项目和环境管理标签，为每个连接保留独立状态，向共享页提供候选目标 |
| Rust + React | `kube/versions/`、`kube/controller.ts`、`kube/Versions.tsx` | 读取 API Server 版本，解析官方发布分支，校验、缓存及绑定客户端，展示进度和兼容性 |
| Rust + React | `mcp/host`、`kube/shared.rs`、`mcp/share`、`mcp/useSharing.ts` | 回环 Streamable HTTP、逐目标权限检查、原生变更确认、上游转发和整次授权撤销 |
| Rust + React | `mcp/host/agents`、`tray.rs`、`mcp/agents` | 常驻端点、授权项目索引、DPAPI 密文、在线工具接入、托盘和独立调用记录 |
| React | `toolbox` | 静态元数据、按需加载实现、独立标签、CodeMirror 与正则 Worker |
| React | `Snippets.tsx`、`snippetModel.ts` | 项目内检索与收藏，按固定字段单次替换，复制前预览 |
| Rust + React | `workspace/git_diff.rs`、`GitDiff.tsx` | 受限读取 HEAD、索引与工作树中的文件，复用文本对比算法展示差异 |

0.2 保留第 1 版工作区格式。可选的 `projects[].snippets` 缺省为空，片段随项目加密保存和移除。工具间传递的正文只进入内存标签，运行命令仅保存模板及默认值。差异预览在点选文件时请求 `git_diff`，不进入工作现场或历史。

0.3 继续读取第 1 版工作区。项目可选字段 `requests` 和 `servicePlans` 缺省为空。前者保存带变量占位符的命名请求，后者保存步骤顺序、脚本 ID、等待方式、端口和时限。每步历史可带 `planId`、`batchId`、`scriptId`、`stepIndex`。启动状态、编排提示、端口快照、未保存请求和响应均放在持久化对象之外。

0.4 在第 1 版工作区增加可选字段 `projects[].kube[环境名]`，包含 `executable`、`config`、`context` 和 `namespace`。缺省时等用户确认连接。Kubernetes 进程、会话、输出和 MCP 共享状态均不参与持久化。

0.5 增加可选布尔字段 `automatic`，旧数据缺省为 `true`。`executable` 记录手选路径，自动探测或匹配得到的程序仅绑定在当次连接内。托管客户端按 Windows 用户和应用标识共用，与项目数据分离，不随项目导出。

0.6.0 继续使用第 1 版工作区。`projects[].kube[环境名]` 以 `{ selected, connections }` 保存非敏感设置。`selected` 指向当前标签的本地 ID，`connections[]` 逐项保存 `id`、`label`、`config`、`executable`、`automatic`、`context`、`namespace` 和可选的 `production`。载入 0.5.0 的单连接设置时将其作为第一个标签，补齐 ID 和名称。无配置时创建空标签。恢复设置不调用 `kube_connect`，也不恢复共享。kubeconfig 正文、凭据、实际会话及命令结果不写入这些字段。

窗口关闭先询问是否停止活动任务，捕获当前现场并等待持久化，再销毁窗口。单实例插件将再次启动转为激活已有窗口。项目刷新使用代次号丢弃过期响应。文件监听经 350 ms 防抖，切换项目重建监听器。运行器独立于页面，收起面板不停止任务。MCP 会话在项目或环境改变时释放，不重放工具调用。

## SSH 只读检查

`src/ssh` 按需载入。`workspace.ts` 将项目的 `ssh[环境名]` 还原为 `{ selected, servers }`，每台服务器保存标识、名称、主机、端口、用户名、认证方式、文件认证所需的路径和可选的 `credentialId`。无项目时，仅明确记住的服务器进入 `standaloneSsh`。`session.ts` 管理本次会话和清单，校验异步响应的归属。`ConnectForm.tsx` 使用非受控输入框，密码、私钥口令和粘贴内容只随一次连接请求传入。仅手动输入且 `auth = inline` 时发送 `keyContent`，禁止与 `keyPath` 同用。提交和身份变化都会重建凭据输入框。`target.ts` 在首次成功采集后向侧栏与授权页发布会话标识及目标信息，不携带认证材料。切换功能页保留会话，切换项目、环境或服务器时撤销。

`ssh/credentials.rs` 将随机引用、项目、环境、服务器 ID、主机、端口、用户、认证方式、密钥路径和 SSH 主机指纹连同凭据交给 Windows 当前用户 DPAPI 保护。复用时首先要求原主机指纹仍受信任，再在 Rust 内解密并逐项比对。`ssh_connect` 不接受同时复用和传入新凭据。命令接口没有读取已保存明文的操作。文件方式仅保存口令，粘贴方式同时保护私钥和口令。

`storage/credentials.rs` 只在认证成功后暂存待写入的密文，返回随机 UUID。前端把引用写入服务器配置并立即调用 `flush`。`save_state` 在同一个 SQLite 事务中更新 `state`、写入引用对应的 `ssh_credentials(id TEXT PRIMARY KEY, payload BLOB)` 和删除失去引用的旧行。事务失败可重试，先前已提交的配置和凭据保持一致。清除凭据、替换连接身份、删除服务器或项目都通过同一保存流程回收旧记录。

`src-tauri/src/ssh/mod.rs` 只向主窗口注册 `ssh_connect`、`ssh_inventory`、`ssh_status`、`ssh_disconnect`、`ssh_forget`。每次连接有独立 UUID 和取消令牌。连接中、连接成功及断开状态由当前会话和通道决定。Rust 只允许一个活动连接和一个在途查询，断开旧 ID 不会取消新连接。重载或关闭主窗口时清理会话。

`trust.rs` 以规范化的主机名或 IP 加端口为索引，独立使用 Windows DPAPI 加密指纹表，临时文件写入成功后原子替换 `ssh-hosts.bin`。指纹表在同一个应用标识内跨项目共用。首次访问需核对指纹，后续指纹不同直接拒绝。移除旧指纹需单独确认。使用私钥前由原生弹窗展示主机、用户、指纹和认证方式，文件认证另列路径。私钥上限 128 KiB，文件方式拒绝相对路径、UNC 和设备路径。粘贴方式先检查单份私钥的首尾边界，兼容 BOM 和 CRLF。两种方式共用 `russh` 的本机内存解码与签名流程。Rust 请求在析构时清零凭据，解码任务用 `Zeroizing` 包装正文和口令。粘贴私钥不创建临时密钥文件，凭据不会交给本地命令行或系统环境。

`transport.rs` 通过 `russh` 建立 SSH 连接。客户端在密钥交换回调中等待授权，再执行认证。每次查询只申请一个无 PTY 的 exec 通道，固定运行 `sh -s`，从标准输入传入编译期嵌入的 `inventory/collect.sh`，不拼接地址、用户名或筛选条件。合计输出上限 2 MiB，忽略远端原始错误文本。`inventory.rs` 校验协议首尾、字段、长度和数量，只返回结构化字段及本地定义的告警。远端脚本超时和会话闲置由 Tokio 计时。使用方法和可见性边界见 [SSH.md](SSH.md)。

### SSH 与 MCP 共享

`ssh/session.rs` 将 SSH 连接、取消令牌、规范化地址和用户绑定到同一对象。`refresh()` 通过唯一的异步通道请求固定采集，成功后替换内存中的 `Arc<Inventory>` 与采集时间。前端和 MCP 共用同一个查询锁。`ssh_status` 只检查本机连接，时间戳有变化时附带最新快照。进入 SSH 页时同步一次，之后低频检查。读取缓存不会延长远程空闲计时。

`mcp/host/ssh.rs` 仅接受内部会话 ID 和三项权限。Rust 在启动前核实会话与已完成的清单，用实际 SSH 目标生成原生确认文字。路由持有原连接的弱引用，重连不会继承授权。只发布选中的只读工具和 `dockyard_ssh_targets`。会话结束触发 `revoke_on_close`，撤销整次回环共享。HTTP 请求取消或共享停止后，SSH 采集通道检测接收方释放，停止等待。停止共享保留原 SSH 连接。

`ssh/inventory/shared.rs` 只对授权字段进行筛选、统计和分页，未授权路径不参与匹配，告警按类别过滤。客户端仅看到临时编号 `s1`、选中的字段及统计。审计不含查询词、地址、参数和正文。这个版本不新增持久化字段，授权、令牌和清单仅存在于内存。

## Kubernetes 和 MCP 共享

### 从连接标签到共享目标

`Ctrl+0` 打开 Kubernetes 工作区。每个标签使用一个 kubeconfig 文件。同一文件的不同 Context 可分别新开标签，不同文件也可并存。Context 列表来自用户选定的文件，不调用 KubeSphere 平台 API 自动发现集群。每个标签有独立的 `createConnection` 实例，分别管理版本匹配、进行中的请求、命名空间候选和输出。切换标签仅更新 `selected`。切换项目或环境会释放整组实例和会话。未选项目时不持久化标签设置。

| 标识 | 有效范围 | 用途 |
| --- | --- | --- |
| 连接设置的 `id` | 项目和环境 | 选中、重命名或移除本地标签 |
| 内部 `session` | 一次连接 | Rust 管理文件、客户端和请求。与 Context、命名空间共同确定共享候选目标 |
| `dockyard_kube_targets` 返回的 `id` | 一次 MCP 授权 | 客户端用 `k1`、`k2` 等值指定 `target`，重新共享后须重新获取 |

### 客户端选择

1. `kube_versions` 列出有有效安装记录的缓存。`kube_install` 仅接受 `stable`、`1.次版本` 或 `v1.次版本.补丁号` 等版本文本。Rust 生成固定的下载路径，前端和集群均不能指定 URL 或写入位置。
2. `kube_connect` 使用明确选择、探测或从缓存取得的程序。缺少程序且启用自动模式时，先获取稳定版。原生窗口说明选定文件、认证插件以及自动下载策略，确认后才会运行初始程序。
3. `kube_match` 只接受会话中已列出的上下文。用初始客户端运行 `version -o json`，从 `serverVersion` 解析数字次版本并检查字段是否一致。只将数字用于版本选择，发行商后缀仅展示。自动模式先选同次版本，再查缓存，最后查询官方稳定补丁。只有初始客户端在允许的偏差范围内，才可在下载失败时提示并沿用。
4. Rust 使用受限 HTTPS 重定向、请求时限、分块大小限制和同目录临时文件。下载串行执行，等待锁后重新检查缓存。核对官方 SHA-256，用 DPAPI 封存版本和摘要并以目录重命名发布。自动切换时重新检查 kubeconfig 和客户端摘要，验证 `version --client -o json` 的版本与目标一致。受损缓存不会被当作可信程序运行。
5. `kube_connect`、`kube_match` 和 `kube_install` 通过 Tauri Channel 报告进度。请求使用独立 ID，`kube_cancel` 取消对应任务。各连接共用下载缓存，独立绑定客户端。切换 Context 先解除该连接的旧绑定并取消相关查询，再重新匹配。失败与取消不会恢复旧绑定。仅改变命名空间时继续使用当前客户端。两种切换都会清除旧目标，前端丢弃过期响应，新目标的 `get pods` 成功后才可供共享。

### 会话和授权

- 主窗口通过 `kube_probe`、`kube_connect`、`kube_run`、`kube_cancel`、`kube_disconnect` 操作 Rust 会话。路径探测不执行文件。确认后按文件摘要复查 `kubectl.exe` 和 kubeconfig，以只读共享方式保持文件句柄。配置视图只提取上下文、集群名和默认命名空间。每条命令显式附加配置、上下文、命名空间和超时。
- 前端负责预览，Rust 重新解析全部命令和参数。`Command` 仅构造白名单参数数组。Windows 先以挂起状态启动进程，加入关闭时自动终止的 Job Object 再恢复。限量并行读取两个输出流。连接、请求与共享分别使用取消信号。注销会话将取消关联查询。
- `Ctrl+3` 进入「MCP 中心 → 对外共享」。`share_start` 创建唯一作用域。Rust 复查各目标的会话、Context 和命名空间，重新向已连接上游发现工具，生成授权清单。原生确认后才在应用进程内启动 `rmcp` 的 `StreamableHttpService`。`axum` 仅承载 `/mcp`，校验 Host、Origin、查询串和本次 Bearer 凭据，限制请求体及并发。未启用 WebView 的任意网络访问。
- `dockyard_workspace` 只接受固定摘要结构。`share_summary` 只更新同一项目名与环境下的摘要。`dockyard_port` 使用剔除终止身份的只读端口投影。上游工具以本次别名关联原始会话和工具名，原生逐次确认后转发。
- `share_status` 提供内存中的调用摘要，含时间、工具、状态、耗时和适用的目标 ID、命名空间。调用历史不保存文件路径、内部 `session`、参数或返回正文。`share_stop` 按作用域取消，过期回调不能撤销新授权。

### 常驻 Agent 的权限和生命周期

- `--tray` 启动时暂不创建窗口。Rust 从 DPAPI 工作区解出项目索引，只保留当前项目、ID、名称、路径、环境与技术栈。通过同一 `OnceCell` 恢复启用的端点。没有可用配置、任一启用端口启动失败或无法显示图标时回到桌面。托盘点击和无参数的第二次启动按需创建首个 WebView，继续使用原有监听。无窗口时退出只需撤销监听。
- 工作区加载后，`agent_sync` 只同步选中项目 ID 及各项目的 ID、根目录、名称、环境、技术栈。主窗口立即请求 `agent_list`，Rust 通过 `OnceCell` 初始化常驻服务。后续切换项目更新同一份索引，无需重新绑定端口。
- `store.rs` 以当前用户 DPAPI 保护整个 `mcp-agents.bin`，令牌与授权项目路径均在密文内。同目录临时文件同步落盘后原子替换。不存在配置时从空集合开始，密文损坏时拒绝加载和写入。`agent_list`、工作区 JSON、调用记录和日志均不包含令牌，`agent_token` 只向主窗口的复制操作提供凭据。
- `runtime.rs` 为每个 Agent 创建独立的回环监听、凭据、并发限制、最近 30 条内存记录和取消信号。保存、轮换和删除经原生确认。写入成功后才更新对应监听，旧请求随其取消，短时重试端口释放。单端口冲突显示在该 Agent 上，其他监听继续工作。
- `projects.rs` 按项目 UUID 和已授权的目录逐项核对。`dockyard_workspace` 仅接收可选 `projectId`，目录由 Rust 内部选择，规范化后重新核对。返回 Git 摘要前再次检查项目、目录和权限，错误信息不带磁盘路径。`dockyard_projects` 仅返回白名单内仍有效的项目。
- `agent_authorize` 复用临时共享的工具发现、目标校验和原生确认，在所选 Agent 上添加一份内存授权。项目索引变化时取消关联授权，连接撤销信号也会中止正在执行的请求。`dockyard_context` 从这一权限视图返回项目和已授权目标。
- `link` 只接受已授权的当前项目和已确认的在线共享。常驻服务通过弱引用临时使用原始路由，明确排除临时的项目和端口授权。调用同时监听客户端、常驻端点及临时授权的取消信号。手动解除只取消当前接入，临时共享停止则撤销全部下级接入，其他常驻能力保持运行。
- 托盘图标按需创建。收起窗口后在 WebView2 所属线程隐藏控制器，支持 `ICoreWebView2_19` 时请求低内存模式。恢复窗口后重置正常内存目标。监听与权限检查继续由 Rust 处理。第二次启动复用单实例入口并恢复原窗口。退出走原有工作现场保存和任务回收流程，主窗口销毁时统一取消所有监听。

### Kubernetes 工具的授权边界

`kube_connect` 记录连接生效的环境。项目环境为生产或该连接单独勾选生产标记时，此值为 `Production`。连接建立后无法直接切换这个标记。Rust 将实际版本、Context、命名空间验证结果以及撤销信号绑定在会话中。`share_start` 只接收内部会话 ID、Context、命名空间、标签名和三个权限开关。服务端不接受 MCP 客户端传入这些字段。

1. 每个选中目标默认仅允许列出已授权目标和读取本命名空间的 Pods、Deployments、Services。`diagnostics`、`clusterRead` 和 `changes` 分别控制诊断、集群级读取和变更，均默认关闭。工具列表汇总各目标开放的工具，每次调用仍须检查指定目标的权限。Kubernetes API Server 继续按原身份执行 RBAC 检查。
2. `dockyard_kube_targets` 只返回本次授权的目标信息。其他工具只接受本次 ID 作为 `target`。单目标读取可省略，多个目标或任何变更必须显式指定。Rust 按目标和类型化参数组装受限命令，不向客户端提供本机文件路径或内部 `session`，也不允许调用方传入原始命令、替换 Context 或命名空间。
3. MCP 变更仅允许重启单个 Deployment 或将副本数设为 0 至 1000。每次调用均需原生确认，缩至 0 时警告会停止所有副本。生产环境或集群、Context、命名空间带生产标记时额外确认一次。日志的 `filter` 在本机应用。日志与资源描述会尽力过滤敏感信息，结果仍可能包含敏感内容，只交给可信客户端。
4. **撤销以整次授权为单位。** 任一已授权目标断开、改变 Context 或切换命名空间都会停止本次共享，其他目标及同次授权的非 Kubernetes 工具一并失效。切换标签或操作未授权的连接不改变已有授权。切换项目或环境、所选上游失效、主窗口重载或销毁也会停止共享。重新开启时重新授权并生成凭据。

Kubernetes 工具的参数、调用示例和返回字段见 [MCP-SERVER.md](MCP-SERVER.md)。新增内置能力须单独定义输入、结果、确认级别和测试，不转发通用 IPC。

## 联调模块

- `requiresProject` 标识必须依赖项目的页面。首次选择项目时，`switchProject` 保留这些页面和 HTTP 编辑器，清空临时草稿及选中条目。已有项目间切换仍返回首页。
- 临时 HTTP 请求只使用完整地址，发送 `projectId: null` 且不传 `profileId`。`http/drafts.ts` 为临时模式保留一份独立的内存草稿。项目模式按项目 ID 隔离多份草稿。Rust 加载凭据前要求有效项目 ID。
- `http_save_profile` 只接受主窗口的输入。`http_client/profiles.rs` 检查字段与总大小，将随机 ID、项目 UUID、环境、规范化目标源、公共头及令牌组成独立 DPAPI 密文。编辑时仅允许复用相同项目、环境、源和名称下的值。前端拿到 Base URL、配置 ID、头名称、启用标记和是否有令牌。`save_state` 在同一事务内写入工作区与独立密文，并回收替换、移除或已删项目的旧记录。
- `http_send` 先构造受限请求，随后按配置 ID 解密、重新核对范围并按名称合并。跨源、错误环境、已回收 ID 都不能读取对应凭据。用户显式请求头优先。合并后仍限制行数和字节数，检查方法覆盖头并执行原生确认。已识别的凭据回显在返回 WebView 前遮盖。响应仅留在当前编辑页。
- `list_ports` 在阻塞线程读取 IPv4/IPv6 的 TCP 监听和 UDP 绑定。进程表提供名称，`IsProcessInJob` 识别任务树。前端确认释放后复查新快照，调用 `runner_stop` 时只传任务 ID。
- 主窗口的 `terminate_port_process` 接收完整端口绑定、PID、进程名和创建时间。Rust 复查端口归属、Job 归属、Windows 登录身份、关键进程标记和实际程序路径，用原生对话框单独确认。确认后复查绑定与身份，沿用同一进程句柄执行 `TerminateProcess`，等待退出最多 3 秒。禁止并发弹出多个结束确认框。该接口不接受任意 PID、命令行或跳过授权的选项。
- `http_send` 在 Rust 校验地址、方法、头字段、载荷和超时。每次请求以 ID 登记一次性取消通道。`http_cancel` 可中断等待授权或传输。原生 TLS 校验证书，禁用跳转、代理与自动重试，响应按块限量读取，网络错误映射为固定代码。前端检查请求 ID，丢弃离页或切换环境后的过期结果。未扩大 WebView 的 `connect-src` 权限。
- `start_services` 先核对整组不可变的请求，再进行一次原生授权。每步复用 `Runner` 的进程管理与日志。`Channel` 将任务 ID 和步骤序号送回发起方，按启动时的项目及环境登记。等待期间检查取消标记、历史常驻进程和当前条件。TCP 条件只认可当前 Job 持有的监听。异常时逆序停止本次登记的任务，保留其他进程。`cancel_services` 用于启动阶段，成功后的整组停止复用运行中心的任务接口。

## 存储约束

```sql
CREATE TABLE IF NOT EXISTS state (
  id INTEGER PRIMARY KEY CHECK(id=1),
  payload BLOB NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ssh_credentials (id TEXT PRIMARY KEY NOT NULL, payload BLOB NOT NULL);
CREATE TABLE IF NOT EXISTS http_profiles (id TEXT PRIMARY KEY NOT NULL, payload BLOB NOT NULL);
```

`payload` 解密后是 `Data` 第 1 版，包含 `current`、`projects`、`runner`、`mcp`、界面偏好与最近使用的操作 ID。`projects[].work` 是可编辑现场。`projects[].snapshots[]` 保存独立快照。`runner.scripts` 及 `runner.history` 通过 `projectId` 关联，`mcp.bindings` 将服务 ID 映射到项目集合。会话句柄、原始响应、命令输出和工具箱草稿不持久化。

采用单行事务保持项目和引用一致。数据变更静默 380 ms 后进入串行写队列。保存前限制序列化大小为 32 MiB。解密或版本校验失败时停止写入，避免空配置覆盖旧库。单行方案会放大大工作区的写入开销，数据量增长时可按项目与历史拆分密文行并增加显式迁移。

## 后续扩展

内置工具新增 `toolbox/registry.ts` 条目并通过动态导入挂载。自定义命令使用 `runner` 的同一确认和 Job Object 流程。MCP 的资源、资源模板、提示词与工具使用区分方法的请求枚举。新增传输或认证由 Rust 管理凭证和会话。未来工作流、IDE 联动、数据库与容器操作应复用这些能力，在每次产生副作用前保留明确授权。前端未开放通用文件系统、任意进程终止或无条件 shell 权限。
