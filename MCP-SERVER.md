# 将 Dockyard 作为 MCP 服务端

## 常驻 Agent

每个可信客户端可单独设置一个常驻 Agent。工作台运行期间，最小化、切换页面和项目都保留该监听。退出工作台会释放端口。启动工作台后自动恢复已启用的 Agent，无需打开 MCP 中心。没有 Windows 登录自启、独立系统服务或公网监听。

有服务运行时，可在 Agent 列表下方点「收起到托盘」。单击托盘图标、右键选择「打开 Dockyard」或再次启动程序可恢复原窗口。右键选择「退出并停止 MCP」会按正常关闭流程保存工作现场并停止监听。直接点主窗口的关闭按钮也会退出。

### 轻量启动

已在工作台保存至少一个启用的常驻 Agent 时，正常退出后可从 PowerShell 运行以下命令，或在 Windows 快捷方式的目标末尾加上 ` --tray`。

```powershell
& 'D:\codes\Dockyard\release\Dockyard.exe' --tray
```

此模式只运行 Rust 进程与托盘，按已保存的项目白名单和端口提供 MCP。不会自动启动 SSH、集群、项目命令或临时共享。第一次打开窗口时再加载 WebView2 并沿用监听。打开过的窗口收起时保留草稿和会话，不会销毁 WebView。再次带 `--tray` 启动不会打断已运行的实例。未启用 Agent、无法恢复配置或监听失败时打开工作台供检查。不会改动 Windows 登录启动项。

### 首次配置

1. 在工作台导入至少一个项目。按 `Ctrl+3` 打开「MCP 中心 → 常驻 Agent」，也可以按 `Ctrl+K` 搜索「常驻」。
2. 填写名称和固定端口，选择 1 至 24 个项目。默认端口从 `18643` 起，允许 `1024` 至 `65535`，最多配置 16 个 Agent。本机端口查询需单独勾选，允许读取整台主机的端口归属。
3. 保存时核对系统窗口中的项目、目录和权限。「随 Dockyard 启动」默认勾选，保存后立即监听。若端口已占用，先检查占用，释放后点击「启动」或编辑端口。启动失败不会随机切换地址。
4. 选择「复制配置」或「复制令牌」，在本机可信客户端设置 `Authorization` 请求头。复制的配置包含明文令牌。请勿提交到仓库或发送给聊天模型。配置结构示例见 `examples/mcp/dockyard-agent.json`。
5. 刷新客户端工具列表。让 Agent 先调用 `dockyard_context`，一次查看已授权项目、端口权限、SSH 目标、Kubernetes 集群、HTTP 请求和上游工具。未授权的工具类别会省略。使用返回的项目 ID 查询 Git 摘要，使用返回的目标 ID 调用相应工具。

```jsonl
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"dockyard_context","arguments":{}}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"dockyard_workspace","arguments":{"projectId":"<从上一步选择的项目 ID>"}}}
```

`dockyard_workspace` 省略 `projectId` 时仅查询当前项目。当前项目未授权时返回错误。客户端不能传目录或读取源码、文件清单、工作备注、环境变量。移除项目后该项目不再可查，重新导入同一目录也需要重新授权。若勾选端口权限，可另外调用只读的 `dockyard_port`。

### 工具授权和撤销

选中 Agent，点击「授权工具」，选择已连接的 SSH、Kubernetes、上游工具或当前环境的 HTTP 请求。在系统窗口确认一次即可沿用该 Agent 的端口和令牌。刷新客户端工具列表，并用 `dockyard_context` 获取本次授权的目标 ID。上游调用、Kubernetes 变更、HTTP 写操作和生产环境 HTTP 请求仍需逐次确认。

授权仅对选中的 Agent 生效。点击「撤销授权」、切换项目或环境、断开所选连接、修改已选 HTTP 请求时撤销。临时工具权限随工作台退出失效。已开启「对外共享」时也可通过「接入本次共享」复用其范围，停止共享会撤销通过此方式接入的权限。`dockyard_projects` 和各类别的发现工具仍可单独调用，供已有客户端和脚本使用。

| 操作 | 效果 |
| --- | --- |
| 编辑 | 保留令牌，保存后改用新权限与端口，清除临时接入 |
| 停止 | 撤销该监听和临时接入，关闭随工作台启动。再次启动可复用令牌 |
| 重置令牌 | 原令牌失效，更新客户端凭据后才能再次访问 |
| 删除 | 停止监听、删除本机配置和令牌 |

常驻配置和令牌保存在应用本地目录的 `mcp-agents.bin`，由当前 Windows 用户的 DPAPI 加密。每个监听仅在内存中保留最近 30 条调用摘要。请将复制的凭据视作密码，发现泄露应立即重置并清理第三方副本。

## 对外共享（临时）

1. 如需共享 Kubernetes，先按 `Ctrl+0` 逐个连接目标，核对集群、上下文（Context）和命名空间，等待各自的 `get pods` 成功。可为同一 kubeconfig 的多个 Context 新开标签，也可分别选择不同的 kubeconfig。Dockyard 不会通过 KubeSphere 平台自动发现集群。连接步骤见 [KUBERNETES.md](KUBERNETES.md)。
2. 如需共享 SSH，先按 `Ctrl+Shift+S` 登录并等待首次清单读取成功，点击「MCP 共享」。也可按 `Ctrl+3` 打开「MCP 中心」，选择「对外共享」。勾选需要的内容，逐个设置权限。转发其他 MCP 服务前请先到「服务」页连接并等待工具发现完成。
3. 默认端口 `18642`，可填写 `1024` 至 `65535`，填 `0` 自动分配。端口冲突可按 `Ctrl 7` 查占用，或改用其他端口。
4. 点击「开启共享」，核对原生窗口列出的范围后确认。仅在当前工作台进程内启动回环监听。工作台必须保持运行，切换到其他页面不会停止共享。
5. 将界面显示的 URL 和本次 Token 配置到本机支持 Streamable HTTP 及自定义请求头的可信 MCP 客户端。使用 `Authorization` 请求头，值为 `Bearer`、一个空格和本次 Token。支持 `mcpServers` 的客户端可使用「复制配置」。预览会遮盖凭据，复制的 JSON 包含完整凭据。
6. 在客户端刷新工具列表。检查「会话调用记录」，或点击底部「MCP 共享中」返回页面，点「停止共享」撤销访问。

`examples/mcp/dockyard-client.json` 演示配置结构。示例中的占位符不是真实凭据，需由客户端的安全凭据功能替换。不要将复制的 Token 写进源码、普通配置、终端历史、聊天或工单。如果剪贴板会同步到云端，请使用受控的凭据传递方式。客户端或上游服务可能继续转发其取得的数据。

## 项目、端口与上游工具

| 工具 | 输入 | 返回及限制 |
| --- | --- | --- |
| `dockyard_workspace` | `{}` | 当前项目名称、环境、技术栈、Git 分支、提交和改动数。没有目录、源码、文件列表、任务、笔记、环境变量、命令或日志 |
| `dockyard_port` | `{"port":8080}` | 只读查询一个本机端口的 TCP 监听和 UDP 绑定，返回协议、地址、进程名与 PID。没有结束进程的能力 |
| `upstream_序号_工具名` | 按发现的输入 Schema 填写 | 转发到显式选中的已连接工具，每次都需用户在系统窗口核对目的地、工具名和参数。编号取决于本次选择，以 `tools/list` 为准 |

每次最多选择 24 个上游工具。上游程序可拥有本机或远程写权限，工具 Schema 及输出均来自第三方。工作台不会自动执行其返回的文字或指令。请避免共享任意命令执行类工具。上游转发不替换本机变量，不附带工作区上下文。取消确认不会转发，已发送的操作不保证可以撤回。

## 0.8.0 SSH 查询

多台 Linux 服务器在线时，在「授权服务器」中逐台切换并分别勾选权限。最多同时授权 12 台 SSH 服务器。共享权限默认关闭。核对弹窗中的主机、端口、用户和读取范围。在 `dockyard_ssh_targets` 查看本次会话的临时目标 `s1`、`s2` 等。多目标时必须指定 `target`，只授权一台时可以省略。再次授权后重新获取编号。

| 权限 | 工具 | 结果 |
| --- | --- | --- |
| 勾选任一清单 | `dockyard_ssh_targets` | 仅返回本次临时目标和授权布尔值，不提供已保存服务器列表、连接账号、SSH 地址、主机指纹或凭据 |
| Java 进程 | `dockyard_ssh_java` | 进程名称、PID、TCP 监听端口，以及匹配结果的去重端口数 `stats.distinctPorts` |
| 服务概览 | `dockyard_ssh_inventory` | 一次查看同一目标已授权的 Java 和 Docker 分页清单。每类默认 10 条，传入 `limit` 可调整 |
| 完整路径 | 扩展 `dockyard_ssh_java` | 增加 `path`、`cwd`、`executable`。关闭时字段省略，搜索不匹配路径 |
| Docker 容器 | `dockyard_ssh_docker` | 容器 ID、名称、镜像、状态、端口映射、网络、Compose 项目和服务。统计中含 `running`、`composeServices` 和 `dockerVersion` |

以查询 8080 端口为例，按顺序调用这三个工具。每行是独立的 JSON-RPC 请求。

```jsonl
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"dockyard_ssh_targets","arguments":{}}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"dockyard_ssh_java","arguments":{"target":"s1","refresh":true,"port":8080}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"dockyard_ssh_docker","arguments":{"port":8080,"limit":30}}}
```

`dockyard_ssh_targets` 只接受空对象。下方为仅授权 Java 进程时的 `structuredContent`。该授权下 `tools/list` 不包含 `dockyard_ssh_docker`，传入 `paths` 也不能临时扩大权限。

```json
{"targets":[{"target":"s1","java":true,"paths":false,"docker":false}]}
```

清单工具的参数均可省略。`port` 在 1–65535 内精确匹配 Java 监听端口，或 Docker 映射的主机侧及容器侧端口，支持端口范围。`query` 最长 128 个字符，可用空格分隔多个必须同时匹配的词。搜索内容只参与本地过滤。

结果中的 `items` 为当前页，`total` 和 `stats` 针对全部匹配项。`limit` 默认 30，范围 1–100，`offset` 默认 0，范围 0–4096。单页约 200 KiB。翻页时把 `nextOffset` 传入下次查询的 `offset`，直到 `nextOffset` 为 `null`。没有记录时也要检查 `warnings`，尤其是账号权限不足的情形。

**时效与撤销**。`collectedAt` 为采集成功时的 Unix 毫秒数。默认读取上一次成功清单，不延长 SSH 空闲时间。`refresh: true` 请求一次固定的 Java 和 Docker 联合检查，只返回已授权类别。刷新失败时本次调用报错，旧快照仍保留。翻页时保持 `refresh: false`。若期间有人刷新导致 `collectedAt` 改变，请从第一页重查。一个 SSH 连接同时只能进行一次远程检查。

只将配置交给可信客户端。镜像名、内部地址、应用路径等可能含敏感信息。共享不允许 SSH 登录、切换主机、执行任意 Shell、读取环境变量或更改进程和容器。停止共享不会主动断开 SSH，已授权 SSH 断开后会撤销整个共享。空闲 15 分钟后连接自动断开。重新登录和授权后请更新客户端配置。

## HTTP 调用

在 HTTP 调试中保存项目请求，在当前项目环境打开「MCP 中心 → 对外共享 → HTTP 调用」，勾选允许使用的请求。每次最多选择 12 个。地址、方法、请求头、查询参数和正文沿用共享时的模板及环境变量。继承的 HTTP 环境凭据只发送给配置的同源目标。修改已授权请求、关联 HTTP 环境配置或切换环境会撤销本次共享。

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `dockyard_http_requests` | `{}` | 本次授权的请求编号、名称、方法，以及是否开启正文返回 |
| `dockyard_http_call` | `{"target":"h1"}` | 状态码、耗时和字节数。勾选「返回脱敏正文」后可读取最多 128 KiB 的 UTF-8 正文 |

Agent 只能传当前授权的请求编号。写操作、方法覆盖和生产环境请求需在工作台确认，单次请求最多 30 秒。请求不自动跟随重定向。响应正文可含业务数据或未能识别的凭据，勾选前请核对接口返回范围。

## Kubernetes 与 KubeSphere 集群授权

从 KubeSphere 获取目标集群的 kubeconfig 后，在工作台逐个连接对应 Context。以下权限适用于 kubeconfig 可访问的 Kubernetes 集群。

请在连接前为实际生产目标勾选「标记为生产集群」。该连接的 `environment` 将显示 `Production`，同一项目中的其他连接仍沿用各自的环境。若项目本身为 `Production`，所有连接均强制启用保护。两个原生变更确认窗口合计最多等待 100 秒。超时后即使关闭残留的确认窗口也不会启动命令。

每次可选择最多 16 个 Kubernetes 连接。每个目标绑定一个连接的 Context 和命名空间。选中目标仅授予基础查询，其余权限**按目标独立勾选，默认全部关闭**。`tools/list` 展示本次共享可用的工具。某个目标开放了日志，不代表其他目标也允许读日志。所有操作仍使用原有 Kubernetes 身份，Dockyard 授权不会改变 RBAC。

| 权限 | 对应字段 | 可用范围 |
| --- | --- | --- |
| 基础查询 | 选中目标即有 | 列出本次授权目标，在各自命名空间内查询 Pods、Deployments、Services |
| 诊断 | `permissions.diagnostics` | 扩展 `get` 资源范围，允许描述、日志、事件、容器镜像和发布状态 |
| 集群级读取 | `permissions.clusterRead` | 列出目标集群的全部命名空间和节点，不授予其他命名空间内的资源读取权 |
| 变更 | `permissions.changes` | 重启指定 Deployment 或设置副本数，每次都需原生确认 |

**仅向可信客户端共享。** 资源列表可能包含内部地址。日志和资源描述会尽力过滤常见凭据及敏感字段，仍可能残留密钥或业务数据。不要把敏感内容写入连接名称。工具不提供本机 kubeconfig 路径、`kubectl` 路径或内部 `session`，也不接受任意命令、文件路径、Context 或命名空间覆盖参数。

## Kubernetes 工具调用示例

示例中的每行请求都是独立的 JSON-RPC `tools/call` 调用。请用本次返回的目标 ID 和实际资源名替换示例值。最后两项会改变集群状态。

### 1. 列出授权目标

`dockyard_kube_targets` 不接收参数，传入空对象。它只列出本次授权的目标，不会枚举未共享的连接。

```json
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"dockyard_kube_targets","arguments":{}}}
```

返回的结构化内容包含 `targets` 数组。示例中，`k1` 允许诊断和变更，`k2` 仅在基础查询之外开放集群级读取。

```json
{
  "targets": [
    {
      "id": "k1",
      "label": "订单联调",
      "cluster": "east",
      "context": "orders-dev",
      "namespace": "orders",
      "environment": "Dev",
      "clientVersion": "v1.28.3",
      "serverVersion": "v1.28.2",
      "production": false,
      "permissions": { "diagnostics": true, "clusterRead": false, "changes": true }
    },
    {
      "id": "k2",
      "label": "西区节点检查",
      "cluster": "west",
      "context": "west-dev",
      "namespace": "default",
      "environment": "Dev",
      "clientVersion": "v1.23.17",
      "serverVersion": "v1.23.16",
      "production": false,
      "permissions": { "diagnostics": false, "clusterRead": true, "changes": false }
    }
  ]
}
```

**如何填写 `target`**

- 除 `dockyard_kube_targets` 外，其余 10 个工具都接受 `target`。值只能取本次 `targets[].id`，不能填连接名称、集群名、Context 或本地标签 ID。重新授权后需重新获取，不能假定 `k1` 仍指向同一目标。
- 授权多个目标时必须传 `target`，即使只有一个目标拥有所需权限。单目标读取可以省略。`restart` 和 `scale` 在单目标时也必填。
- 工作台当前选中的标签不决定调用目标。读取和变更结果中的 `target`、`cluster`、`context`、`environment` 可用于核对目标，命名空间级操作还包含 `namespace`。命令返回文本在 `output` 中。

### 2. 查询资源列表

`dockyard_kube_get` 必填 `resource`，基础权限允许 `pods`、`deployments`、`services`。开启该目标的诊断权限后，额外允许 `statefulsets`、`daemonsets`、`replicasets`、`jobs`、`ingresses`、`events`。

`dockyard_kube_overview` 只需目标 ID，一次列出该命名空间的 Pod、Deployment 和 Service。单目标可省略 `target`。

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"dockyard_kube_get","arguments":{"target":"k1","resource":"pods"}}}
```

### 3–7. 诊断命名空间内的资源

这五项均需目标的「诊断」权限。以下各行依次查询部署详情、Pod 日志、命名空间事件、容器镜像和部署发布状态。

```jsonl
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"dockyard_kube_describe","arguments":{"target":"k1","resource":"deployments","name":"api"}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"dockyard_kube_logs","arguments":{"target":"k1","pod":"api-7d9c84b6cb-x2k9p","container":"app","tail":200,"previous":false,"timestamps":true,"filter":"timeout"}}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"dockyard_kube_events","arguments":{"target":"k1"}}}
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"dockyard_kube_images","arguments":{"target":"k1","resource":"deployments","name":"api"}}}
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"dockyard_kube_rollout_status","arguments":{"target":"k1","deployment":"api"}}}
```

| 工具后缀 | 除 `target` 外的参数 |
| --- | --- |
| `describe` | 必填 `resource` 和单个资源的 `name`。资源范围与开启诊断后的 `get` 相同 |
| `logs` | 必填 `pod`。可选 `container`、`tail`、`previous`、`timestamps`、`filter` |
| `events` | 无。列出目标命名空间的事件 |
| `images` | 必填 `resource` 和 `name`。仅支持 `pods` 或 `deployments` |
| `rollout_status` | 必填 `deployment`。读取当前发布状态，不持续监听 |

日志可用 `container` 指定容器。`tail` 取末尾 1 至 2000 行，须为整数，默认 200。`previous` 读取上次终止的容器日志，`timestamps` 显示时间戳，均默认为 `false`。`filter` 接受 1 至 128 个字符，在本机对已取回并经过敏感信息过滤的行做不区分大小写的文本匹配。比如示例只会在末尾 200 行中查找 `timeout`。

### 8–9. 读取集群信息

两项均需「集群级读取」权限，除 `target` 外无其他参数。示例中的 `k2` 允许读取整个集群的命名空间列表和节点列表。`k1` 即使有诊断和变更权限，也不能执行这两项。

```jsonl
{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"dockyard_kube_namespaces","arguments":{"target":"k2"}}}
{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"dockyard_kube_nodes","arguments":{"target":"k2"}}}
```

### 10–11. 重启和扩缩容

两项均需「变更」权限，必填 `target` 和 `deployment`。`restart` 滚动重启指定部署。`scale` 还要求 `replicas` 为 0 至 1000 的整数。**缩至 0 会停止该部署的全部副本，确认窗口会单独警告。**

```jsonl
{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"dockyard_kube_restart","arguments":{"target":"k1","deployment":"api"}}}
{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"dockyard_kube_scale","arguments":{"target":"k1","deployment":"api","replicas":3}}}
```

每次变更都需用户在 Dockyard 原生窗口确认目标和操作。处于 `Production` 环境，或集群名、Context、命名空间含「生产」或独立的 `prod`、`production` 标记（不区分大小写）时，`production` 为 `true`，还需额外确认一次。例如，即使工作台环境为 `Dev`，Context 为 `orders-prod` 时也会触发额外确认。请始终核对实际目标。若变更请求超时，先查部署状态再决定是否重试。

## 生命周期与排障

- 仅允许 `http://127.0.0.1:端口/mcp`。不绑定局域网或公网地址。服务使用 rmcp 的无状态 JSON 响应，拒绝带 `Origin` 的浏览器请求、错误的 Host、查询串及无效凭据。端口不能作为身份凭证。
- **任一已授权目标断开、移除、改变 Context 或切换命名空间，都会撤销整次授权。** 同次共享的其他目标、项目摘要、端口查询和上游工具一并失效。单纯切换标签或断开未授权连接不影响本次授权。换项目、换环境、关闭或重载主窗口、所选上游失效也会停止共享。
- 一次只开启一个临时共享范围，可与多个常驻 Agent 并存。重新开启后更新临时客户端 URL 和凭据，刷新 `tools/list` 并重新获取目标 ID。若找不到某个目标，先回到 `Ctrl+0` 核对连接和 `get pods` 结果，再检查是否已勾选该目标及相应权限。
- 临时共享的随机令牌和最近 30 条调用记录只存在内存。记录含时间、工具名、耗时、结果状态及适用的目标 ID、命名空间。文件路径、内部 `session`、调用参数和返回正文不写入历史。客户端或上游服务可能另行保存收到的内容。
- 每次 Kubernetes 调用最多返回约 256 KiB 文本。超出时会出现截断提示，建议缩小日志行数或指定过滤词。
- 工具并发上限为 4，请求体限 128 KiB。上游参数序列化后最多 1200 个字符，原生确认窗口最多等待 120 秒。上游调用最长等待 30 秒并受原服务超时限制，响应上限 8 MiB。过长的授权内容会被拒绝。
- 遇到 401 请重新复制**当前**凭据。遇到 403 请检查 URL、Host、是否有查询参数以及是否为浏览器发起。宿主机之外的容器、虚拟机和远程客户端无法直接访问本机回环地址。
- 客户端协议测试流程为 `initialize`、`notifications/initialized`、`tools/list`、`tools/call`。请求头 `Accept` 需同时接受 `application/json` 和 `text/event-stream`。可用 `npm run test:desktop -- --dialogs --connections` 在 QA 版本中复测。参见 [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)。
