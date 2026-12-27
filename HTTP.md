# HTTP 调试器

选择项目，打开「HTTP 调试」（`Ctrl+8`）。从端口管理带入地址、从命令面板打开模板、切换环境、恢复草稿和保存都不会发送请求。只有激活「发送」才会发起一次调用。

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

`src/http/index.tsx` 默认导出 `HttpClient({ project, initialUrl?, requestId? })`。`requestId` 对应 `src/http/model.ts` 的 `SavedRequest.id`。每次发送另生成一次性 ID。Tauri 管理 `http_client::Requests::default()`，注册 `http_client::http_send` 和 `http_client::http_cancel`。前端调用 `invoke('http_send', { request })` 和 `invoke('http_cancel', { id })`。使用已有依赖，无需新增权限。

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
