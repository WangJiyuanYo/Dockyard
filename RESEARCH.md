# Dockyard 功能调研

## 0.3 本地联调

2026 年 12 月 26 日补充查阅了三份官方资料。选取场景是后端和前端联调时，从查看占用到启动服务，再到验证接口。

| 产品与资料 | 参考功能 | Dockyard 的取舍 |
| --- | --- | --- |
| [Sysinternals TCPView](https://learn.microsoft.com/sysinternals/downloads/tcpview) | TCP 和 UDP 端点、所属进程、可调刷新频率 | 聚焦本机 TCP 监听与 UDP 绑定，关闭默认轮询。区分受管任务树与 IDE 等外部程序启动的单个服务，结束前核对归属并请求确认 |
| [Postman 变量](https://learning.postman.com/docs/use/send-requests/variables/variables) · [请求编辑](https://learning.postman.com/docs/use/send-requests/create-requests/request-basics/) | 按环境切换变量，保存可重复使用的请求，分别配置参数、请求头与正文 | 使用项目环境，按需发出单次请求。只保存模板，响应不入库，离页保留内存草稿 |
| [VS Code 复合任务](https://code.visualstudio.com/docs/debugtest/tasks) | `dependsOn`、`dependsOrder` 以及等待后台任务进入可用状态 | 从线性步骤开始。长驻任务用进程或本机监听判断就绪，一次性步骤等成功退出。保留统一授权和失败清理 |

## 0.2 工作流

2026 年 12 月 26 日查阅六款产品的官方文档及 DevToys 的开源仓库。选取功能时优先考虑每天反复出现的操作，要求能在本地完成、入口靠近当前任务，并且不会在后台读剪贴板、执行脚本或更改仓库。以下是文档调研和 Dockyard 自身的设计取舍，未做跨产品性能跑分。

| 产品与资料 | 适合借鉴的操作 | Dockyard 的处理 |
| --- | --- | --- |
| [VS Code 变更审阅](https://code.visualstudio.com/docs/sourcecontrol/staging-commits) · [历史对比](https://code.visualstudio.com/docs/sourcecontrol/history) | 分开审阅暂存前后内容，切换并排和行内布局，按文件追溯历史 | 已加入工作台。优先解决返回旧项目后快速核对改动的需求。暂缓提交、丢弃和分支操作 |
| [Warp Workflows](https://docs.warp.dev/knowledge-and-collaboration/warp-drive/workflows/) | 搜索已保存脚本，给参数设默认值，多处使用同一参数，动态枚举 | 已加入运行中心。可手动填值、检查预览，保留系统授权。暂缓通过额外 shell 命令计算选项 |
| [DevToys 智能识别](https://devtoys.app/doc/articles/extension-development/guidelines/UX/support-smart-detection.html) · [开源仓库](https://github.com/DevToys-app/DevToys) | 识别内容格式、推荐适配工具、将一个工具的输出送到另一个工具 | 已加入工具箱。只处理主动提交的文本，交给新标签处理，原标签供核对 |
| [Raycast Snippets](https://manual.raycast.com/snippets) · [动态占位符](https://manual.raycast.com/dynamic-placeholders) | 搜索、置顶、复制片段，在复用时替换上下文 | 已加入按项目隔离的片段库和交接模板。强调预览后复制，避免全系统键盘监听 |
| [IntelliJ IDEA 任务管理](https://www.jetbrains.com/help/idea/managing-tasks-and-context.html) · [工作上下文](https://www.jetbrains.com/zh-cn/help/idea/contexts.html) | 在同一项目里切换任务时恢复书签、断点、编辑器标签 | Dockyard 现有现场已能恢复笔记与关联位置。精确还原 IDE 内部状态需要插件协作，暂缓 |
| [Postman 变量](https://learning.postman.com/latest-v-12/docs/use/send-requests/variables/variables) · [凭证库](https://learning.postman.com/docs/use/postman-vault/use-vault-secrets) | 环境切换、变量作用范围和运行时凭证引用 | 继续使用已有项目环境及本地加密存储。片段仅可引用环境名称，禁止引用配置中的凭证值。暂缓 HTTP 集合与团队同步 |

## 建议先体验的三个场景

1. 调试接口时，按 `Ctrl 4`，点「智能识别」，粘贴 `eyJvayI6dHJ1ZX0=`，选 Base64 解码，再点「传递」送到 JSON 格式化。对比两个标签中的原始响应和解码结果。
2. 多个服务争用端口时，按 `Ctrl J`，在命令中写 `npm run dev -- --port {{port=8080}}`。保存后从命令面板再次选中，改端口并核对预览。只在信任该项目脚本后运行。
3. 临时切走前写下当前任务和下一步。返回后点工作台的变更文件，检查每一版内容。按 `Ctrl 6`，点「交接模板」并保存，复制生成的 Markdown。下次通过 `Ctrl K` 和 `:工作交接` 再次使用。
