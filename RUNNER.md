# 命令与运行中心

## 日常操作

在项目里用 `Ctrl J` 打开底部面板。首页命令、命令面板搜索和运行历史都可以定位到对应条目。选中脚本只载入编辑器，选中历史只查看记录。执行需要点击「运行」或在正文中按 `Ctrl Enter`，再核对 Windows 原生确认框。取消确认不会创建进程或历史。

- **脚本** 支持临时命令、项目和全局范围、分组、收藏、搜索、复制、修改与删除。编辑后点「保存」或「更新」写入配置。选中 `package.json` 脚本时会生成 `npm run 名称`，保存后得到独立副本。先检查项目中的实际命令及前后置脚本。
- **工作目录** 留空使用项目根目录，也可填写相对路径或本机盘符开头的绝对路径。全局脚本使用相对路径时跟随当前项目。仅接受本机盘符形式的路径，拒绝 UNC 和设备路径。盘符映射、联接及符号链接可能指向其他位置。
- **任务** 列出所有项目的运行中任务。切换项目、收起面板、删除脚本后继续运行。任务详情显示根 PID、进程数和耗时。可停止单棵进程树或全部任务。强制停止可能导致未写完的文件或数据丢失。历史关联消失时，存活任务仍显示在任务列表。
- **历史** 可按范围、状态和关键字筛选，逐条移除或清理筛选范围内已结束的记录。重跑沿用旧命令模板和当时的绝对目录，变量使用当前项目的当前环境。切换到对应项目后才能编辑或重跑。每次重跑都重新确认。
- **日志** 支持标准输出、错误输出和系统消息，提供关键字过滤、时间显示、跟随、清屏、复制及导出。向上滚动可暂停跟随。清屏只影响当前视图，重新选择任务可读回仍在内存中的内容。复制和导出使用当前筛选结果，可能含敏感信息，操作前会询问。

## 多服务启动

用 `Ctrl 9` 将已保存的脚本或项目建议组成有序步骤。编排中的每一步都使用本运行器的变量注入、目录校验、日志和 Windows Job Object。可在组内打开单步日志，也可以从任务列表停止对应进程树。`Ctrl 7` 可从端口反查受管任务，确认释放会结束对应任务和子进程。配置示例、启动检查和失败处理见 `SERVICES.md`。

## 命令参数

在命令正文输入 `npm run dev -- --host {{host}} --port {{port=8080}}`。下方按首次出现顺序生成输入框。填入 `localhost` 后，预览显示 `npm run dev -- --host localhost --port 8080`。同名占位符共用一个值，`{{port}}` 也会采用同一命令里声明的默认值。不同默认值会报错。窄面板可上下滚动编辑区，运行按钮留在底部。

- 未声明默认值的参数必填。可直接保存未填完的模板。清空已填入的默认值后需要重新填写。点击「运行」或在正文、参数框按 `Ctrl Enter` 时校验，错误会阻止请求到达桌面端。
- 参数名用 1–48 位英文字母、数字、下划线，首位不能为数字。已有内置名、当前环境同名变量优先，显式的 `{{env.KEY}}` 等引用仍按变量解析。不要用参数覆盖变量、用仅大小写不同的参数名，或与自定义变量 `PARAM_参数名` 重名。工作目录不支持临时参数。
- 默认值与本次输入均限 1–128 位英文字母、数字、下划线、点和短横线，首位不能为点或短横线。空格、路径分隔符、引号和 shell 运算符等均不可用。参数只适合可信命令的数据位置，不能替代对端口范围等业务规则的检查。不要让脚本把输入当命令再次求值。
- 预览仅填入参数，保留其他变量引用。实际执行按下面的变量规则传入 `DOCKYARD_VAR_PARAM_参数名`，原生确认显示命令和变量名，值隐藏。参数与其他注入变量合计最多 64 个，替换为引用后仍受命令长度限制。PowerShell 单引号内不会展开。日志中匹配参数值的行也可能被隐藏。
- 保存和可重跑历史仅保留模板，默认值属于模板。临时输入不写入配置或历史，切换项目或环境、载入脚本或离开脚本页时清空。重跑参数模板先回到编辑器，重新核对参数并运行。输入和预览可见，请勿填写密钥。

## 变量与解释器

PowerShell 示例使用双引号，保留含空格的值。

```powershell
Write-Output "项目 {{project.name}}，分支 {{branch}}，环境 {{env}}"
Write-Output "{{project.path}}"
```

CMD 示例使用单行命令。

```bat
echo "{{env.API_HOST}}"
```

可插入 `{{project.name}}`、`{{project.path}}`、`{{project.id}}`、`{{branch}}`、`{{commit}}`、`{{env}}` 和 `{{env.KEY}}`。工作目录支持 `{{project.path}}`。自定义变量名采用字母、数字和下划线。运行前把引用转换为 PowerShell 的 `${env:DOCKYARD_…}` 或 CMD 的 `%DOCKYARD_…%`，仅向本次进程传入用到的值。PowerShell 单引号中不会展开变量。CMD 遇到可改变命令结构的变量值时拒绝执行，请用 PowerShell。

也支持 `${project.name}`、`${project.path}`、`${git.branch}`、`${git.commit}`、`${env.name}` 和 `${env.KEY}`。其中 `${env.name}` 取环境名称，工作目录也接受 `${project.path}`。保留 PowerShell 的 `${env:PATH}`、`${HOME}`、`$(Get-Date)` 和反引号转义表达式。主窗口提供 `context.suggestions` 时使用该建议列表，缺省时按 `context.scripts` 生成 npm 建议。

保存脚本时检测到明文凭据或当前环境自定义值会提示改用变量。临时执行仍须原生确认。敏感命令的历史不保存正文，不能重跑，普通命令和安全模板保留重跑能力。加载时也会清理可识别的旧历史，已保存的脚本需自行检查。原生确认会显示实际命令中的明文，请勿硬编码密钥。命令有当前用户的文件和网络权限，Job Object 仅管理生命周期。

Rust 在日志入队前整行隐藏本次注入的 `DOCKYARD_VAR_` 值、明显凭据字段和常见令牌。含自定义变量的任务只显示已完成并过滤的行，未完成片段等待换行或管道关闭。超长行整行隐藏。复制、导出和筛选均使用过滤后的结果。匹配规则可能误隐藏普通文字，也无法保证识别变形、编码或被程序主动拆成多行的秘密。

Windows 系统目录中的 `powershell.exe` 以 `-NoProfile -NonInteractive` 启动，`cmd.exe` 使用 `/d /s /c` 禁用 AutoRun。标准输入关闭，适合无需交互的任务。支持最多 4096 个 UTF-16 代码单元和 32 行 PowerShell，CMD 仅接受单行。成功与失败按根解释器退出码判定。需要保留外部程序退出码时可在 PowerShell 末尾使用 `exit $LASTEXITCODE`。

## 接入与生命周期

前端入口 `src/runner/index.tsx` 默认导出 `Runner`，`src/runner/model.ts` 导出 `RunnerData`、`emptyRunner`、`runEntries` 和 `runHistory`。父级用 `update(transform)` 保存脚本和历史，沿用统一的 DPAPI 和 SQLite 持久化。首页和快照只获取经过筛选的名称、状态、时间或退出码等摘要。名称脱敏采用启发式规则，无法识别所有敏感文字。关闭面板后保留组件挂载，暂停日志读取，继续同步任务结束状态。

Rust 入口 `src-tauri/src/runner/mod.rs` 由 `.manage(runner::Runner::default())` 管理。需要注册 `tauri-plugin-dialog`，使用 `windows-sys` 的 `Win32_Foundation`、`Win32_Security`、`Win32_System_JobObjects`、`Win32_System_Threading`、`Win32_System_Diagnostics_ToolHelp`、`Win32_System_SystemInformation` 和 `Win32_Globalization`。

| `generate_handler!` 入口 | 输入与行为 |
| --- | --- |
| `runner::runner_start` | `{ request: { shell, command, cwd, environment, variables } }`。仅主窗口可请求，Rust 校验并串行弹出原生确认，取消返回 `null`。 |
| `runner::runner_list` | 返回任务状态、PID、进程计数、开始和结束时间、退出码。 |
| `runner::runner_output` | `{ id, after }`。按序号增量读取，返回保留起点 `first`、完整行 `lines`、未换行片段 `pending` 和续页标志 `more`。 |
| `runner::runner_stop` | `{ id }`。只终止该运行器持有的 Job Object，无法传入任意系统 PID。 |
| `runner::runner_clear` | `{ ids }`。释放已结束任务及其日志，包含运行中任务则整个请求失败。 |

每次启动先挂起系统解释器，加入独立 Job Object 后才恢复主线程。加入或恢复失败立即终止。根进程退出后仍等待 Job 中的后代结束。退出应用后 Windows 关闭 Job 句柄并终止受管进程。重启应用不会自动重跑任务。未找到对应进程的旧运行记录标记为已停止，结束时间保持未知。

默认并发上限为 12 个任务。内存中保留至多 24 次运行，优先释放最早的已结束任务。每次输出按 2 MiB 文本或 2 万行先到的上限滚动淘汰，超过 16 KiB 的单行丢弃至行尾，仅保留提示。按 UTF-8 解码，失败后尝试系统 OEM 代码页。两个管道独立读取，交错顺序按接收时间确定。前端只渲染可见行和少量缓冲行。日志不会随配置写入 SQLite，应用退出后释放。新增历史时保留最近 500 条已结束记录和全部运行中记录。

## 验证

从项目根目录运行 `node node_modules/vitest/vitest.mjs run src/runner/model.test.ts`，检查跨项目隔离、摘要脱敏、变量安全、历史上限与轮询竞态。

运行 `node src/runner/panel.check.mjs`，使用已安装的 Edge、Playwright 和 esbuild 在内存中加载面板和共享样式。模拟 IPC 检查 440 至 1320 像素宽度、参数去重及预览、校验拦截、模板保存、切换清空、历史重跑、选中不执行、单次启动、2 万行日志虚拟滚动、筛选、取消与后台同步。

面板测试可定位 `[aria-label="命令正文"]`、`[data-param="port"]`、`[aria-label="命令预览"]`、`.dy-run-params [role="alert"]` 和 `.dy-run-editor .primary`。

在 `src-tauri` 运行 `cargo test --release runner::` 和 `cargo clippy --release --all-targets -- -D warnings`。测试覆盖拒绝执行、隐藏控制字符、变量覆盖、分片和未完成行脱敏、超长行、双通道输出、退出码和根进程退出后终止子进程。进程测试只运行固定测试命令。

桌面验收时，先在编辑器输入 `Write-Output "测试"` 并取消确认，检查没有新增记录。再次运行并确认，检查中文输出和成功状态。再运行 `Start-Sleep -Seconds 30`，切换项目后从任务页停止，检查状态变为已停止。最后重启应用，核对历史仍在、日志已释放、任务未重跑。
