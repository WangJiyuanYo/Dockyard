# Windows Release 验收记录

2026 年 12 月 26–27 日，Windows x64 Build 26300，16 个逻辑处理器，Rust 1.100.1，Node 24.16.0。12 月 26 日测试使用 WebView2 159.0.4402.55，0.8.0 桌面回归使用 159.0.4402.78。所有耗时与内存均来自本机优化构建，无跨设备保证。

## 可执行文件

| 产物 | 字节数 | SHA-256 |
| --- | ---: | --- |
| `release/Dockyard_0.1.0_x64-setup.exe` | 4,170,976 | `02938AB554A97CE5B70B1150C731642E048E4D5CA45989A6D09C4941237460FF` |
| `release/Dockyard_0.1.0.exe` | 15,416,832 | `468E8497CB47567A5ECD89BEFA7A08F398C0FFC6629AE48562A667E7D358B6F2` |
| `release/Dockyard_0.2.0_x64-setup.exe` | 4,195,582 | `7AB1ACE4A6EEC3DF0DECB7F33DEC54CB870F43004B7DAAA19F5DE6FD309169FE` |
| `release/Dockyard_0.2.0.exe` | 15,557,120 | `A5FF5B0B38ECE6258B32A5C745999B301FFCD96243A78E7ED93DC03B23454342` |
| `release/Dockyard_0.3.0_x64-setup.exe` | 4,267,672 | `7A6BEDF485C68D51C56ACE72551996BEEC53B26ADB9584F3AF972C5D209BC839` |
| `release/Dockyard_0.3.0.exe` | 15,794,176 | `5825D0BE5F3D4FC5426E5F817422C5749843862D3C076653F46722D919439238` |
| `release/Dockyard_0.3.1_x64-setup.exe` | 4,282,667 | `86A78760EE8A68203B9E5E4FBB41D8CFFB5795B258EE9E766D526797196C6428` |
| `release/Dockyard_0.3.1.exe` | 15,884,800 | `03AF48218D7E77B0D85B71F9CFDDA97C45C3750BBBE000D6181F38F56DDE0C5F` |
| `release/Dockyard_0.4.0_x64-setup.exe` | 4,916,977 | `D9CFE3F5EDA807C6AEF807D9437EF697CEA7983BF8789FC83EB96F2339086DBD` |
| `release/Dockyard_0.4.0.exe` | 18,783,232 | `380D5F991EA200B082D32CFB8982A81954FCBF7758F542C5648E7F2F2A9C5436` |
| `release/Dockyard_0.5.0_x64-setup.exe` | 4,975,629 | `A338BBDDDF8F1E6976DD417E5439CDE845F6CEBE2CAE155ADC9D20ED3A14CCFA` |
| `release/Dockyard_0.5.0.exe` | 19,084,288 | `DC2773B021E7134D84C78579A69569D81CCA1ED0C1DD5845BD4EC86D93FEB321` |
| `release/Dockyard_0.6.0_x64-setup.exe` | 5,023,708 | `1BE6279FB6C976C0FA182931CBBE0CD59C15EED8AAF3826A5C4E1C5E0E077AA0` |
| `release/Dockyard_0.6.0.exe` | 19,242,496 | `212043D8EF285E4F951F6ABC5E9473CF961756BF1883A52D978DD6C2C43BACD8` |
| `release/Dockyard_0.7.0_x64-setup.exe` | 5,925,657 | `774F8B03B25D42C201287E00896AFA5E9566157B1F4225314244AED0583DFA0A` |
| `release/Dockyard_0.7.0.exe` | 22,331,904 | `B6C15DD8BB21E5F56478E3B617273A2CE59A24932389D42B1D16AEC1E8EC6FA2` |
| `release/Dockyard_0.8.0_x64-setup.exe` | 5,950,906 | `09892DB0ACED8BB0D1CF60091889E46ADC69B36946AD038DC37017178DF04E42` |
| `release/Dockyard_0.8.0.exe` | 22,383,104 | `ADEE2303B41BDD71DC1C0BCEE991F28AB691ED5D1F016D5A7D553F12C35F5DFD` |
| `release/Dockyard_0.8.1_x64-setup.exe` | 5,967,573 | `1AA5955309211C4FDDE7690BFB0798D2039B407E7689E53B824EDC94BA898631` |
| `release/Dockyard_0.8.1.exe` | 22,364,672 | `04E49DCA2DC0D9F8F9966F3C92E7663C6115349E3CFF02B98FF356D3F6F6EF87` |
| `release/Dockyard_0.8.2_x64-setup.exe` | 5,992,487 | `A0D1C29CA94E6DBFF2727BB7F01D65E8AFFF6B15FBC46D0DACD18732E5C50B2E` |
| `release/Dockyard_0.8.2.exe` | 22,538,752 | `CA1A22F821C796DA24179C4E4EC667EC34483AA84EFA9AC619CE23DBEB1C94D0` |
| `release/Dockyard_0.9.0_x64-setup.exe` | 6,104,060 | `6D0F1BFA0414D10BCC59F2B2DEF11F45C4FA46AA3A66C64409FD1719D2CBAE5A` |
| `release/Dockyard_0.9.0.exe` | 23,085,568 | `3A840412EBD1D5D42B97E2060D023D19CD253B6036B8964627217BB5E14C421A` |
| `release/Dockyard_0.10.0_x64-setup.exe` | 6,210,839 | `F6EFC3137BECB44AD5D79EE9A0C953568A6B12659CC73941E65BFE9CFF6A70CC` |
| `release/Dockyard.exe` 与 `release/Dockyard_0.10.0.exe` | 23,427,072 | `E1BD147C25C562D048A1522FDCB8D7AC5377702F892453C62D49707C9F9421E9` |
| `release/Dockyard_0.12.0_x64-setup.exe` | 6,740,347 | `619F3F2882BEF1C8FC5AD05EFF2DDCDD77408B492ECD83E90296E2D1301541ED` |
| `release/Dockyard_0.12.0.exe` | 25,880,064 | `30F960211E89A1606C29B67417531624C9060AEB450FA09F9F3960E4933CF05C` |
| `release/Dockyard_0.12.1_x64-setup.exe` | 6,742,621 | `293A8F39DE35E0E6DDCBEE141E2B749FB096B573E96F9DAEA2523DBE50D07044` |
| `release/Dockyard_0.12.1.exe` | 25,880,064 | `18A7FAB3AF506D56D94F645A1C6953604CC3166056382FC696015B8869760C9A` |
| `release/Dockyard_0.12.2_x64-setup.exe` | 6,764,044 | `D24F14F2A995A61DCE7607BAC9D77EEE403E68872F6DEA9B54F21C41B155AD3E` |
| `release/Dockyard_0.12.2.exe` | 25,872,896 | `28983129290DE4AA821A15E7D60E153D33D2D1ED7CC062927B6CCE6753A84642` |
| `release/tools/kubectl.exe`，独立可选组件 | 62,341,120 | `C3E0E4E867CB37AA0E84CB40D7A371701381D9D456798D5FA723DC3B440FBD63` |

正式 NSIS 构建标识为 `dev.dockyard.workbench`。桌面回归使用独立 QA 标识，未在用户系统执行安装、升级或卸载，安装包未签名。

0.3.0 完成 QA 验证后重新执行 `npm run tauri -- build --ci --bundles nsis`。核对 `installer.nsi` 中的版本和应用标识，以及安装器和可执行文件的 Windows 产品版本。正式程序含正式标识，未出现 QA 标识。0.2.0 旧程序按原哈希保留。

## 0.12.2 临时请求与凭据保护

2026 年 12 月 27 日在 Windows x64 上使用独立 QA 数据目录验证。本页校验值和耗时只适用于本机构建，GitHub Actions 构建另附 `SHA256SUMS.txt`。

| 范围 | 结果 |
| --- | --- |
| 单元与协议 | Vitest 29 个文件共 381 项通过，真实 stdio 和回环 Streamable HTTP 测试各 1 项通过。Rust Release 216 项通过。两项 Kubernetes 官方联网测试、签名产物校验、独立窗口站剪贴板测试共 4 项默认忽略。格式、全目标 Clippy 严格检查、TypeScript 和 Vite 构建通过 |
| 界面与桌面 | Edge 的 MCP、运行面板和服务组测试通过。真实 WebView2 主流程与 6 组专项覆盖 UI01–UI36，去重后 36 项全部通过。`qa-output/` 中的 `desktop-full.json`、`desktop-agents.json`、`desktop-http.json`、`desktop-privacy.json`、`desktop-ssh.json`、`desktop-versions.json` 和 `desktop-operations.json` 分别记录结果 |
| 连接专项 | SSH 验证密码与密钥、MCP 共享和重启后的凭据复用及删除。kubectl 验证缓存的 v1.20.15 校验值、上下文切换、两个回环集群的授权隔离和生产变更确认。未访问真实业务集群 |
| HTTP 回归 | UI36 验证没有项目时两个入口各自打开对应页面。从端口带入地址后不编辑就切页，返回时仍保留新地址。第一次手动 GET 不带旧认证头或租户头，第二次手动设置随机令牌，服务回显的令牌未出现在脱敏预览中。预览未触发额外请求 |
| 本机观察 | 主流程首屏 905、1,417 ms，切换项目 125 ms。常驻 Agent 专项有两次首屏超过 1.5 秒，最高 1,882 ms。仅托盘时采样到 1 个进程，工作集 21.7 MiB，CPU 0% |
| 打包 | 安装版与免安装版的产品版本均为 0.12.2。7-Zip 校验 NSIS 内 9 个文件通过。两个程序均为正式标识，包含 QA 验证过的全部 59 个 JS 和 CSS 文件名，仅有 3 字节发行类型标识差异 |

## 0.12.1 空工作区导航

2026 年 12 月 27 日在 Windows x64 的独立 QA 工作区复现旧版问题。未添加项目时，依次点击 HTTP 调试和服务编排，两次标题都是「从一个本地项目开始」。修复后分别显示「HTTP 调试器」和「服务编排」。

| 范围 | 结果 |
| --- | --- |
| 单元与协议 | Vitest 29 个文件共 374 项通过。真实 stdio 和回环 Streamable HTTP 各 1 项通过。Rust Release 205 项通过，4 项按默认设置忽略，涉及联网校验、签名产物和独立剪贴板。格式检查及全目标 Clippy 严格检查通过 |
| UI36 | 从侧栏、命令面板和快捷键进入各页。临时请求拦截相对路径，从端口带入地址时没有发送。手动发送后本机服务只收到一次 GET，无认证头和之前填写的租户头，返回 200。切页恢复编辑内容，首次添加项目后停留在服务编排，项目请求地址为空 |
| 其他回归 | Edge 模拟 IPC 的 MCP、运行面板和服务组测试通过。真实 WebView2 的 UI01–UI23、UI31–UI36 共 29 个不同用例通过，包括小窗口、项目隔离、取消请求、编排及重启。报告见 `qa-output/desktop-results.json`、`qa-output/desktop-http.json` 和 `qa-output/desktop-privacy.json` |
| 打包 | Windows 安装包与免安装版产品版本均为 0.12.1。7-Zip 校验安装包内 9 个文件通过。两个程序均使用正式标识，9 个相关前端资源的文件名与 QA 构建一致。程序仅有 3 字节发行类型标识差异，分别为 `NSS` 和 `UNK` |

## 0.12.0 私密空间

2026 年 12 月 27 日在 Windows x64 上使用独立 QA 应用和临时数据。正式用户的凭据库不参与测试。

| 范围 | 结果 |
| --- | --- |
| 前端与 MCP 协议 | Vitest 29 个文件，363 项通过，其中 9 项覆盖私密空间。另有真实 stdio 和回环 Streamable HTTP 测试各 1 项通过 |
| Rust Release | 205 项通过，其中私密空间 38 项。默认忽略两项联网版本检查、签名产物检查和独立剪贴板测试。格式检查及全目标 Clippy 严格检查通过 |
| Edge | MCP 结果和 2 万行虚拟日志的预览按钮在模拟 IPC 下可用。关闭后原展示和筛选保持不变，服务组回归通过 |
| 桌面主流程 | UI01–UI23 及常驻 Agent UI30 通过。HTTP UI31–UI33 通过，筛选后只预览当前结果，不重复发送请求 |
| 集群 | UI24、UI25 通过。使用本机回环服务与已校验的 `v1.20.15` 客户端缓存，验证版本切换、授权隔离和变更确认，未重新下载客户端 |
| SSH | UI26–UI29 使用本机临时 SSH 服务通过，包含密码、密钥、加密保存、跨进程复用、轮换和忘记凭据 |
| 私密空间 | UI34、UI35、UI16 通过。验证四类条目、整段粘贴 65,537 字节后拒绝保存且保留输入、项目及环境隔离、重启读取、原生确认取消、选区补充、还原校验和映射清理。检查了 860 × 600 窗口中的操作按钮 |
| Windows 打包 | `npm run tauri -- build --ci --bundles nsis -- --locked` 成功。7-Zip 检查 9 个安装包内文件通过。安装包和免安装版产品版本均为 0.12.0，内嵌应用标识正确。两个程序仅有 Tauri 的 3 字节发行类型标识不同，免安装版为 `UNK`，安装包内为 `NSS` |

剪贴板清理策略通过 8 个确定性测试。单独尝试真实 Win32 测试时，指定名称创建独立窗口站被拒绝，系统分配的名称已被使用。测试在操作剪贴板前停止，未验证真实复制后的 30 秒自动清除及替换内容保留。桌面测试替换了普通预览的复制函数，凭据和还原结果的真实确认框只验证取消。

## 0.10.0 轻量常驻与多环境 HTTP 调试

2026 年 12 月 27 日，Windows x64。桌面专项使用独立应用标识 `dev.dockyard.workbench.qa` 的 Tauri Release。HTTP、SSH、Kubernetes 和上游 MCP 测试均在本机隔离环境运行。

| 项目 | 验收结果 |
| --- | --- |
| 单元与集成 | 27 个文件的 335 项 Vitest、161 项 Rust Release、2 项 Node MCP 和 3 组 Edge UI 全部通过。Rust 格式检查、严格 Clippy、TypeScript 和 Vite 构建通过。两项默认忽略的官方 kubectl 联网测试未执行 |
| 桌面回归 | 汇总五份最终报告，去重后 UI01–UI33 全部通过。UI24 复用已校验的 `v1.20.15` 缓存。UI25 覆盖两个集群。UI26–29 验证 SSH 两种身份认证、清单、授权和凭据生命周期 |
| UI30 | 两个常驻 Agent 独立授权、启停、编辑、重启恢复和轮换通过。验证托盘原生隐藏事件、第二次启动恢复窗口且端口和进程不变、删除监听以及无启用项时 `--tray` 回退到桌面 |
| 独立 Agent | `scripts/agent-probe.mjs` 在独立进程内完成 MCP 初始化、工具发现和输入模式校验。调用 `dockyard_projects`、`dockyard_workspace` 和 `dockyard_port`，核对项目 Dockyard、`main`、测试时的 Git HEAD `0329f2d2c8005d663ec4f7125780a77c099c6038`、技术栈和实际监听进程。跨项目查询被拒绝，缺少令牌返回 HTTP 401 |
| UI31–32 | 回环服务器核对环境隔离、路径前缀、模板复制、快捷键、请求头覆盖、关闭继承、跨端口不继承、重启复用、轮换和忘记。验证成功响应的字段筛选及出错时的诊断。另用 Rust 测试覆盖凭据作用域、事务回滚与响应遮盖 |
| UI33 | 在工具箱验证 JWT 时间状态和清空、JSON 数组路径提取及大整数保真。JWT 工具只做本地解码，未验证签名 |
| 发行包 | 7-Zip 完整性检查通过。正式程序及安装包产品版本均为 `0.10.0`，核对 NSIS 脚本和正式标识。内嵌程序与独立版只差三个打包标记字节（`NSS` 与 `UNK`）。保留 0.9.0 版本化文件。程序未签名，未在系统中实际安装、升级或卸载 |

### 两个常驻 Agent 的空闲开销

启用 `DOCKYARD_PROBE=1` 与 `DOCKYARD_MEASURE=1` 后运行 `npm run test:agents`。对每个进程树单独采样 10 秒，采样前后均验证实际 MCP 调用。CPU 按整机逻辑处理器数归一化。总工作集为各进程工作集之和，包含可能重复计算的共享页。

| 启动与显示方式 | 进程数 | 私有工作集 | 总工作集 | CPU |
| --- | ---: | ---: | ---: | ---: |
| 无调试器，普通启动至首页 | 7 | 112.1 MiB | 411.0 MiB | 0.029% |
| 无调试器，`--tray` 启动且尚未打开窗口 | 1 | 2.9 MiB | 21.6 MiB | 0.000% |
| 已操作并收起窗口，连接 WebView2 调试器 | 7 | 172.6 MiB | 463.1 MiB | 0.342% |

`--tray` 在首次打开窗口前不创建 WebView2，本次样本的私有工作集比普通首页低约 97.4%。CPU 显示为零仅表示本次采样精度内未测得占用。打开过的窗口收起时保留草稿和 WebView2，带调试器的样本超过 150 MiB 目标，不能据此推算普通收起窗口的开销。

常规桌面回归从进程启动至首次内容绘制为 987、979 毫秒，切换项目为 62 毫秒。HTTP 专项最终两次为 1131、860 毫秒，较早一轮曾出现 2307 毫秒。测试未清空系统缓存，无法保证每次冷启动均低于 1.5 秒。

## 0.9.0 常驻 MCP 与系统托盘

2026 年 12 月 27 日，Windows x64。使用独立标识的 Tauri Release 运行 WebView2 和原生对话框测试，所有 SSH、集群和上游服务均使用隔离的临时测试环境。

| 项目 | 结果 |
| --- | --- |
| 单元与集成 | 22 个文件的 276 项 Vitest、155 项 Rust Release、2 项 Node MCP 和 3 组 Edge UI 通过。Rust 格式检查、严格 Clippy、TypeScript 和 Vite 构建通过。两项默认忽略的官方 kubectl 联网测试未运行 |
| UI30 | 同时启动两个固定端口，用独立 Bearer 凭据实际握手、查询和验证拒绝访问。切换项目后仍可访问白名单，未授权当前项目的默认查询被拒绝。收起到托盘后仍可调用，第二次启动恢复原窗口。重启验证启停状态、权限编辑和令牌轮换，旧凭据返回 401，删除后释放端口 |
| UI23 | 实际接入临时共享的回环 `echo`。上游逐次确认，未继承临时共享的端口权限。分别撤销接入和停止共享，验证上游立即不可用且常驻项目查询继续可用 |
| 桌面回归 | UI01–UI30 全部通过。UI24 使用已校验的 `v1.20.15` 客户端缓存，UI25 使用两个测试集群。UI26–29 重新验证 SSH 连接、权限和凭据生命周期。托盘内存调整后重跑 UI30、Rust 测试、格式检查和严格 Clippy |
| 界面 | UI30 覆盖深浅色、850 × 590 小窗口、命令面板和状态栏。UI01–UI23 桌面回归两次进程启动到首次绘制为 908、1043 毫秒，切换项目为 90 毫秒。这些是本机样本，未清空系统缓存 |
| 发行包 | 7-Zip 完整性检查通过。检查 NSIS 脚本、应用标识和 Windows 产品版本，安装包内的程序与免安装版只有 3 字节打包标记不同（`NSS` 与 `UNK`）。未执行系统安装或卸载 |

并行编译与打包期间，UI30 有一次首次绘制耗时 6705 毫秒。无调试器的双 Agent 首页空闲样本为 115.6 MiB、CPU 0.020%。调试器连接下的托盘样本为 215.3 至 276 MiB，CPU 0.244% 至 0.381%。内存均按主进程及 WebView2 子进程私有工作集合计，采样 10 秒。以上样本无法保证冷启动或内存在所有场景均达标。

构建结束后独立运行 UI30，首次绘制耗时依次为 859、799、783、829 毫秒。两个常驻 Agent 在无调试器的独立进程中自动启动，首页空闲私有工作集 109.8 MiB，CPU 0.039%。采样前后均用各自凭据查询对应端口并匹配进程 ID。另一次在已操作过授权页面、截图且连接 WebView2 调试器的托盘场景下测得 249.6 MiB，CPU 0.303%。该样本超过 150 MiB 的目标，两个场景的页面状态和调试条件不同，无法从差值推算托盘本身的开销。

## 0.8.2 SSH 凭据加密保存

2026 年 12 月 27 日使用独立应用标识的 Windows x64 Tauri Release 及临时回环 SSH 服务验证。测试创建临时身份，没有使用个人私钥或访问用户服务器。

| 项目 | 结果 |
| --- | --- |
| 单元与集成 | 前端 Vitest 20 个文件 261 项通过，其中 SSH 41 项。Rust Release 常规测试 150 项通过。Node MCP 2 项及 Edge UI 3 组通过。TypeScript、Vite、Rust 格式检查和严格 Clippy 通过 |
| 数据保护 | 测试 DPAPI 密文损坏、作用域与主机指纹不符、混合新旧凭据、SQLite 事务失败回滚、重试和删除无引用记录。普通工作区数据不含密码、私钥正文或口令 |
| UI29 | 第一进程保存三种认证配置。第二进程用密码、加密 Ed25519 私钥和文件口令登录，更改用户后不再复用，错误更新保留旧凭据，新密码替换成功。确认忘记三项凭据。第三进程中输入框均为空。独立专项与完整 SSH 回归均通过 |
| 桌面回归 | UI01–UI23、UI26–UI29 共 27 组通过，覆盖一次性认证、MCP 共享、断开撤销、工作区持久化和重启。未运行 UI24、UI25 及两项默认跳过的 kubectl 联网测试 |
| 窗口与耗时 | 核对深浅色和 850×590 窗口。独立凭据测试的首次内容绘制为 962、746、998、835 ms。完整 SSH 回归为 852、3015、1162、1181 ms，常规回归为 842、1561 ms，项目切换 75 ms。部分回归与正式构建同时进行，首次绘制不等于冷启动到可交互时间 |

报告为 `qa-output/desktop-ssh.json` 和 `qa-output/desktop-full.json`。正式安装包通过 7-Zip 完整性校验，内嵌主程序和免安装版仅三字节包类型标记不同。已核对正式应用标识、版本、凭据表、原生私钥提示、采集脚本和 SSH MCP 工具名。已更新默认入口并核对 0.8.1 备份哈希。未执行系统安装，安装包未签名。

## 0.8.1 SSH 粘贴私钥

2026 年 12 月 27 日在本机 Windows x64 上运行独立 QA 标识的 Tauri Release。SSH 测试仅使用回环服务和临时生成的身份，未读取用户私钥或连接用户服务器。

| 项目 | 结果 |
| --- | --- |
| 构建与单元测试 | TypeScript、Vite、Rust 格式和严格 Clippy 通过。Vitest 256 项全部通过，其中 SSH 36 项。Node MCP 2 项和 Edge 3 组通过。Rust Release 常规测试 147 项通过，2 项需联网下载的 kubectl 专项按默认设置跳过 |
| 常规桌面 | UI01–UI23 全部通过。首次内容绘制 1099、1010 ms，项目切换 68 ms。未重跑 kubectl 专项 UI24、UI25 |
| SSH 桌面 | UI26 密码和文件认证、UI27 MCP 分级授权与撤销、UI28 一次性粘贴私钥全部通过，WebView2 无未捕获异常和控制台错误。SSH 专项最终首次内容绘制 1093 ms |
| UI28 登录 | 回环服务验证了加密 Ed25519、无口令 RSA OpenSSH、RSA PKCS#1 PEM、带口令 PKCS#8 PEM 四次签名及随后的固定脚本读取。误填公钥或取消首次信任均未进入认证，错误口令未签名。原生对话框未显示私钥、口令或文件路径 |
| UI28 数据与布局 | 检查切换主机、端口、用户、认证方式、配置和页面，手动清空，显示及隐藏，`Ctrl+Enter` 提交。保存配置和登录后的持久化状态均未出现私钥正文或口令。深浅色截图及 850×590 小窗口已检查，连接按钮在首屏 |

报告位于 `qa-output/desktop-full.json` 与 `qa-output/desktop-ssh.json`。正式 NSIS 安装包通过 7-Zip 完整性检测，内嵌程序与免安装版仅包类型 `NSS` 和 `UNK` 三个字节有差异。已核对正式标识、采集脚本、私钥确认提示、三个 SSH MCP 工具名及版本。默认启动程序已更新，0.8.0 备份哈希未变。未执行系统安装或卸载，安装包未签名。

## 0.8.0 SSH 共享与界面

2026 年 12 月 27 日使用独立标识的 Tauri Release 桌面程序、真实 SSH 协议和回环 MCP HTTP 请求验证。使用本机临时 SSH 服务，服务端比对固定脚本后返回测试清单。Linux 采集另在 WSL Arch 运行。未连接用户的服务器、集群或 Docker 引擎。

| 项目 | 结果 |
| --- | --- |
| 前端 | 20 个 Vitest 文件共 251 项通过，含 SSH 31 项及共享页 38 项。TypeScript、Vite 构建通过 |
| Rust Release | 常规测试 144 项通过。额外两项 `official_` 官网版本查询、下载校验和缓存测试通过。`cargo fmt --check` 和 Clippy 严格模式通过 |
| MCP 和浏览器 | Node MCP 2 项通过，Edge 3 组通过。运行面板有一次等待模拟请求超时，独立重跑及后续两次整套回归通过 |
| UI26 | 首次指纹取消、信任、换钥阻断，密码、加密 Ed25519 与普通 RSA 私钥认证，刷新、搜索、JSON 导出对话框、取消、离页保持连接、跨环境隔离通过 |
| UI27 | 真实 Streamable HTTP 握手及调用。分别核对仅 Java、全部 SSH 权限加本机端口、仅 Docker 三种工具清单及授权提示。8080 精确匹配、未授权路径搜索隔离、拒绝未知参数和错误目标、分页、局部告警、刷新失败保留快照、返回界面同步通过 |
| 撤销 | 主动停止后原令牌无效，SSH 保留。SSH 断开撤销同次共享的本机端口权限。重连不继承授权。采集中由服务端断开连接后，旧令牌无法列出工具，在途请求未返回清单 |
| 界面 | 深浅主题和 850×590 小窗口实测，复制配置在首屏，复制 URL 和停止共享同排。收起的 JSON 预览不含令牌。浓缩的权限区、单行 Compose 标签和清单详情经截图检查 |
| Linux 与 Docker | WSL 6 组通过，包含实际 Java 进程、IPv4、IPv6 和 `/proc` 回退。隔离临时目录中核对 Arch 包 SHA-256 并提取 Docker CLI 29.8.1，使用临时 Unix socket 对接测试 Engine API，九个容器字段及包含停止容器的请求通过 |

四份报告位于 `qa-output/desktop-ssh.json`、`qa-output/desktop-full.json`、`qa-output/desktop-versions.json`、`qa-output/desktop-operations.json`。去重后 UI01–UI27 全部通过。七次首次内容绘制为 1022、820、1448、887、881、876、916 ms，覆盖启动及重启，不能据此推断冷启动到完全可交互的时间。全量回归测得项目切换 58 ms。

`node scripts/measure.mjs` 以无调试连接的优化 QA 构建采样 10 秒。主程序工作集 30.6 MiB，含 WebView2 的 7 个进程私有工作集合计 105.8 MiB，总工作集相加为 402.1 MiB，CPU 0.039%。总工作集会重复计入共享内存，按该口径仍高于 150 MiB 的目标。

正式构建 `npm run tauri -- build --ci --bundles nsis` 通过。7-Zip 检测 NSIS 完整性通过。逐字节对比安装器内主程序与免安装程序，仅三字节包类型 `NSS`、`UNK` 不同。嵌入脚本与源码一致，已核对三个 SSH 工具名和正式标识。已核对默认启动文件和保留的 0.7.0 备份。未执行系统安装，程序及安装包未签名。

## 0.7.0 SSH 服务器

2026 年 12 月 26 日在 Windows x64 + WSL Arch 下分层验证。实际 SSH 认证和原生交互使用本机临时 SSH 服务，采集脚本在 Linux 中另行运行。未读取个人 SSH 配置、私钥或企业服务器，未访问真实业务 Docker 引擎。

| 项目 | 结果 |
| --- | --- |
| 前端 | 20 个 Vitest 文件、238 项通过，其中 SSH 21 项。TypeScript 类型检查和 Vite 构建通过 |
| Rust Release | 131 项常规测试及 2 项单独执行的 kubectl 官方站联网测试通过。SSH 22 项覆盖主机校验、指纹表加密、会话隔离、私钥错误、数据格式、容量限制及错误处理。Rustfmt、Clippy 严格模式通过 |
| MCP 和浏览器 | Node MCP 2 项通过，Edge 中的 MCP 中心、运行面板和服务编排 3 组通过 |
| UI26 | 23:49 启动 `npm run test:ssh`。真实 Tauri 窗口连接 `127.0.0.1` 随机端口，密码、加密 Ed25519 私钥、无口令 RSA 私钥均登录成功。检查首次信任取消、错误密码、错误私钥口令、主机指纹改变时阻止认证、移除指纹、切换环境及清单不落库 |
| 清单交互 | 测试 SSH 服务核对收到的完整固定脚本并返回测试数据。Java 和 Docker 搜索、详情、统计、刷新、截断保留旧清单、权限告警、取消请求、断开以及 850×590 布局通过。打开原生 JSON 保存对话框并取消。单元测试核对筛选、跨页导出和字段范围 |
| Linux 采集 | 6 组通过。真实运行两个 Java 进程，验证带空格和中文的相对 JAR、主类、工作目录、IPv4 与 IPv6 监听，以及没有 `ss` 时的 `/proc` 回退。检查进程退出、模拟 Docker 命令失败、不可见、字段脱敏和输出限额 |
| Docker CLI | 在 WSL 临时目录中核对 Arch 软件包 SHA-256，运行 Docker CLI 29.8.1。`scripts/ssh-docker-check.py` 通过本地 Unix socket 提供隔离的 Engine API，实际核对 Docker 版本、包含停止容器的查询和全部九个字段，未安装或更改系统服务 |

四次桌面回归的独立报告为 `qa-output/desktop-ssh.json`、`qa-output/desktop-full.json`、`qa-output/desktop-versions.json` 和 `qa-output/desktop-operations.json`。去重后 UI01–UI26 共 26 组全部通过。SSH 专项首次内容绘制 986 ms，全量两次为 945 / 916 ms，版本专项为 874 / 844 ms，多集群专项为 834 / 875 ms。项目切换耗时 66 ms。首次内容绘制仅反映画面出现时间。优化 QA 构建无调试连接，空闲采样 10 秒，主程序工作集 30.6 MiB，含 WebView2 的 7 个进程私有工作集 105.2 MiB，总工作集 401.6 MiB，合计 CPU 0.029%。按总工作集计算仍超过 150 MiB 的目标。

正式构建命令为 `npm run tauri -- build --ci --bundles nsis`。安装器与主程序的文件版本和产品版本均为 0.7.0，标识为 `dev.dockyard.workbench`。免安装程序内嵌的采集脚本与源码相同，未发现 QA 标识。7-Zip 安装器完整性检测通过，从安装包读取主程序比对全部 22,331,904 字节，仅 Tauri 的三字节包类型标记 `UNK` 与 `NSS` 有差异。更新默认启动文件后核对新版本和 0.6.0 备份哈希。未执行系统安装，安装包未签名。

## 0.6.0 多集群与 MCP 运维

2026 年 12 月 26 日（北京时间）运行 `npm run test:all`、`npm run test:operations` 与 `npm run test:versions`，三个命令均通过。桌面验证使用独立标识的优化构建、真实 WebView2、系统确认窗口、MCP 客户端和官方 kubectl。两个 Kubernetes API 均为隔离的本机回环测试端点。未访问用户的 KubeSphere 或企业集群，未验证实际企业凭据、网络、RBAC 或平台 API。连接目标由 kubeconfig 和 Context 指定。

| 项目 | 结果 |
| --- | --- |
| 前端 | Vitest 17 个文件共 217 项通过，其中 Kubernetes 与 MCP 共享专项 76 项。TypeScript 类型检查通过 |
| Rust Release | 常规测试 109 项和官方发布站联网测试 2 项通过，共 111 项。`cargo fmt --check`、`cargo check`、Clippy 均通过 |
| 集成 | Node MCP stdio 与 HTTP 2 项、Edge UI 3 组通过。独立 kubectl 测试脚本的默认和多集群模式均通过 |
| 桌面 | 23:13 全量 UI01–UI23，23:15 多集群专项含 UI25，23:17 版本专项含 UI24。去重后 25 组全部通过。未捕获异常和 WebView 控制台错误均为零，850×590 布局检查通过 |
| 本机报告 | `qa-output/desktop-full.json`、`qa-output/desktop-operations.json`、`qa-output/desktop-versions.json`。测试输出不随源码包分发 |

### UI25 多集群授权与变更

- 同一个 Test 项目同时连接两个端点，分别报告 `v1.20.8+k3s1` 和 `v1.38.0`。通过实际请求核对使用的 kubectl 分别为 `v1.20.15` 和 `v1.38.0`。第一个目标仅授权基础查询，第二个目标单独标记为生产并开放诊断、集群级读取和变更权限。
- 通过 MCP 调用全部 11 个 Kubernetes 工具。并发读取的 Pod 和客户端版本匹配各自目标。缺失或未知目标、越权、Secrets、覆盖命名空间和非法参数均在发出 API 请求前遭拒绝。
- 生产变更第一次确认后没有 API 请求，第二次取消也没有写入。两次确认通过后，重启和扩容分别只向指定端点发送一次 PATCH，测试 Deployment 的副本数由 2 调整为 3。
- 断开已授权目标后，旧令牌失效。切换环境再返回，保留生产标记及预选上下文，连接保持断开。检查配置和历史未发现测试日志、响应正文或临时令牌。

### 性能与发布

三轮桌面测试的两次首次绘制耗时分别为 1053 / 921、925 / 1035、1441 / 942 ms。首次绘制不代表所有功能已就绪。全量测试中项目切换耗时 62 ms。`node scripts/measure.mjs` 在优化 QA 构建上空闲采样 10 秒，7 个进程合计 CPU 0.029%，主程序工作集 30.6 MiB，含 WebView2 的进程树私有工作集 105.1 MiB，总工作集 398.9 MiB。按总工作集计算，仍超过 150 MiB 的目标。

桌面回归后运行 `npm run tauri -- build --ci --bundles nsis`。安装器和免安装程序的产品版本、文件版本均为 0.6.0。核对正式标识 `dev.dockyard.workbench`，未检出 QA 标识。7-Zip 安装器完整性检查通过。安装包内主程序与免安装程序逐字节比对，仅 Tauri 包类型的三字节标记不同。默认入口已更新，哈希与 0.6.0 免安装版相同，0.5.0 备份的哈希未变。未进行系统安装，安装器未签名。

## 0.5.0 kubectl 版本管理

桌面回归结束后执行正式构建 `npm run tauri -- build --ci --bundles nsis`。7-Zip 检查 NSIS 安装器完整性通过，两个产品版本和文件版本均为 0.5.0。核对 `installer.nsi` 中的正式标识和版本，逐字节比对安装包内的主程序与免安装程序，仅有 Tauri 的三字节包类型标记不同。两者均含正式标识及版本管理与 MCP 共享入口，未找到 QA 标识。默认入口与 0.5.0 免安装版哈希一致，0.4.0 免安装备份保持原校验值。

2026 年 12 月 26 日 22:26（北京时间）启动 `npm run test:all`，22:29 进入真实桌面阶段，22:31 再运行 `npm run test:versions`。两个命令均以 0 退出。`npm ls --depth=0`、`cargo fmt --check`、`cargo check --release --locked --all-targets`、`cargo clippy --release --locked --all-targets -- -D warnings`、`node scripts/kube-fixture.mjs` 分别通过。

| 项目 | 结果 |
| --- | --- |
| Vitest | 16 个文件、197 项通过，其中 Kubernetes 33 项，含模式与环境记忆、取消、重试、过期响应及共享时机 |
| Rust Release | 常规测试 101 项通过，另有 2 项联网测试单独通过。合计包含 Kubernetes 41 项。覆盖路径限制、缓存篡改、配置变更、重载、取消、失效授权及官方发布源 |
| Node 与 Edge | MCP stdio 与 HTTP 2 项通过。Edge 模拟 IPC 的 MCP、运行面板和服务编排 3 组通过 |
| 桌面 | UI01–23 全量通过，专项 UI22、UI23、UI24、UI16 全部通过，合计 24 组不同用例。无未捕获异常及 WebView 控制台错误。报告见 `qa-output/desktop-results.json` 和 `qa-output/versions-results.json` |
| 下载与复用 | 首次专项 22:21 自动下载 `v1.20.15`，后续两次专项复用同一文件。核对文件标识、修改时间、大小及 SHA-256 `6C19AC49D5F7BEA3F4BA7329041728F9BD7C7BBCF1116BBEC6A6611BCEACA3EA`。另在临时目录下载 `v1.23.17`，核对官方摘要、程序自报版本、缓存选择、匿名配置和连接 |
| UI24 | 本机两个独立回环 API 分别报告 `v1.20.8+k3s1`、`v1.38.0`。根据实际请求的 User-Agent 确认 `v1.20.15` 同时执行桌面和共享 MCP 的 Pod 查询。切换时延迟 `/version`，撤销旧共享、取消检测并重试。新集群使用 `v1.38.0`，切回后恢复 `v1.20.15`。手动模式保留 `v1.38.0` 并提示超出范围。验证 1.19 输入拦截、精确版本校验和选择、850×590 窄屏布局 |

官方发布站实测返回的分支清单为 `v1.20.15`、`v1.21.14`、`v1.22.17`、`v1.23.17`、`v1.24.17`、`v1.25.16`、`v1.26.15`、`v1.27.16`、`v1.28.15`、`v1.29.15`、`v1.30.14`。11 个分支均可获取并解析 Windows amd64 SHA-256。实际运行的客户端为 `v1.20.15`、`v1.23.17` 和 `v1.38.0`，未逐一执行其他补丁版本。

首次 UI24 运行时重定向了 Windows 用户配置目录，WebView2 调试连接未就绪。测试脚本改为保留 Windows 用户目录，显式指定临时 kubeconfig、HOME 和缓存路径，随后连续三次专项均通过。查看了 `qa-output` 中的 `kube-versions-compact.png`、`kube-version-downloaded.png`、`kube-version-manual.png`、`kube-version-cancel.png`、`kube-compact.png`、`mcp-sharing-kube-120.png`。共享测试中两次拒绝分别是 Secret 和跨命名空间参数的预期结果。

本次使用官方客户端及本机匿名测试 API，未连接用户的 KubeSphere 实例，未接触个人凭据或执行真实集群写操作。企业认证插件、代理和实际 RBAC 仍取决于部署环境。版本管理只改变工作台选择的客户端。

## 0.4.0 Kubernetes 与 MCP 共享

QA 验证后执行正式 NSIS 构建。`installer.nsi` 的版本为 0.4.0，标识为 `dev.dockyard.workbench`，安装器及免安装版的 Windows 产品版本均为 0.4.0。7-Zip 完整性检查通过。安装包内的程序与独立程序只差 Tauri 的三字节包类型标记，均含正式标识、集群及共享接口，不含 QA 标识。默认入口已更新，0.3.1 备份校验值不变。

2026 年 12 月 26 日 21:40（北京时间）启动 `npm run test:all`，退出码 0。21:43 启动的桌面阶段启用了 `--dialogs`。独立的 `npm ls --depth=0`、`cargo fmt --check`、`cargo clippy --release --locked --all-targets -- -D warnings` 和 `node scripts/kube-fixture.mjs` 均通过。

| 测试 | 实际结果 |
| --- | --- |
| Vitest | 15 个文件，181 项通过。其中 Kubernetes 17 项，MCP 共享 23 项 |
| Rust Release | 84 项通过。新增 Kubernetes 22 项、MCP 共享 5 项。真实 rmcp 客户端完成握手、发现、摘要和 UDP 占用查询，拒绝越权工具、字段、无效凭据及错误 Host |
| Node MCP 与 Edge | 真实 stdio 和 HTTP 2 项通过，Edge 模拟 IPC 的 MCP、运行中心、服务编排与端口联动 3 组通过 |
| Tauri 桌面 | `qa-output/desktop-results.json` 记录 UI01–23 全部通过。两次启动无未捕获异常或 WebView 控制台错误 |
| UI22 | Windows x64 的真实 kubectl v1.38.0 使用临时匿名 kubeconfig 访问隔离回环 API。验证取消授权、Pod 与 Service 查询、日志筛选、断开重连、环境切换。MCP 调用返回同一个测试 Pod，拒绝 Secret 和跨命名空间参数，切换后旧授权失效。取消重启后没有额外 API 请求，服务端只收到 GET |
| UI23 | 用独立客户端读回界面复制的配置，验证 401、403、初始化、工具列表、真实进程端口与摘要。仅共享 `echo`，取消时上游收到 0 次调用，确认后共 1 次。验证停止、凭据轮换及切换项目撤销。未在保存的数据中发现令牌、测试参数及 Pod 输出 |

检查了 `qa-output/kube-connect.png`、`kube.png`、`kube-compact.png`、`mcp-sharing-options.png`、`mcp-sharing-kube.png`、`mcp-sharing.png`。早期脚本仅识别 Windows 确认按钮编号 `1`，本机使用 `CommandButton_1`，补充匹配并保留窗口和目标校验后通过。一次早期桌面回归中 UI19 提示另有执行确认，最终全量回归的原断言通过，偶发原因未确定。

验证使用真实客户端和隔离测试服务。未使用个人 kubeconfig、企业认证插件或生产集群，未在真实集群执行重启或扩缩容。变更测试覆盖命令生成、拒绝越权、操作确认和取消。未在用户机器安装 NSIS 包。单独的 `release/tools/kubectl.exe` 不计入应用包体积。

## 0.3.1 端口进程管理

QA 验证后重新执行正式 NSIS 构建。安装器完整性测试通过，`installer.nsi` 和两个 Windows 产品版本均为 0.3.1。安装器内的程序与免安装程序逐字节比对，只有 Tauri 的三字节打包类型标记不同，分别为 `NSS` 和 `UNK`。两者都包含正式标识和 `terminate_port_process`，均不含 QA 标识。已将 0.3.0 免安装版按原哈希备份。

2026 年 12 月 26 日 21:01（北京时间）启动的默认 `npm run test:all` 全量回归通过。桌面阶段于 21:04 启动，`qa-output/desktop-results.json` 记录了 21 组通过，0 组失败，已启用 `--dialogs`。单独运行过 `npm ls --depth=0`、`cargo fmt --check` 和 `cargo clippy --release --locked --all-targets -- -D warnings`，均通过。

| 范围 | 检查结果 |
| --- | --- |
| Vitest | 141 项通过，含端口 12 项。验证受管、外部、只读三种操作状态，未选项目时的可用性及参数精度 |
| Rust Release | 57 项通过，含端口 13 项。实际终止独立 TCP 与 UDP 监听进程，验证另一个服务仍存活。确认期间让另一进程接管端口，核对原进程与新监听均保留。验证取消、伪造身份、错误参数和自身保护 |
| Node MCP 与 Edge | 真实 MCP 协议 2 项通过，Edge 模拟 IPC 3 组通过。模拟取消、错误重查、目标进程退出后同端口仍有其他监听 |
| Tauri 桌面 | UI01–21 全部通过。UI21 在未选择项目的浅色界面查找独立 Node 监听，实际取消后再确认，进程退出并自动刷新。UI20 在 850×590 检查了操作列边界 |

另以 `DOCKYARD_QA_JAVA=1` 执行真实桌面回归。21:00 的复测使用 JDK 自带的 `jdk.httpserver`，只向 `127.0.0.1:8080` 提供临时空目录。搜索 `8080` 找到该测试 `java.exe`，取消后监听仍在，核对路径、PID、绑定和临时进程标记后单击原生「结束进程」。退出码为 1，表格自动移除该行，8080 的 TCP 与 UDP 计数均为零。未操作已有的用户服务。报告与截图保存在 `qa-output/desktop-java-results.json`、`qa-output/ports-java-8080.png` 和 `qa-output/ports-java-8080-stopped.png`。

最初的 UI21 脚本无法按名称找到嵌套的 Windows 对话框。改为查找窗口类 `#32770` 后再核对标题和目标，Node 与 Java 均已通过。一次 Java 模式回归的 UI09 项目栏拖拽宽度断言失败，使用同一构建重跑全部 21 组和后续默认全量回归均通过。未修改该断言，偶发原因尚未确定。

## 0.3.0 自动化与人工检查

2026 年 12 月 26 日 20:33（北京时间）开始的 `npm run test:all` 全量回归退出码为 0。桌面阶段于 20:36 启动。报告 `qa-output/desktop-results.json` 记录了 20 组通过，失败 0 组，已启用 `--dialogs`。

| 范围 | 检查结果 |
| --- | --- |
| Vitest | 138 项通过，含端口 9、HTTP 31、编排 7 和原有 91 项 |
| Rust Release | 52 项通过，含端口 8、HTTP 9、编排 6 和原有 29 项 |
| Node MCP | 真实 stdio 与 Streamable HTTP 服务共 2 项通过 |
| Edge 模拟 IPC | 3 组通过，含 MCP、运行中心和服务组与端口联动。模拟进程身份在确认期间改变，未调用停止接口 |
| Tauri 桌面 | UI01–20 共 20 组通过。UI17 从真实 TCP 记录进入 HTTP，UI18 检查 GET 往返、环境变量、响应、取消、超时与草稿，UI19 检查步骤调序、冲突端口定位和取消授权，UI20 检查小窗口。重启保留模板和编排顺序，未捕获异常及控制台错误均为零 |
| 静态检查 | TypeScript、Vite、`npm ls --depth=0`、`cargo fmt --check` 和 `cargo clippy --locked --release --all-targets -- -D warnings` 通过 |

Rust 测试实际运行了两个本机 PowerShell TCP 服务和一个后台任务。验证两端口同时可用，停止第一个服务后另一个服务及后台任务仍在运行。另有独立的冲突、退出码异常、取消、超时和回收测试。HTTP 实测在临时回环地址完成 GET、POST、取消和响应限制检查。

首次联调发现命令面板选中已保存请求时打开了同名草稿。现在按请求 ID 打开保存版本，普通返回恢复会话草稿，重复选择同一请求也会重新定位。跨页时清除上一页的短时提示，避免遮挡端口表和请求区。检查了常规窗口与 850×590 下的三页和编排编辑器。

桌面自动化只取消原生授权，未从真实窗口自动批准执行命令或写请求。执行成功、进程树清理和 HTTP 写请求由独立 Rust 测试验证。未向外部系统提交请求或使用生产凭证。

## 0.2.0 自动化与人工检查

2026 年 12 月 26 日 20:03（北京时间）开始的 0.2.0 `npm run test:all` 全量回归退出码为 0。操作步骤见 `TESTING.md`。测试时启用了原生弹窗取消检查，桌面报告文件在后续复测时更新。

| 范围 | 检查结果 |
| --- | --- |
| TypeScript、Vite、npm 依赖树 | 严格检查与生产构建通过，工具箱、MCP、运行面板、拼音和编辑器分块加载 |
| Vitest | 91 项通过。工具箱 40、MCP 14、状态与持久化 13、运行器 12、项目及结果处理 6、项目片段 6 |
| Rust Release | 29 项通过。工作区 14、进程与日志 8、存储 4、MCP 3。覆盖真实 Git 与文件事件、只读差异预览、进程树回收、日志脱敏、32 MiB 边界、SQLite 写入失败恢复、rmcp 双传输 |
| 格式与静态检查 | `cargo fmt --check` 和 `cargo clippy --release --all-targets -- -D warnings` 通过 |
| Node MCP 示例 | 2 项真实服务测试通过。另有 Rust 客户端连接示例服务并完成握手、分页发现、工具调用、资源读取、提示词查询、超时和关闭 |
| Edge 界面测试 | 2 组通过，使用模拟 IPC。覆盖 MCP 严格 CSP、嵌套数组、参数验证、表格与树形、搜索、模板回填、项目隔离，以及运行器小尺寸、两万行日志、筛选、后台同步和取消 |
| Tauri 桌面测试 | UI01–UI16 共 16 组通过。使用隔离标识 `dev.dockyard.workbench.qa`，通过 WebView2 驱动 Release 程序。覆盖项目管理、环境、资源、键盘导航、工具标签、原生命令和 MCP 授权取消、布局记忆、重启回读、Git 恢复及四项新功能。捕获的页面异常及控制台错误均为零 |

UI11 在真实临时 Git 仓库保存现场后写入中文文件。首页、历史详情和恢复框均显示差异。仅恢复工作台后，文件内容与 `.git/HEAD` 保持原样，运行列表为空，恢复前的任务保留为历史现场。回读 QA 数据确认临时项目已移除。

UI12–15 验证了项目片段隔离与交接预览、Base64 解码后传给 JSON 工具、命令参数联动和切换环境清空、暂存与未暂存差异对比。测试脚本主动在临时仓库执行 `git add` 创建两种版本，预览后检查 HEAD、索引内容与磁盘文件。应用未执行暂存操作。

首轮环境变量检查模糊匹配到了新增的命令参数示例。改为精确查找设置页输入框后复测通过。实际截图显示脚本更新提示短暂遮住预览，现已在运行面板展开时将提示移到右上方并复查。

桌面截图在 `qa-output`。测试窗口内的工作笔记仅用于检查回读，正式版首次进入为空工作区。没有通过远程企业系统、真实生产凭证或第三方 IDE 插件验收。原生打开编辑器和终端、安装器升级及卸载仍应在独立环境做人工冒烟测试。

## 性能与解释

桌面回归脚本从创建进程计时至 WebView2 首次内容绘制。项目切换从 Playwright 发起点击计时到新项目标题可见，包含自动化开销，不含异步 Git 完成时间。无系统重启或磁盘缓存清空步骤，不能把这些样本当作严格冷启动保证。

| Release 条件 | 首次绘制 | 再次启动 | 项目切换 |
| --- | ---: | ---: | ---: |
| 正式打包同时进行 | 2120 ms | 2076 ms | 85 ms |
| 构建结束后复测 | 932 ms | 1169 ms | 68 ms |
| 0.1.0 全量回归，QA Release | 1099 ms | 1062 ms | 57 ms |
| 0.2.0 全量回归，QA Release | 1234 ms | 954 ms | 67 ms |
| 0.3.0 QA Release，19 组桌面测试 | 1065 ms | 1089 ms | 46 ms |
| 0.3.0 QA Release，增加小窗口测试 | 1163 ms | 1277 ms | 63 ms |
| 0.3.0 最终全量回归，QA Release | 999 ms | 961 ms | 86 ms |
| 0.3.1 JDK 回环测试，QA Release | 991 ms | 950 ms | 76 ms |
| 0.3.1 默认全量回归，QA Release | 1117 ms | 921 ms | 61 ms |
| 0.4.0 全量回归，QA Release | 1191 ms | 995 ms | 59 ms |
| 0.5.0 全量回归，QA Release | 1178 ms | 1027 ms | 71 ms |
| 0.5.0 最终版本管理专项，QA Release | 915 ms | 992 ms | 未采集 |

`scripts/idle.ps1` 统计主进程及其 WebView2 子进程。CPU 是 10 秒 CPU 时间增量占全部逻辑处理器总时间的比例。私有工作集采用 Windows 性能计数器 `WorkingSetPrivate`，工作集合计直接相加会重复统计共享页面。以下空闲数据均关闭远程调试，使用默认 WebView2 设置，未标版本的记录来自 0.1.0。

| 条件 | 主程序工作集 | 进程树私有工作集 | 工作集合计 | 空闲 CPU |
| --- | ---: | ---: | ---: | ---: |
| 正式版，首次空工作区 | 29.8 MiB | 92.5 MiB | 376.4 MiB | 0.117% |
| 测试版，两项目，无运行任务，打包同时进行 | 30.1 MiB | 168.6 MiB | 461.1 MiB | 0.049% |
| 测试版，两项目，复测一 | 30.2 MiB | 236.1 MiB | 528.4 MiB | 0.078% |
| 测试版，两项目，复测二 | 30.3 MiB | 146.9 MiB | 437.6 MiB | 0.039% |
| 0.2.0 QA Release，两项目，7 个进程 | 30.3 MiB | 152.5 MiB | 445.2 MiB | 0.088% |
| 0.3.0 QA Release，两项目，7 个进程，首次 | 30.4 MiB | 151.8 MiB | 444.8 MiB | 0.029% |
| 0.3.0 QA Release，两项目，7 个进程，复测 | 30.3 MiB | 105.7 MiB | 399.1 MiB | 0.029% |
| 0.3.0 最终 QA Release，两项目，7 个进程 | 30.4 MiB | 102.3 MiB | 394.9 MiB | 0.039% |
| 0.3.1 QA Release，两项目，7 个进程 | 30.4 MiB | 102.9 MiB | 396.8 MiB | 0.039% |
| 0.4.0 QA Release，两项目，7 个进程，首次 | 30.6 MiB | 175.1 MiB | 471.5 MiB | 0.088% |
| 0.4.0 QA Release，两项目，7 个进程，复测 | 30.5 MiB | 102.8 MiB | 396.3 MiB | 0.068% |
| 0.5.0 QA Release，两项目，7 个进程，首次 | 30.6 MiB | 104.9 MiB | 398.9 MiB | 0.059% |
| 0.5.0 QA Release，两项目，7 个进程，复测 | 30.5 MiB | 105.1 MiB | 400.3 MiB | 0.049% |

0.5.0 两次空闲采样的进程树私有工作集均低于 150 MB，历史样本有波动。采样时未运行 kubectl。安装包约 4.75 MiB，按需下载的独立客户端占用额外磁盘空间。观测到的项目切换和空闲 CPU 达到目标。首次绘制受并行编译影响，冷启动 1.5 秒目标尚未得到充分验证。独立测量可运行 `node scripts/measure.mjs`，也可对已打开的正式程序运行 `pwsh.exe -File scripts/idle.ps1 -ApplicationId <进程号>`。
