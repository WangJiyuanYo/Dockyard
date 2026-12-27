# HTTP 调试器

按 `Ctrl+8` 打开「HTTP 调试」。从端口管理带入地址、从命令面板打开模板、切换环境、恢复草稿和保存都不会发送请求。点击「发送」或按 `Ctrl+Enter` 才会发起一次调用。

## 临时请求

未选择项目时，输入完整地址，例如 `http://127.0.0.1:8080/health`，即可调试。可以填写查询参数、请求头和正文，也可以从端口管理的 TCP 行点「HTTP」预填地址。此操作用全新的 GET 请求替换临时草稿，切页返回后仍保留新地址，不沿用之前的请求头和正文。

临时模式不读取项目变量、公共请求头或令牌，也不保存模板。切换功能页时，最近编辑的一份临时草稿只保留在内存中。打开项目、重载或退出后清空。要使用相对路径、环境配置和模板，请先选择项目。

## 同一个接口切换多个环境

1. 打开项目并选择 Local，点击「环境设置」，将 Base URL 设为本机服务地址，如 `http://127.0.0.1:8080/api`。按需添加 `X-Tenant` 等公共请求头并填入 Bearer Token，保存设置。
2. 输入 `/users/42`，填写请求名称，按 `Ctrl+S` 保存模板。按 `Ctrl+Enter` 会请求 `http://127.0.0.1:8080/api/users/42`。相对路径保留 Base URL 中的 `/api` 前缀。
3. 在标题栏切换到 Dev，单独保存该环境的地址和凭据。再次发送同一个模板，目标和凭据随当前环境变化。未配置的环境会阻止相对路径请求，绝对地址仍可独立使用。
4. 调试登录接口时取消「继承环境设置」，当前请求不再自动带上公共请求头及 Token，Base URL 仍可使用。单个字段需要覆盖时，在请求内填写同名头即可，大小写不影响匹配。自动生成的正文 `Content-Type` 也作为请求头发送。
5. 需要保留原请求时，点保存按钮旁的复制图标，改名后保存。按 `Ctrl+K` 搜索模板名称可直接打开。

### 凭据范围

- 每个项目的 Local、Dev、Test、Staging、Production 独立存储。公共头值和 Token 由 Windows 当前账户的 DPAPI 加密。再次编辑时只显示名称和保存状态，留空保留旧值，输入新值可替换。选择「忘记 Token」后保存才会删除令牌。清除配置保留请求模板。
- 只有协议、主机和有效端口都相同时，才会自动继承配置。路径前缀用于拼接地址，不能保护同一站点下的其他路径。换站点时须重新输入或移除已有凭据。请求头内手动写入的认证值、显式引用的环境变量仍由当前模板控制，发送前要核对完整目标。
- 公共 `Authorization` 和独立 Bearer Token 只能选一项。公共头按字面值保存。需要动态值时使用请求级变量。Base URL 不含查询串、片段、用户信息或变量。建议非本机接口使用 HTTPS。

## 编辑和保存

- 输入地址后可直接发送。填写名称并点击「保存」会在当前项目创建模板，编辑已有模板后保存会更新它。「新建」使用新的请求 ID。删除模板需要确认。
- 查询参数按行追加到地址已有的查询串，支持同名多值和空值。参数值按表单查询规则编码。取消勾选即可临时跳过一行。请求头名称不区分大小写，禁止重复以及手工覆盖 `Host`、`Content-Length`、`Transfer-Encoding`、`Proxy-*` 等传输层字段。
- 支持 `GET`、`HEAD`、`OPTIONS`、`POST`、`PUT`、`PATCH` 和 `DELETE`。`GET` 和 `HEAD` 不发送请求体。其他方法可选择无正文、文本或 JSON。需要时自动补 `Content-Type`，显式设置优先。
- 在「设置」中为当前项目及环境配置变量。地址、查询值、请求头值和正文支持 `${env.KEY}`、`${env:KEY}`、`{{env.KEY}}`。`${env.name}` 和 `${env}` 是当前环境名，`${project.name}` 和 `${project.id}` 来自当前项目。变量名为 `name` 时用 `${env:name}`。只展开一次，缺失变量会阻止发送。
- 例如地址可写 `${env.BASE_URL}/health`，请求头 `Authorization` 可写 `Bearer ${env.TOKEN}`。JSON 模板应先满足 JSON 语法，如 `{"message":"${env.MESSAGE}"}`。替换会对引号、反斜杠、换行等进行 JSON 转义。地址内 `?` 后的变量值会单独编码，路径部分请使用有效 URL 路径。

## 草稿和凭证

离开 HTTP 页或切换项目时，未保存的原始草稿按项目留在本次应用会话的内存中。普通返回会恢复最近编辑的草稿。命令面板按 ID 打开已保存版本，端口跳转优先预填新地址，先前的草稿仍可在下拉列表选择。页内新建或切换请求前会确认是否放弃当前修改。保存、确认放弃或删除会清理相应草稿。**退出或重新加载应用会丢失未保存草稿**，没有独立的退出确认。

保存时只通过 `editProject` 写入 `Project.requests` 中的模板字段。展开后的发送参数、响应、错误及耗时都不进入工作区或快照。应用会阻止保存常见明文认证头、令牌参数、凭证字段和部分已知密钥。停用的参数和请求头也会检查。自由文本中的敏感信息无法完全识别，请优先用环境变量，避免在名称、地址、正文中粘贴凭证。手工输入的明文也可能留在会话草稿中。

结果显示状态、耗时、字节数和响应头。格式化保留 JSON 原有数字字面量，无法解析或超过 512 KiB 时显示原文。正文按 UTF-8 文本处理，不执行 HTML，无效字节以 `�` 显示。常见敏感响应头已遮盖。疑似包含凭证的正文默认隐藏，需主动显示才能复制。「复制」只写入当前视图。切换项目、环境或请求、离开页面会清除响应并尝试取消在途请求，取消无法撤销服务端已执行的操作。

分享前请使用「脱敏预览当前视图」。预览会匹配已识别的请求凭据回显，包括 JSON 转义后的字面值。切换视图、修改筛选或隐藏正文会丢弃旧的预览请求。超出安全检查范围时禁用脱敏预览。普通复制仍会复制当前可见内容，请先人工复核。

## 排查请求

- 在可格式化的 JSON 正文中点击漏斗图标，输入 `$.items[*].id` 或 `$.data["user.name"]` 获取字段。复制仅针对当前视图。按 `Esc` 清除筛选，切回原始响应。筛选在本机执行，不会重复发送请求。
- 连接前报错时，先检查地址、所选环境、变量名和重复的请求头。网络错误会按可识别的原因给出 DNS、TLS、连接、读取或超时提示。点击取消无法撤销已送达服务器的操作。
- 服务器返回 4xx、5xx 时保留响应正文与响应头，在状态栏下给出处理建议。对于可读取的小型 JSON，尝试提取业务码、错误消息和追踪 ID。HTTP 200 但 `success` 或 `ok` 为 `false` 的响应也可能显示业务错误。
- 诊断不会展开隐藏正文。Rust 会遮盖已识别的认证信息回显，掩码无法恢复。服务端变换或编码后的秘密不保证可识别，复制、分享前请自行核对。

## 发送边界

Rust 端仅允许绝对 `http://` 和 `https://` 地址，拒绝 URL 用户信息、片段、反斜杠和控制字符。仅连接用户明确指定的目标，不提供扫描、定时发送或批量探测。使用系统原生 TLS 验证证书和主机名，禁用重定向、自动重试与代理，独立创建客户端。普通 HTTP 为明文传输。

`Production` 的所有请求，以及其他环境中的 `POST`、`PUT`、`PATCH`、`DELETE` 和带方法覆盖头的请求，都由 Rust 在联网前显示原生确认框。仅显示方法与目标站点，路径、查询、头及正文不会出现在确认框。拒绝或确认等待超过 120 秒均不发送。网络错误只返回固定错误码。

| 项目 | 限制 |
| --- | --- |
| 网络超时 | 默认 15 秒，可设 100–120000 ms，建连另限 10 秒 |
| 地址、查询行 | 16 KiB，最多 96 行额外参数 |
| 请求头、响应头 | 每侧最多 96 项及 64 KiB |
| 请求体、响应体 | 1 MiB、4 MiB。按流累计，超限停止读取 |
| 在途请求 | 每个编辑器 1 个，Rust 全局最多 4 个，重复发送 ID 会拒绝 |

## 接入与选择器

`src/http/index.tsx` 默认导出 `HttpClient({ project?, initialUrl?, requestId? })`。`requestId` 对应 `src/http/model.ts` 的 `SavedRequest.id`。临时请求传入 `projectId: null`，省略 `profileId`。每次发送另生成一次性 ID。Tauri 管理 `http_client::Requests::default()`，注册 `http_client::http_send` 和 `http_client::http_cancel`。前端调用 `invoke('http_send', { request })` 和 `invoke('http_cancel', { id })`。使用已有依赖，无需新增权限。

自动化使用 `page.getByTestId(...)`。表中 `N` 从 0 起，查询参数和请求头各自编号。

| 操作 | `data-testid` |
| --- | --- |
| 入口、环境 | `http-client`、`http-env` |
| 新建、选择、命名、保存、删除 | `http-new`、`http-saved`、`http-name`、`http-save`、`http-delete` |
| 方法、地址、超时、发送、取消 | `http-method`、`http-url`、`http-timeout`、`http-send`、`http-cancel` |
| 请求标签 | `http-tab-query`、`http-tab-headers`、`http-tab-body` |
| 查询参数 | `http-query-name-N`、`http-query-value-N`、`http-query-enabled-N`、`http-query-remove-N`、`http-query-add` |
| 请求头 | `http-header-name-N`、`http-header-value-N`、`http-header-enabled-N`、`http-header-remove-N`、`http-header-add` |
| 正文 | `http-body-none`、`http-body-text`、`http-body-json`、`http-body` |
| 响应、错误、指标 | `http-response`、`http-error`、`http-status`、`http-elapsed`、`http-size` |
| 视图、正文、复制 | `http-view-pretty`、`http-view-raw`、`http-view-headers`、`http-output`、`http-copy`、`http-reveal`、`http-hide` |

## 本机 GET 与专项验证

在项目根目录分别运行以下命令。Rust 的 `local_get_preserves_status_repeated_headers_and_text` 在 `127.0.0.1:0` 绑定临时端口，校验实际收到的 GET、重复查询值、自定义头，以及返回的状态、正文、重复响应头和凭证遮盖。其他用例覆盖拒绝确认、重定向、取消、超时和超限响应。

```sh
node node_modules/vitest/vitest.mjs run src/http
cargo test --release --locked --offline --manifest-path src-tauri/Cargo.toml http_client::
```

桌面集成可在已有 WebView2 `page`、空白测试项目和 `Local` 环境中使用以下片段。服务只在本机监听，断言手动发送前没有流量。共享套件的端口联动和 HTTP 用例位于 `scripts/development.mjs`。

```js
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'

const hits = []
const server = createServer((request, response) => {
  hits.push([request.method, request.url])
  response.writeHead(200, { 'Content-Type': 'application/json', 'X-Dockyard': 'loopback' })
  response.end('{"ok":true}')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  const field = name => page.getByTestId(`http-${name}`)
  await page.keyboard.press('Control+8')
  await field('method').selectOption('GET')
  await field('url').fill(`http://127.0.0.1:${server.address().port}/health`)
  await field('query-name-0').fill('env')
  await field('query-value-0').fill('${env.name}')
  assert.deepEqual(hits, [])
  await field('send').click()
  await field('status').filter({ hasText: '200 OK' }).waitFor()
  assert.deepEqual(hits, [['GET', '/health?env=Local']])
  await field('view-raw').click()
  assert.equal(await field('output').textContent(), '{"ok":true}')
  await field('view-headers').click()
  assert.match(await field('output').innerText(), /x-dockyard: loopback/i)
} finally {
  server.close()
}
```
