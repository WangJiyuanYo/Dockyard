# 本机端口

按 `Ctrl 7` 查看本机所有项目的 TCP 监听与 UDP 绑定。也可从服务组的「TCP 监听」进入，按该步骤的端口开始筛选。打开页面读取一次，可手动刷新或勾选「每 5 秒刷新」。自动刷新默认关闭，页面卸载时清理定时器，窗口隐藏时跳过轮询。刷新失败会标明错误并保留上次结果，暂时禁用停止操作。

## 结束占用 8080 的服务

1. 无需选择项目。输入 `8080`，或输入 `port:8080` 仅匹配端口。也可从 `Ctrl K` 搜索 `kill` 打开端口管理。
2. 找到目标行，例如 IDEA 启动的 `java.exe`，点右侧红色「结束进程」。多条同名记录时先核对 PID 和绑定地址。
3. Windows 原生确认框会显示进程名、PID、程序路径、协议、地址、端口和该进程的绑定总数。只有确认后才会强制结束所选进程。它的其他连接也会中断，未保存的数据可能丢失。此操作不会连带结束父进程或递归终止子进程。
4. 确认或取消后自动重查，搜索条件保留。若同协议同端口仍有占用，成功提示也会注明。服务被监控程序自动重启时请从启动源停止。

同一 Windows 登录会话下可核验的外部进程才显示「结束进程」。系统关键进程、Dockyard 自身、部分桌面组件及无法确认身份的进程显示「只读」。Windows 拒绝终止时不会自动提权，可从启动该服务的 IDE 或终端停止。

## 查找与使用

- 输入数字可精确匹配端口或 PID。用 `port:8080`、`pid:1234` 限定字段。进程名忽略大小写，支持子串，也可以输入 `name:node`、IP 或完整地址。点击表格中的端口、PID、进程名即可填入对应条件。
- 端口提示按完整快照分别统计 TCP、UDP 记录，包含 IPv4 和 IPv6，不随列表筛选改变。同一 PID 绑定多个地址会产生多条记录。未发现占用仅说明本次快照没有匹配项，保留端口、独占策略和并发绑定仍可能让后续绑定失败。
- 复制保留真实绑定地址，IPv6 使用 `[::1]:8080` 形式。TCP 行的 HTTP 按钮将地址填入当前项目的请求页，未选择项目时打开临时请求。只预填地址，不发送请求或探测协议。`0.0.0.0` 和 `::` 分别转为 `127.0.0.1` 和 `[::1]`，其他 IP 保留原地址。带作用域编号的 IPv6 地址不能传递到 HTTP。UDP 无 HTTP 入口。
- 只有能核验归属的 Dockyard 受管任务提供「释放」。原生确认会显示协议、地址、PID、进程名和任务 ID。确认后重新读取端口并核对全部字段和进程创建时间，任一项变化即取消。停止目标是整个任务树，可能影响其他端口和未保存的数据。提交停止后自动刷新，请按最新结果核对是否仍有其他监听者。

## 接入

`src/ports/index.tsx` 默认导出 `Ports({ project, onHttp, initialQuery })`。端口列表无需项目。`initialQuery` 可预填 `port:8080` 等筛选条件。`onHttp` 收到形如 `http://127.0.0.1:8080/` 的 URL。

Rust 在 `main.rs` 注册 `ports::list_ports` 与 `ports::terminate_port_process`。主窗口通过 `invoke<Port[]>('list_ports')` 读取快照，窗口与 `tauri::State<'_, crate::runner::Runner>` 由 Tauri 注入。

| 字段 | 含义 |
| --- | --- |
| `protocol` | `TCP` 或 `UDP` |
| `address` | 本机 IP，IPv6 不带方括号，保留 `%作用域编号` |
| `port`、`pid` | 数字端口与进程 ID |
| `process` | 进程文件名，无法读取时为 `null` |
| `identity` | `null` 代表只读。可操作进程返回 `{ taskId, created }`，受管任务的 `taskId` 为任务 ID，外部进程为 `null`。`created` 为保留完整精度的 Windows FILETIME 十进制字符串 |

`ports::tcp_owners(port: u16) -> Result<Vec<u32>, String>` 是 crate 内同步函数，供服务编排使用。只读两个地址族的 TCP 监听表，返回匹配该端口的全部 PID，升序去重。无监听返回空列表，端口零或读表失败返回错误。它不查询进程名、不获取 Runner 锁，也不发起网络连接。

Windows 端使用 IP Helper 的 `GetExtendedTcpTable`、`GetExtendedUdpTable` 和 Tool Help 进程快照。按 PID 通过 `Runner::owner` 核对 Job 归属，覆盖受管子进程。创建时间晚于读表起点时不提供停止操作。受管任务仅传任务 ID 给 `runner_stop`。

外部进程调用 `invoke<boolean>('terminate_port_process', { target })`。`target` 只含 `protocol`、`address`、`port`、`pid`、`process` 和 `created`，未知字段会被拒绝。Rust 持有同一个 Windows 进程句柄，核实真实路径，在授权前后复核绑定、创建时间、登录身份、关键进程标记和受管状态，任何不符都中止。确认退出返回 `true`，取消返回 `false`，拒绝访问或 3 秒内未确认退出则报告错误。没有通用命令执行或批量终止入口。

## 桌面测试选择器

下表使用 `data-testid`。先筛选测试自己创建的回环端口，再按 `data-pid` 和 `data-protocol` 选行。不要对现有用户进程试停。

| 选择器 | 用途 |
| --- | --- |
| `ports-page`、`ports-search`、`ports-reset` | 页面、搜索框、重置筛选 |
| `ports-protocol`、`ports-family` | 两个 `select`，值分别为 `TCP` / `UDP` 和 `IPv4` / `IPv6`，空字符串代表全部 |
| `ports-refresh`、`ports-auto`、`ports-updated` | 手动刷新、自动刷新复选框、最近成功时间的 `datetime` 属性 |
| `ports-count`、`ports-occupancy`、`ports-error` | 筛选计数、有效端口查询的 `data-occupied`、读取失败提示 |
| `ports-row` | 行属性含 `data-port`、`data-pid`、`data-protocol`、`data-family`、`data-address`、`data-process`、`data-managed` |
| `ports-copy`、`ports-http`、`ports-release`、`ports-kill` | 在所选行内定位。HTTP 传递后核对请求页 `http-url`，受管任务使用 `ports-release`，外部进程使用 `ports-kill` |

## 定向测试

在仓库根目录运行以下命令。

```powershell
node node_modules/vitest/vitest.mjs run src/ports --no-cache
cargo test --release --locked --manifest-path src-tauri/Cargo.toml ports::
rustfmt --edition 2021 --check src-tauri/src/ports.rs
```

前端覆盖查询、全机占用统计、地址格式、身份变化拒绝停止和组件渲染。Rust 使用回环套接字检查双栈、TCP 监听与 UDP 绑定，并使用独立的临时 Node 进程验证确认取消、端口易主、身份伪造和只终止目标进程。真实桌面回归 UI21 见 `TESTING.md`。
