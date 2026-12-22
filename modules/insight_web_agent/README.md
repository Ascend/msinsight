# Insight Bot 欢迎页与入口

## RAG 文档引用（Package 5.1）

v5 消费端支持 Package 5.0/5.1。新包的 `documents.jsonl.sourceUrl` 必须与包内
remote、commit、sourcePath 一致；旧包仅在内存中派生受支持平台的链接。
`runtime-contract.json` 保留原 5.0 身份，`runtime-contract-v5.1.json` 独立绑定新包，
导入、加载和回退按版本选择，不重写旧安装记录。

`rag_retrieve` 输出协议为 1.1，sources 包含文档名、仓库路径、完整 commit、原文 URL
和调用级 citationId。Native 回答使用 `[[cite:citationId]]`，宿主校验后展示正文引用与
“文档来源”。只有实际使用的证据进入来源列表；未知 ID 不生成可信跳转。未绑定宿主会话的
外部 MCP 调用可复制 Tool 返回的 URL 生成普通 Markdown 链接，不自动获得宿主引用校验。

引用收据保存在 Host rootDir 下的 `.msinsight_citations/`，按会话摘要隔离，并把历史引用
绑定到确切回答文本。历史恢复读取已保存来源，不根据当前 active 知识包重新拼接链接。
离线、远端 404 或无权限不会改变已经成功完成的本地召回结果。

Host-managed ACP agents using shared HTTP MCP connections register citations via
one-use invocation receipts returned in MCP content. A terminal ACP tool update
provides the owning chat session; the connection or selected UI tab is never used
as an owner. Receipts expire after 60 seconds and are bounded to 128 pending calls.
Cancellation, message replacement, history replay and agent reset invalidate
attachment. Citation writes finish before successful answer finalization.

对于已经确认每个 ACP 会话独占 HTTP MCP 客户端的适配器，可在宿主的 `agent-servers.json`
中给对应 `agentServers[]` 启动项添加 `"mcpConnectionScope": "session"`。这不是自动探测：
仅支持 HTTP 或能透传请求头并不能证明连接独占。不要为跨会话复用连接的适配器启用此项。
确认归属后，Host 在检索开始时固定当前回答，直接登记来源，不依赖长结果预览里的回执。
未配置、共享或未知连接继续使用原有逐调用关联或回执路径；不能确认归属时保留未验证状态。

On the receipt-based path, adapters must preserve the receipt content block in their ACP tool results.
Serialized MCP envelopes and `execute` wrappers that preserve the envelope are
supported. The receipt is also mirrored into the result JSON (`_insightCitationReceipt`,
present in the tool's `outputSchema`) so clients that flatten a result into a single
payload—for example schema-validating ACP clients that keep only `structuredContent`—
can still be associated. The mirrored field is stripped from displayed output.
Projections that discard both the receipt block and the result payload remain
unverified; this change does not claim support for them. Do not replace this check
with a guessed active session or IDs copied from assistant text. Unbound external
MCP calls remain retrieval-only.

A later turn in the same session may cite evidence retrieved earlier in that session.
Answer finalization resolves such an ID from the session's own stored snapshot, so
the reused citation binds instead of showing as unverified. The check stays
session-scoped: only validated snapshots under the current session's directory
resolve, so fabricated IDs and IDs from another session still fail. Deleting a
session also removes its snapshot directory, so the store does not grow
indefinitely.

## 随包 Node.js 运行时

正式软件包携带固定版本的最小 Node.js 运行时，无需用户安装 Node.js。桌面端、JupyterLab 使用服务资源目录下的 `runtime/node.exe`（Windows）或 `runtime/node`（Linux/macOS），不修改系统 PATH。内置 Agent 通过 `process.execPath` 复用该运行时。运行时缺失或无法运行时报告启动失败，不回退到系统 Node；桌面 debug 构建在未携带运行时时仍可使用系统 Node。Windows 随包 RAG `.cmd` 同样只使用内置运行时；Linux/macOS 手动运行 RAG CLI 时应执行 `./runtime/node ./rag-cli.mjs <参数>`，不提供 shell 包装脚本。

源码开发中的 `pnpm server` 不受影响。单独执行 `pnpm server:build` 产生的开发产物不附带 Node.js，其 RAG `.cmd` 使用系统 Node；顶层产品构建在放入校验后的运行时后，将其替换为严格使用内置 Node 的正式包装脚本。

顶层 `build/build.py` 构建服务后，按照产品目标平台复制 Node 可执行文件、`LICENSE` 和版本来源信息 `runtime.json`；不携带 npm、npx 或开发头文件。现有模型和原生模块仍独立打包，外部 ACP Agent 也仍需单独安装。

版本及各平台发行包的 SHA-256 固定在 `build/node_runtime.py`。在线构建从 Node.js 官网下载并校验，默认缓存于 `.cache/node-runtime/`。可通过 `MSINSIGHT_NODE_ARCHIVE_DIR` 指定发行包缓存目录；离线构建须预先放入对应的官方发行包，文件名及校验值必须与代码一致，缺失或不匹配时构建失败。升级时应同步更新版本、校验值并验证各目标平台兼容性。

## 运行轨迹

在仓库根目录执行以下构建命令。构建前请备份需要保留的旧产物，顶层脚本会清理输出目录。

| 版本 | 构建命令 | 输出目录 | 运行轨迹 |
| --- | --- | --- | --- |
| 正式包 | `python build/build.py` | `out/` | 无入口、无轨迹采集和查询接口 |
| 开发调试包 | `python build/build.py --debug` | `out/debug/` | 会话工具栏直接显示独立的轨迹图标 |

`--debug` 同时选择 Web Agent 和 Host 的调试构建，桌面壳仍使用 Cargo release 构建。正式包不加载轨迹查看器，运行时传入参数或修改环境变量均无法启用。调试包仅用于内部开发。只构建模块时，在本目录分别运行 `npm run build:debug` 和 `npm run server:build:debug`。本地联调可在两个终端运行 `npm run start:debug` 和 `npm run server:debug`，普通 `npm start` 和 `npm run server` 默认关闭轨迹。

打开会话后点击“查看运行轨迹”，点击返回或按 Esc 回到对话。每轮独立归档，可切换轮次或导出已结束的轨迹。事件按序等宽排列，滚轮缩放、横拖框选，“全图”恢复当前筛选范围。搜索覆盖已采集正文。工具起止事件可互相跳转，耗时取 Host 观测时间差。“已完成”表示 Agent 报告调用结束，业务效果需要独立核验。

模型步骤编号为“尝试序号.步骤序号”。Native 报告消息组成和 SDK 返回的输入、输出 token 数。上下文占用是单次窗口读数，不累计为模型计费量。外部 Agent 仅展示其通过 ACP 上报的信息。

调试版 Host 仅在本机回环地址默认采集本轮输入、可见回答及工具参数、返回值。启动前设置 `$env:INSIGHT_TRACE_CONTENT='0'` 可仅记录元数据。正文可能含敏感信息，请在导出前检查。关闭采集不会清除旧数据。图片只计数，不记录隐藏项目资源或思考正文。每轮最多 512 个事件，正文合计最多 524288 个 UTF-16 单元，历史轮次只按 ID 关联。SQLite 归档每个会话最多保留 16 轮，全部会话合计最多 2048 轮。

调试版 `GET /api/sessions/traces?sessionId=...&agent=...` 列出轮次，增加 `traceId` 返回本轮 `msinsight.agent-run.v2` 轨迹，沿用 Host 鉴权。修改共享协议后，在仓库根目录执行 `node insighteval/scripts/sync-host-wire.ts --write` 同步 Host 副本。

## 工具栏

工具栏中的 Insight Bot 入口使用 Logo 展示名称，悬停时显示提示并旋转一圈。提示框指向图标中心，在窗口右侧向左展开。

## Agent 设置中的空白字符

在表单中粘贴内置 Agent 的 API 密钥或服务地址后，离开输入框时会自动去掉首尾空白。如果中间仍有空白字符，请按字段提示修改，再获取模型列表或保存。JSON 脚本模式在获取模型列表和保存时使用相同的规则。

外部 Agent 的环境变量名会去掉首尾空白，名称中间不能有空白，去掉空白后的名称也不能重复。环境变量值按原样保留。命令、参数和额外许可路径只去掉首尾空白，路径中间的空格会保留。

服务端在解密新提交的内置 Agent 密钥后、写入配置前执行校验。读取已有密钥用于获取模型列表或调用模型时，也会去掉首尾空白，无需重新输入密钥。

## 接口错误与语言

Agent 设置、会话、消息、权限和操作接口的错误提示跟随当前界面语言显示；切换中英文时，设置面板中已显示的后台错误也会更新，无需重复请求。

前端请求通过 `Accept-Language` 传递当前语言，Node 服务逐请求解析，未指定或不支持的语言回退到英文。中英文文案统一维护在 `src/i18n/apiErrors.json`；新增接口错误时应提供稳定的 `code`，配置校验明细还应携带字段和细分错误码。动态参数通过 `messageParams` 传递，不根据英文文本匹配翻译。

HTTP 状态码、错误码、`saved` 等业务字段保持不变。前端不拼接原始 `details`，避免直接显示未翻译的诊断信息；诊断数据仍保留在响应中供排查。未知错误使用当前语言的通用提示。

欢迎页使用动态点阵背景。点阵采用 demo 的 560 × 602px 画布，宽高分别不超过视口的 92%，以 Logo 和欢迎语整体居中。首次显示及新建对话时等待 200ms 后播放一次 1.5 秒的扩散波纹。鼠标附近的点会变亮、放大，移出后恢复。系统开启“减少动态效果”时展示静态点阵。

会话生成回复期间可以新建对话，原会话继续在后台执行。回复和排队消息保留在原会话中，可通过历史会话切回查看。首次发送尚未返回会话 ID 时也可以新建对话；取消操作会等待真实 ID 返回后发送到原会话。

## 实现与维护

- `src/components/WelcomePanel.tsx` 管理欢迎页布局及新建对话的重播标识。
- `src/components/WelcomeDots.tsx` 封装 Canvas、主题更新和组件卸载清理；`hitAreaRef` 指定响应鼠标的欢迎区，`replayKey` 变化时重播。
- `src/components/welcomeDotsEffect.ts` 管理点阵绘制、波纹、悬停、尺寸和可见性监听。点半径为 2px，中心间距为 10px，DPR 上限为 2；相关视觉参数集中在文件顶部。
- 动画直接更新 Canvas，静止后停止请求动画帧；隐藏或卸载时取消延迟任务和动画帧。主题切换只重绘，不重新生成点阵纹理。
- `src/hooks/useChatState.tsx` 为首次发送分配独立临时会话记录，收到真实 ID 后迁移对应队列、配置和提示；仅在该临时会话仍被选中时更新当前会话 ID。

## 高级会话导出 / Advanced session export

工具栏统一的导出图标打开二级菜单：“导出当前会话”保留单会话快捷操作，“导出历史会话”打开筛选与预览。历史筛选分为三个区域：已接入 ACP Agent 多选（默认全选，清空后不能查询）、更新时间范围、会话标题。时间支持近一天/近一周/近一个月（分别为滚动 1/7/30 × 24 小时），也可自由指定起止时间；自定义控件显示浏览器本地时区，提交为带时区的 ISO 时间。所有时间条件使用 `updatedAt`，包含起止两个端点。标题搜索不区分大小写，支持普通子串和有序非连续字符（`ds` 匹配 `deepseek`），空白分隔的多个词以 AND 组合；不搜索正文或隐藏上下文。预览遍历后端全部分页，可导出全部匹配或跨页勾选部分记录。

导出不会切换或中断当前聊天。正在生成的会话、能力不支持、读取失败、未知日期及容量限制会明确列出，可导出部分成功结果。修改筛选或快照过期后须重新查询。一个批量 JSON 文件包含 Agent 归属、会话 ID、归一化消息、逐会话 Markdown 和诊断；桌面保存至下载目录，浏览器/Jupyter 发起一次下载。原有单会话快捷导出不变。接口和数据格式见 [InsightAgentBridge](../../docs/zh/development_guide/design/InsightAgentBridge.md#462-高级批量导出)。

历史列表中可点击重命名图标编辑标题，Enter/保存提交，Escape/取消放弃。标题为 1–200 个字符，在当前 Host 的 `ACP_ROOT/session-titles.json` 按 `(agentId, sessionId)` 持久化；刷新、重启和 Agent 切换后仍有效，标题筛选及导出沿用新标题。保存失败不更新界面，自动生成的标题不会覆盖人工标题。改名是本应用的展示元数据，不假定第三方 ACP 支持改名，也不修改外部 Agent 原始会话或会话更新时间；不切换/重载对话。

**English:** The export icon opens a menu for the current conversation or historical conversations. History filters combine available ACP owners (all selected by default), an inclusive **updatedAt** range (rolling 1/7/30 days or custom local-zone endpoints serialized to ISO), and title-only, case-insensitive ordered-character matching (`ds` → `deepseek`; whitespace-separated tokens are ANDed). Body text is not searched. Preview scans every backend cursor page; export all snapshot matches or select across display pages without switching chat, Agent or drafts. Unsupported/busy histories and other omissions remain explicit. One uniquely named JSON retains ownership, normalized UI history and Markdown. History rows also offer persistent app-owned titles, scoped by owner/session under `ACP_ROOT/session-titles.json`, used in searches and exports; external ACP history is not rewritten. Requery after filter changes or snapshot expiry. This is not a lossless raw model-context backup.

## 验证

在 `modules/insight_web_agent` 目录运行：

```sh
pnpm run test --runTestsByPath src/test/components/welcomeDotsEffect.test.ts src/test/components/WelcomeDots.test.tsx src/test/components/WelcomePanel.test.tsx src/test/components/ChatPanel.test.tsx
pnpm run test --runTestsByPath src/test/hooks/useChatState.sessions.test.tsx
node --test server/test/services/sessionBatchExport.test.mjs server/test/services/sessionExportSource.test.mjs server/test/services/sessionRename.test.mjs server/test/native-agent/nativeSessionExport.test.mjs server/test/controllers/sessionBatchExportController.test.mjs
pnpm run test --no-cache --runTestsByPath src/test/components/SessionBatchExportDialog.test.tsx src/test/components/SessionSidebar.test.tsx src/test/components/SessionHistoryPopover.test.tsx src/test/api.sessionExport.test.ts src/test/api.sessionRename.test.ts src/test/sessionExportDownload.test.ts
node ../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --jsx react-jsx
```

Markdown/KaTeX 相关用例依赖 `craco.config.js` 中配置的 Jest resolver 与 `transformIgnorePatterns`，请统一通过 `pnpm run test`（内部执行 `craco test`）；`react-scripts test` 无法解析 pnpm 的 ESM 依赖，会报 `Cannot find module 'entities/decode'` 或 ESM 语法错误。

独立类型检查显式指定与 CRA 一致的 automatic JSX runtime：当前基础 `tsconfig.json` 的 `jsx: react` 与 `jsxImportSource` 组合会触发 TS5089；上述命令不改写源配置。构建或复用共享依赖时，缓存与构建输出应放在当前工作树，不能写入共享 `node_modules`。

手动检查深浅主题下的首次显示、新建对话、抽屉重新打开、鼠标经过与移出，以及窄窗口中的背景对齐和引导按钮点击。开启系统“减少动态效果”后确认波纹与悬停动画停止。

## Agent 可视化报告

用户可以要求 Agent「根据以上数据生成交互图表/HTML 报告」。`publish_report` 能力通过 Native Tool 和能力中心 MCP 提供，接收 `title`、可选的 `description` 和完整 `html`，返回 `artifactId`、`version` 等元数据。聊天显示报告卡片，生成完成后直接在主区域打开为与 Timeline 同级的标签页；点击历史报告卡片也直接打开主区域，不经过右侧预览。Agent 对话面板保持打开和原有宽度，可继续对话。

同一报告重复打开会复用已有标签，不同报告各自拥有标签。主区域支持版本切换；关闭当前报告标签返回之前的分析模块，关闭后台标签不影响当前页面，也不会删除报告。打开失败时在对话区域显示重试提示。独立运行聊天页面时，直接显示全宽报告，关闭报告后回到对话。标签页只保存当前界面状态，刷新应用后可从历史会话卡片重新打开。

打开标签时，主应用只接收经过校验的报告 ID、版本和标题，并自行构造可信查看器地址。查看器使用独立的 `view=report` 页面，不启动聊天会话或订阅 Agent 执行事件。报告 iframe 不注册为业务模块，也不接收工程数据广播。报告内容运行在隔离的内层 iframe 中。

新建报告时将 `artifactId`、`baseVersion` 设为 `null`。修改同一报告时，提交完整新 HTML，并传入先前的 `artifactId`、`baseVersion`。版本冲突会返回错误，不覆盖其他修改。报告保存在运行目录的 `.msinsight_artifacts/<artifactId>/` 中，每个版本为独立快照，历史消息保留引用。删除聊天不会删除报告文件，当前版本不提供自动清理。

预览由主页面通过带鉴权的 `/api/artifacts/<artifactId>?version=<version>` 获取 JSON，再使用 `srcDoc` 加载到 `sandbox="allow-scripts"` 的 iframe。不会直接把 HTML 作为同源页面提供，也不向 iframe 传递 token。CSP 限制外部脚本、图片、样式、网络接口、子框架和表单；主应用消息入口校验来源窗口。报告使用内联 CSS/JS、SVG/Canvas 和数据快照，第一版不提供 CDN 图表库或业务 API 桥接。单个 HTML 上限 512 KiB，标题上限 120 字符，描述上限 500 字符。

报告正文随应用切换明暗主题。切换时已打开的报告会保留筛选条件和滚动位置。标准表格和图注直接使用预览页样式；自定义图表可使用 `publish_report` 工具说明中的主题变量。历史报告中写死的颜色会保留。

### 导出可视化报告

在报告预览右上角选好版本，点击“导出”并选择格式。文件名包含报告标题、版本号和导出日期，例如 `通信分析_V2_20261221.md`。导出使用所选版本的初始内容，预览时临时修改的筛选、排序和滚动位置不会保存。

- **HTML** 生成可离线打开的单个文件。报告在隔离的 iframe 中运行，保留内嵌图表、筛选和排序，无法从文件跳转到工作区。
- **Markdown** 生成可编辑的 `.md` 文件，保留标题、正文、列表、表格和代码块。图表显示可用的文字说明和 HTML 查看提示。对于动态报告，导出优先使用页面首次加载完成时的内容。此后才生成的数据可能不会包含在文件中。

桌面端选择“导出为HTML报告”或“导出为Markdown报告”后，会打开系统的“另存为”窗口。首次默认打开下载目录，之后优先打开本次启动以来上次成功保存报告的目录。可以修改文件名、选择目录，覆盖已有文件时由系统确认。取消后不会保存文件。

保存成功后，预览页右上角会显示实际文件名。点击“打开所在文件夹”可在系统文件管理器中定位报告。如果文件管理器不支持选中文件，会打开报告所在的目录。通知会在 8 秒后关闭，鼠标悬停或键盘焦点位于通知内时暂停计时。

浏览器和 JupyterLab 通过浏览器下载，保存位置由浏览器设置决定。各端使用同一份前端生成的文件内容。桌面端由底座校验请求并写入用户在系统窗口选定的位置。导出无需再次调用 Agent。

### 从报告定位到工作区

在已加载集群通信数据的工作区中，可以这样提问。

> 请基于当前通信耗时分析中的慢卡建议生成报告。给每个异常算子提供“在通信图中高亮”和“在 Timeline 中定位”两个选项。

在已打开的内存快照中，可以试试以下问题。

> 请分析当前设备和快照窗口内存活时间最长的 5 个内存块，生成报告。点击块编号可查看生命周期，点击已核实的分配事件可查看内存池状态。

点击标记的内容后，在主应用中选择目标并核对命令、设备和参数。确认后应用按需切换页面和筛选条件。点击“返回报告”可回到原版本、滚动位置和筛选状态。内存图表异步加载，未确认选中时会提示核对。Timeline 入口会提示已发送定位请求。独立查看器仅支持阅读和报告内交互。

#### 发布带操作的版本

先调用 `msinsight` 的 `observe`，用返回的 `app.reportSourceId` 填写 `sourceId`。通过 `help` 和实际数据核实所有目标。以下为一份发布参数示意，使用时需替换来源和算子信息。

```json
{
  "artifactId": null,
  "baseVersion": null,
  "title": "慢卡分析",
  "sourceId": "<当前 app.reportSourceId>",
  "html": "<button data-insight-action=\"show locate\">Rank 7 · AllReduce_12</button>",
  "actions": [
    { "id": "show", "label": "在通信图中高亮", "command": "Communication.highlightSlowRank", "args": { "rankId": "7", "operatorName": "AllReduce_12", "scope": { "iterationId": "1", "baselineIterationId": null, "stage": "0", "pgName": "group-a", "groupIdHash": "123", "baselineGroupIdHash": null, "operatorName": "Total Op Info" } } },
    { "id": "locate", "label": "在 Timeline 中定位", "command": "Communication.locateInTimeline", "args": { "rankId": "7", "operatorName": "AllReduce_12", "scope": { "iterationId": "1", "baselineIterationId": null, "stage": "0", "pgName": "group-a", "groupIdHash": "123", "baselineGroupIdHash": null, "operatorName": "Total Op Info" } } }
  ]
}
```

- 每个版本重新声明完整的 `actions` 和 `sourceId`。每版最多 100 项，合计不超过 64 KiB。ID 由 1–64 个字母、数字、短横线或下划线组成。每个元素最多列出 8 个 ID，以空格分隔，用户每次选择执行一项。
- HTML 和 SVG 元素均可使用 `data-insight-action`。推荐原生按钮，其他元素补充 `role="button" tabindex="0"`。Canvas 图表可提供对应的明细按钮。正文通过独立端口传递 ID，查看器按当前版本解析，主应用校验来源、命令和参数并请求确认。
- 慢卡要求当前有效的慢卡建议，保留原始字符串形式的 rankId 和完整算子名。将同次 `observe` 返回的 `module.scope` 原样复制到每个通信操作的 `args.scope`，包括值为 `null` 的字段。范围内的 `operatorName` 表示页面筛选条件。若迭代、Stage、通信域或算子筛选条件已变化，请先恢复原范围再定位。缺少范围的旧报告仍可阅读，需重新发布才能定位。
- 内存操作参数示意见下表。切换设备或线程后，应用会等待相应函数列表就绪，并核对筛选结果。

| 目标命令 | args | context |
| --- | --- | --- |
| `MemScope.lifecycleGraph.selectBlock` | `{"blockId":123}` | `{"deviceId":"0"}` |
| `MemScope.context.selectThread` | `{"threadId":8}` | `{"deviceId":"0"}` |
| `MemScope.context.setFunctionFilter` | `{"functions":["forward"]}` | `{"deviceId":"0","threadId":8}` |
| `MemSnapshot.lifecycleGraph.selectBlock` | `{"blockId":123}` | `{"deviceId":"0","sliceIndex":2}` |
| `MemSnapshot.memoryPool.selectEvent` | `{"eventId":1024}` | `{"deviceId":"0"}` |
| `MemSnapshot.context.selectSlice` | `{"sliceIndex":2}` | `{"deviceId":"0"}` |
| 两个内存模块的 `context.selectDevice` | `{"deviceId":"0"}` | 省略 |
| 两个内存模块的 `bottomDrawer.selectTab` | `{"tab":"systemView"}` | `{"deviceId":"0"}` |

数据源标识仅在当前工作区加载期间有效。切换工程、重新加载数据或刷新应用后，历史报告仍可阅读，定位需要重新核实数据并发布新版本。示例数据和无法确认来源的数据应省略 `sourceId` 与 `actions`。例如：

> 使用示例数据生成一份流水线运行周报，包含执行次数、成功率、每日趋势图和失败明细；提供工作日/周末筛选，并明确标注示例数据。请调用 publish_report 展示页面。

相关验证：

```sh
node --test server/test/services/artifactService.test.mjs server/test/native-agent/capabilityTools.test.mjs
pnpm run test --watchAll=false --runInBand --testPathPattern='[Rr]eport'
pnpm --dir ../framework run test --watchAll=false --runInBand --testPathPattern='[Rr]eport|useSwitchModuleCommand'
```
