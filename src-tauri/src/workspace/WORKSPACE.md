# 工作区系统接口

入口在 `mod.rs`。Tauri 主程序需加载 `tauri_plugin_dialog::init()`，调用 `.manage(workspace::Watcher::default())`，并在 `generate_handler!` 中注册 `workspace::inspect`、`workspace::scan`、`workspace::watch`、`workspace::git::diff::git_diff` 和 `workspace::launch`。前端只传业务参数，`AppHandle` 和 `State` 由 Tauri 注入。五个命令均为异步，失败时返回中文错误字符串。

## 前端约定

```ts
type Inspection = {
  path: string
  name: string
  stack: string[]
  git: null | {
    branch: string
    commit: string
    changes: string[]
    recent: { hash: string; message: string }[]
    remote: string
  }
  scripts: string[]
}

type Launch = {
  path: string
  kind: 'idea' | 'code' | 'terminal' | 'folder' | 'resource'
  target?: string
  line?: number
  idea?: string
}
```

| 调用 | 返回值与行为 |
| --- | --- |
| `invoke<Inspection>('inspect', { path })` | 返回规范化的绝对路径、项目名、技术栈、Git 信息和 `package.json` 中的脚本名。仅读取所选目录，不执行脚本。 |
| `invoke<string[]>('scan', { path })` | 广度优先查找含 `.git` 或项目清单的目录，包含起点和嵌套项目，按绝对路径排序。 |
| `invoke<void>('watch', { path })` | 监听当前项目。成功切换后释放旧订阅，空字符串取消监听。 |
| `invoke<void>('launch', options)` | `options` 遵循 `Launch`。返回成功表示已提交系统打开请求或已启动进程。 |

`watch` 使用 notify 8 递归监听。连续变动停止 350 毫秒后发出 `workspace-changed`，载荷为项目规范化绝对路径字符串。前端可用 `listen<string>` 比对当前项目再刷新，卸载时取消订阅。忽略纯访问事件和依赖、缓存、构建输出的变动，保留 `.git` 内的 HEAD、index、refs、packed-refs、config。链接工作树在项目外的 Git 元数据变动可能需要手动刷新。

扫描起点深度为 0，最多下探 4 层，累计最多 4096 个目录、100000 个条目、512 个项目。达到上限返回已发现结果。跳过点目录、目录联接、符号链接、`node_modules`、`vendor`、`target`、`dist`、虚拟环境等，无法读取的子目录单独跳过。清单识别规则见 `discovery.rs`。`package.json` 限 1 MiB，脚本名最多 128 项，限 ASCII 字母、数字和 `_:.-`，不接受前导短横线。

## Git 读取边界

`invoke('git_diff', { path, file, staged })` 接受规范项目根目录和仓库相对路径。`staged` 为真时对比 HEAD 与索引，否则对比索引与工作文件。未跟踪文件必须出现在 Git 的未忽略文件列表中。返回 `text` 与前后正文，或 `binary`、`empty` 状态。拒绝链接、路径穿越与设备路径，按字面量处理文件名。单侧上限 512 KiB，请求限时 6 秒。行对比最多 5000 行，按 180 毫秒预算计算。

需要系统 `PATH` 中已有 Git。只检查所选目录自己的 `.git`，支持常规仓库和可验证反向指针的标准链接工作树。读取 HEAD、松散引用或 packed-refs，分离头显示 `HEAD`，初始分支的 `commit` 为空。`commit` 和 `recent[].hash` 是完整对象 ID。最多返回 8 条提交和 500 个变更，变更采用 Git porcelain v1 的 `XY 路径`，保留前导空格。重命名按删除和新增显示。

每次读取都在系统临时目录建立独立 Git 元数据目录，退出时清理。Git 进程使用隔离的环境、工作目录、HEAD 和配置，仅指向原工作树、索引和对象库。禁用可选锁、钩子、fsmonitor、延迟拉取和交互，忽略子模块，不沿用项目的命令、过滤器或配置包含项。`origin` 从有限大小的文本中提取，常见 SSH 和 Git 地址转为 HTTPS，去除用户名、认证信息、查询参数、片段及 `.git` 后缀。不识别的远端返回空字符串。

两个子进程并行执行，合计限时 6 秒，每路标准输出限 1 MiB。无 Git、对象库使用 alternates、引用损坏、命令失败或超限时返回 `git: null`，保留其余检查结果。隔离配置可能使忽略规则、换行处理和 Git LFS 文件状态与用户终端不同。此隔离针对外部命令执行，仍依赖本机 Git 解析仓库数据。

## Windows 打开策略

- `path` 需为现存的本机绝对目录。拒绝 UNC、设备路径、备用数据流和控制字符。相对目标禁止 `..`，解析后必须在项目内。项目外的绝对目标需原生确认。
- `idea` 默认使用 `D:\Users\<当前用户>\PycharmProjects\IntelliJ IDEA\bin\idea64.exe`。用户目录名取自当前 Windows 用户配置文件。自定义程序需为现存的本地 `.exe`，每次启动前用原生对话框显示实际路径并确认。`code` 直接调用已知安装位置的 `Code.exe`。文件行号从 1 开始，分别使用 `--line` 和 `--goto`。
- `terminal` 在目标目录通过 WindowsApps 启动 `wt.exe -d .`，不可用时启动系统 `cmd.exe /D`。`folder` 使用系统打开目录。文件目标取父目录。路径经进程参数或工作目录传递，不拼接到命令文本。
- `resource` 仅将经过校验的 HTTP(S) 链接或允许的文档、图片、音视频文件交给 Windows 默认应用。链接不得带身份信息。文件按解析后的扩展名使用 `launch.rs` 中的白名单，脚本、可执行文件、快捷方式、未知类型和其他协议均拒绝。源代码定位请用 `idea` 或 `code`。

## 验证

在 `src-tauri` 下使用 `rustfmt --edition 2021 --check src/workspace/mod.rs` 检查格式。集成编译时可运行 `cargo test workspace::tests`。测试使用现有开发依赖 `tempfile`，Git 测试要求安装 Git，在临时目录创建仓库，覆盖空分支、改动、提交、恶意配置和索引保持不变。

Windows 联调时先选择项目并连续保存文件，检查事件路径和防抖，再切换项目确认旧订阅已停。用带空格的文件测试行号，用自定义 IDEA 路径测试取消确认，用 `file:`、`.cmd` 和 `.lnk` 验证拒绝行为。原生弹窗与实际桌面程序启动不在自动化测试内。
