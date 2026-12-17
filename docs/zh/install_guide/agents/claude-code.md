# 接入 Claude Code

MindStudio Insight 通过 Agent Client Protocol（ACP）接入第三方 Agent。本文介绍如何安装和配置 Claude Code 及其 ACP 适配器，并在 Insight 中验证是否接入成功。

> **仅通过自动扫描接入。** Insight 使用 `claude-agent-acp` 发现 Claude Code。接入时，你和助手都不能新增、修改或删除 Insight 中的 Agent 定义，也不能通过配置文件、界面或接口绕过扫描。如有冲突，请保留原配置并说明原因。

Insight 通过 `claude-agent-acp` 调用 Claude Code。适配器使用的程序可能与终端里的 `claude` 不同。先核对两者的版本，再判断是否需要安装或登录。

| 项目 | 说明 |
| --- | --- |
| 适用产品 | MindStudio Insight（带 Agent 面板） |
| 操作系统 | Windows、macOS、Linux |
| 终端命令 | `claude`（`@anthropic-ai/claude-code`） |
| ACP 接入方式 | 独立适配器 `@agentclientprotocol/claude-agent-acp` |
| 默认扫描命令 | `claude-agent-acp`（标准输入输出） |

## 1. 快速开始

**使用 AI 助手安装（推荐）**：把下面的指令发给能在目标环境中执行终端命令的助手，无需克隆仓库或安装 Skill。

助手只补齐缺失的组件，保留现有配置和模型。若链接打不开或证书校验失败，请将完整的 Markdown 文件作为附件发给助手。登录、刷新列表和验证会话由你完成。

```text
请参考 https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/zh/install_guide/agents/claude-code.md 为 Claude Code 安装并验证独立 CLI 和 ACP 适配器。
```

### 推荐执行顺序

按运行 Insight 服务的操作系统选择章节：**Windows（检查 2.1，安装 3.2）、macOS（检查 2.2，安装 3.3）、Linux（检查 2.3，安装 3.4）**。执行通用步骤和所选平台的步骤即可。请跳过其他平台的检查、审批、安装和排障。

1. **检查两个入口**（第 2 节）：分别检查独立 CLI `claude` 和 ACP 适配器 `claude-agent-acp`。两项都正常才可跳过安装。
2. **补齐两个组件**（第 3 节）：按当前平台的说明，先安装独立 CLI，再安装 ACP 适配器。跳过已可用的组件，最后按第 3.5 节分别验证。
3. **检查登录**（第 4 节）：先确认 `claude-agent-acp` 实际调用的 Claude Code 已获授权。独立 `claude` 的登录状态单独记录，不要求两边同时登录。
4. **验证接入**（第 5 节）：请刷新列表，按附录 B 核对本轮探测日志，再确认实际选中的条目并测试新会话。助手提供操作步骤和测试消息，等待你的反馈。

正常安装直接使用 npm 包或官方发行包，无需事先测试镜像、逐个探测 CDN 地址、分析安装脚本或单独验证 ACP 握手。出现错误时再按第 6 节排查。

## 2. 检查安装环境

请在运行 Insight Agent 服务的系统和账户下检查。使用 WSL、容器、JupyterLab 或远程部署时，服务和助手可能不在同一环境。助手若无法确定目标环境，应先询问用户。

完成当前平台的检查后，直接转到第 2.4 节。若安装了多个版本，请用各自的绝对路径核对。已完成的检查无需重复。

### 2.1 Windows

在 PowerShell 中运行 `where.exe claude` 和 `where.exe claude-agent-acp`。如需确认桌面端能否找到该命令，找到入口后再运行 `cmd.exe /c claude-agent-acp --version`。Windows 原生服务需要 Windows 版程序。

### 2.2 macOS

在 Zsh 或 Bash 中运行 `type -a claude` 和 `type -a claude-agent-acp`。

选择安装包或排查架构问题时，运行 `sw_vers -productVersion` 和 `uname -m`。如果架构显示为 `x86_64`，再运行 `/usr/sbin/sysctl -n sysctl.proc_translated 2>/dev/null`。返回 `1` 表示终端正在通过 Rosetta 转译运行，此时不能仅凭架构输出选择 Intel 包。请在“关于本机”中确认芯片类型：Apple 芯片优先选 ARM64，Intel 选 x64。

独立发行包选 `darwin-arm64` 或 `darwin-x64`，保持 `claude-agent-acp` 和 `claude` 在同一目录。

### 2.3 Linux

在 Bash 或 Zsh 中运行 `type -a claude` 和 `type -a claude-agent-acp`。选择安装包时，用 `uname -m` 确认架构。如果发行包区分 glibc 和 musl，再用 `ldd --version` 核对。

### 2.4 通用：检查默认入口

分别运行 `claude --version` 和 `claude-agent-acp --version`。若文件已存在但命令找不到，先按附录 A 检查 PATH，避免重复安装。

| 可用入口 | 下一步 |
| --- | --- |
| 两者都没有 | 按第 3 节依次安装独立 CLI 和 ACP 适配器 |
| 只有 `claude` | 保留独立 CLI，补装 ACP 适配器 |
| 只有 `claude-agent-acp` | 保留适配器，补齐可直接运行的 `claude` 命令 |
| 两者都有 | 核对适配器实际调用的 CLI，检查通过后进入第 4 节 |

若适配器支持 `--cli` 转发，运行 `claude-agent-acp --cli --version` 检查配套 CLI 的版本。若不支持，请按当前发行说明检查配套程序。

如果转发失败，使用独立包时请检查同目录下的 Claude Code；使用 npm 版时请检查 SDK 的平台依赖。

如果设置了 `CLAUDE_CODE_EXECUTABLE`，请确认它指向可执行文件的绝对路径，且不含参数。再将该程序的版本与[适配器 README](https://github.com/agentclientprotocol/claude-agent-acp#readme) 中 `CLAUDE_CODE_EXECUTABLE` 的最低要求对照，以已安装适配器对应的发行标签为准。

如果外部 CLI 版本过旧，ACP 握手可能成功，但携带 MCP 服务或自定义设置的会话可能无法启动。默认优先使用适配器配套的 CLI。

若两个入口版本不同但都兼容，无需强行统一。若发现外部路径失效或版本不兼容，报告具体原因并暂停，不自行修改 `CLAUDE_CODE_EXECUTABLE`、`CLAUDE_CONFIG_DIR` 或替换全局 CLI。

## 3. 安装 Claude Code CLI 和 ACP 适配器

### 3.1 通用安装流程

默认安装独立 CLI `@anthropic-ai/claude-code` 和 ACP 适配器 `@agentclientprotocol/claude-agent-acp`。若使用官方独立发行包，保留同目录的配套 CLI；当该包已同时提供可直接运行的 `claude` 和 `claude-agent-acp` 时，无需再装第二份。参见 [Claude Code 系统要求](https://code.claude.com/docs/en/setup)。

1. 若上次安装中断，先按第 2.4 节确认哪些组件已可用。按系统选择第 3.2 节（Windows）、第 3.3 节（macOS）或第 3.4 节（Linux），安装后直接转到第 3.5 节。
2. 每个缺失的组件只需用一种方式安装最新稳定版。优先使用 npm，按需检查[CLI 包要求](https://registry.npmjs.org/@anthropic-ai/claude-code/latest)、[适配器包要求](https://registry.npmjs.org/@agentclientprotocol/claude-agent-acp/latest)，确认全局目录可写、当前平台的可选依赖可用。Insight 自带的 Node.js 仅供内部服务使用。通过 npm 安装的适配器还需要在服务环境中找到兼容的 `node`。
3. 若 npm 不可用，按当前平台的备用方式安装。使用官方发行包时，将它解压到新建的用户目录。目标机离线时，可从联网机器传入完整归档。安装失败时，先按第 6 节排查，再决定是否重试。

### 3.2 Windows

在 PowerShell 中运行 `node --version`、`npm.cmd --version` 和 `npm.cmd prefix -g`，核对工具链及安装目录。

#### 第一步：独立 CLI

```powershell
npm.cmd install -g "@anthropic-ai/claude-code@latest" --fetch-timeout=120000 --fetch-retries=0
```

**备用方式**：已安装 WinGet 时，可用 `winget install Anthropic.ClaudeCode`。参见[官方安装指南](https://code.claude.com/docs/en/setup)。

#### 第二步：ACP 适配器

```powershell
npm.cmd install -g "@agentclientprotocol/claude-agent-acp@latest" --fetch-timeout=120000 --fetch-retries=0
```

**备用方式**：查看[适配器最新发行页](https://github.com/agentclientprotocol/claude-agent-acp/releases/latest)。选择 windows-x64 或 windows-arm64 ZIP，确认包含 `claude-agent-acp.exe` 和 `claude.exe`。

### 3.3 macOS

使用 npm 时，先用 `node --version`、`npm --version` 和 `npm prefix -g` 核对当前工具链和安装目录。若使用 Rosetta 或装有多套 Node.js，再用 `node -p "process.arch"` 核对实际架构。

如果只有 AI 沙箱限制了目录写入，助手应在写入前通过工具申请一次性安装权限。申请时，请按实际情况填写安装命令、目标目录和 PATH 变更。例如：

> 是否允许本次补齐 Claude Code 独立 CLI 和 ACP 适配器？安装命令：〈实际命令〉。写入目录：〈实际安装路径〉。PATH 变更：〈涉及的启动文件和新增目录，或无〉。

获批后，助手只执行本次申请的操作。若你未批准或工具不支持单次审批，请自行在终端安装，再由助手按第 2 节复查。若账户本身无写权限，优先使用可写的用户目录或官方独立包（如有）。若系统仍拦截安装或权限不足，按第 6 节排查。

#### 第一步：独立 CLI

```bash
npm install -g @anthropic-ai/claude-code@latest --fetch-timeout=120000 --fetch-retries=0
```

**备用方式**：已安装 Homebrew 时，可用 `brew install --cask claude-code`。也可在新建空目录执行 `curl -fsSL https://claude.ai/install.sh -o install.sh`，下载成功后执行 `bash ./install.sh`。

#### 第二步：ACP 适配器

```bash
npm install -g @agentclientprotocol/claude-agent-acp@latest --fetch-timeout=120000 --fetch-retries=0
```

**备用方式**：查看[适配器最新发行页](https://github.com/agentclientprotocol/claude-agent-acp/releases/latest)。选择 darwin-arm64 或 darwin-x64，检查 `claude-agent-acp` 和 `claude` 的执行权限。

### 3.4 Linux

用 `node --version`、`npm --version` 和 `npm prefix -g` 核对工具链及安装目录。

#### 第一步：独立 CLI

```bash
npm install -g @anthropic-ai/claude-code@latest --fetch-timeout=120000 --fetch-retries=0
```

**备用方式**：在新建空目录执行 `curl -fsSL https://claude.ai/install.sh -o install.sh`，下载成功后执行 `bash ./install.sh`。参见[官方安装指南](https://code.claude.com/docs/en/setup)。

#### 第二步：ACP 适配器

```bash
npm install -g @agentclientprotocol/claude-agent-acp@latest --fetch-timeout=120000 --fetch-retries=0
```

**备用方式**：查看[适配器最新发行页](https://github.com/agentclientprotocol/claude-agent-acp/releases/latest)。按架构和 libc 选择 glibc 或 musl 包；Alpine 还需检查 `libgcc`、`libstdc++`。

### 3.5 通用：验证安装结果

在安装目录之外分别运行：

```text
claude --version
claude-agent-acp --version
```

若适配器支持转发，再用 `claude-agent-acp --cli --version` 核对配套 CLI。两条命令都能运行，且适配器能调用配套 CLI，就可以进入第 4 节。

找不到命令时，参见附录 A；平台依赖缺失或启动失败时，参见第 6 节。如果只装好一项，请报告“部分完成”，并指出缺少的组件。

## 4. 登录与认证

独立 CLI 和 ACP 适配器都必须能运行。能否进入第 5 节，取决于 `claude-agent-acp` 实际调用的 Claude Code 是否已获授权。

**先检查 Insight 使用的入口**：在与 Insight 服务相同的账户和配置环境中，如果适配器支持 `--cli` 转发，运行 `claude-agent-acp --cli auth status --text`。已有有效授权时无需重复登录。若未登录或授权失效，请你执行以下命令，在浏览器中授权后再次查询状态。企业账号按组织流程认证。

```text
claude-agent-acp --cli auth login
```

如果适配器不支持转发，按第 2 节确认它实际调用的程序，包括 `CLAUDE_CODE_EXECUTABLE` 指定的文件。用该程序的绝对路径替换 `claude auth status --text` 和 `claude auth login` 中的 `claude`，并核对系统账户和 `CLAUDE_CONFIG_DIR`。参见[官方认证说明](https://code.claude.com/docs/en/authentication)。

**单独记录终端状态**：用 `claude auth status --text` 查看独立 CLI 的登录状态。即使显示未登录，只要适配器实际入口已授权，就继续面板验证。若你还需要在终端登录，可自行运行 `claude auth login`。反过来，独立 CLI 已登录也不能证明另一套认证环境已获授权。

**何时暂停**：若实际入口未授权、授权失效或返回 `Authentication required`，助手暂停面板验证，等你完成认证。若无法确定实际入口的授权状态，只读核对一次程序、账户和配置环境；仍不明确时报告“授权未确认”，请你核实。若你暂不为实际入口授权，报告“部分完成：等待认证”，下次从本节继续，无需重装或反复创建会话。

## 5. 由你在 MindStudio Insight 中使用和验证

独立 CLI 和适配器均可执行，且适配器实际入口已获授权后，助手会把下面的操作提示和测试消息发给你。请你在面板中完成验证，助手等待你的反馈。

> 请在 Insight 侧栏刷新 Agent 列表，按附录 B 核对本次 **Claude Code** 的探测结果。确认是 `available` 且选中了对应的默认条目后，再新建会话并发送下方测试消息。请反馈探测状态、选中的条目和实际回复；无法确认来源时请说明原因，不要添加自定义 Agent。
>
> **环境变量生效说明**：先刷新 Agent 列表。若本轮已探测到目标，无需重启。若仍找不到，按附录 A 核对运行中服务的 `PATH`。只有确认服务仍用旧环境、更新后的环境已能解析默认命令时，才请你保存工作，完全退出桌面版 Insight，从新环境手动启动后再刷新。

Insight 可能会记住你选中的 Agent。切换前请记下原选项，验证后可切回。

1. 等当前消息和权限请求处理完，在侧栏 Agent 菜单点击**刷新**，记下时间，等刷新完成。
2. 按附录 B 查看当前实例本轮 `ACP agent refresh probe` 日志。只有目标 `claude-code` 的命令和参数匹配、`status` 为 `available`，才说明默认命令通过了本次探测。界面提示“该 Agent 已由系统自动识别”不能代替日志。若缺少本轮记录或状态为 `skipped_configured`，请报告“自动扫描未确认”并暂停；其他失败状态按附录 B 排查。
3. 在 Agent 设置中查看 **Claude Code**，排除同名自定义项。若条目缺失、置灰或来源不明，请保留原配置，报告“自动扫描未确认”并按第 6 节排查。否则，在侧栏选中默认条目，确认当前 Agent 为 **Claude Code**。
4. 新建会话，发送以下测试消息：

```text
只回复 MSINSIGHT_CLAUDE_CODE_OK，不要调用任何工具。
```

收到 `MSINSIGHT_CLAUDE_CODE_OK` 只说明当前会话能正常回复。只有独立 CLI 和 ACP 适配器均可用、本轮目标探测通过、选中对应的默认条目、新会话回复正确且 Agent 定义未改动，才算接入成功。错误信息只需反馈脱敏摘要。

## 6. 常见问题

### 企业镜像缺少平台依赖怎么办？

独立 CLI 通过 `postinstall` 将平台可选依赖中的原生程序安装到命令入口。npm 安装结束但命令不可用时，可分别运行 `npm config get omit` 和 `npm config get ignore-scripts`（Windows 用 `npm.cmd`）。

| 异常位置 | 重点检查 | 如何处理 |
| --- | --- | --- |
| 独立 `claude --version` 失败 | 独立 CLI 的平台依赖及 `postinstall` | 请管理员检查 `@anthropic-ai/claude-code-*` 平台包或使用官方原生安装方式 |
| 适配器能显示版本，但支持的 `--cli --version` 转发失败 | 先排除外部 CLI 覆盖，再查 SDK 平台依赖 | 请管理员核对镜像中的 `@anthropic-ai/claude-agent-sdk-*` 平台包；不重装全局 `claude` |
| 目标机离线且缺适配器 | 第 3 节对应平台的适配器独立包 | 从联网机器传输完整归档，核验后一起解压适配器和本体，不只复制一个文件 |

### npm 下载受阻时

第 3 节的安装命令通过 `--fetch-timeout=120000` 将单次 HTTP 请求的超时时间设为 120 秒，并通过 `--fetch-retries=0` 关闭 npm 的自动重试。这个时限不适用于整个安装过程，也不影响安装脚本自行发起的下载。

在 Windows PowerShell 中，请将下列命令中的 `npm` 换成 `npm.cmd`。

1. **定位错误**：遇到 `ENOTFOUND` 或 `EAI_AGAIN`，先检查域名和 DNS；遇到 `ETIMEDOUT` 或 `ECONNRESET`，先检查网络和代理是否可用。HTTP 407 需检查代理认证，401/403 需检查软件源访问权限。TLS 报错时检查证书链。若只缺平台包，请核对镜像和可选依赖。
2. **检查缓存**：运行 `npm cache ls @agentclientprotocol/claude-agent-acp`；若安装独立 CLI，改用 `npm cache ls @anthropic-ai/claude-code`。缓存中有这个包，不代表依赖齐全，也不代表它是最新发行版。请保留缓存，npm 会复用其中的有效内容。
3. **重试下载**：先确认上次安装已结束，组件仍然缺失。可以等网络恢复后重试，也可以在本次安装命令末尾加上 `--registry=<镜像地址>` 使用备用镜像。将占位符替换为实际地址。若缓存对应最新稳定版，可加 `--prefer-offline` 优先复用缓存，缺失内容仍需联网。上述参数只影响本次命令。
4. **改用发行包**：若 npm 仍不可用，按第 3 节对应平台的说明选择原生 CLI 或适配器独立包。目标机离线时，可以从联网机器传入与目标平台匹配的完整发行包。

### 为什么命令行已登录，面板仍要求授权？

适配器可能调用随包的 Claude Code。请按第 2 节核实实际程序，再检查该程序对应账户的登录状态。

若失败发生在 ACP 初始化阶段，核对是否强制设置了 `CLAUDE_AGENT_ACP_PROTOCOL=v2`，与 Insight 使用的 v1 不兼容。

### macOS：终端能运行命令，Insight 却无法启动 Agent 怎么办？

| 现象 | 下一步 |
| --- | --- |
| `command not found` 或 `not_found` | 按附录 A 比较终端和登录 Shell 中的 `claude-agent-acp`、`node` 路径，先排除别名、版本管理器和旧路径 |
| `Bad CPU type in executable` | 用 `file -L` 检查实际二进制文件的架构，对照第 2 节核对 Apple 芯片、Intel 和 Rosetta |
| `Permission denied` 或 `Operation not permitted` | 用 `ls -l` 检查文件执行权限及链接目标，核对父目录访问权限。仅助手沙箱受限时才按第 3 节申请权限 |
| 提示无法验证开发者或应用被阻止 | 核对官方发行来源，按 [Apple 的 Gatekeeper 说明](https://support.apple.com/zh-cn/102445)由本人处理系统提示。助手的安装审批不能替代系统授权 |

### 刷新后仍找不到目标怎么办？

按附录 A 检查 Insight 服务所在环境能否直接解析 `claude-agent-acp`。新终端和正在运行的服务可能使用不同的 PATH。修复后，请刷新 Agent 列表。如果仍找不到目标，按附录 B 核对扫描结果，说明问题出在哪一步。

### 已有同名条目或扫描被跳过怎么办？

同名自定义项可能遮蔽默认项。即使名称不同，只要命令和参数相同，Insight 也可能跳过探测，同时仍显示默认项可用。请保留原条目，不要复制、改名或删除。即使能对话，若本轮日志为 `skipped_configured` 或无法核实所选条目，请报告“自动扫描未确认”并说明冲突原因。

### 能选中但无法对话怎么办？

请根据以下错误排查，不要反复重装或切换供应商。

| 现象 | 如何处理 |
| --- | --- |
| 适配器实际入口未登录、授权失效或返回 `Authentication required` | 暂停并回到第 4 节，由本人完成认证后再继续 |
| 已登录但无模型权限、模型不可用 | 由本人核对当前账号、组织和模型授权；需要开通时联系管理员，不自动换模型或账号 |
| 额度耗尽或请求限流 | 停止发送消息。额度不足请本人核实配额；限流则按服务提示等待，不自动重试或付费 |
| 网络超时或代理拒绝连接 | 检查服务所在环境的模型地址、网络连通性和代理配置 |
| “Agent 正忙，请等待当前消息或权限请求处理完成。”（`agent_busy`） | 等当前请求结束后再刷新 |
| ACP 初始化超时 | 按附录 B 排查启动问题 |

如果仍无法判断原因，助手应说明已完成哪些步骤，提供脱敏后的错误摘要，等你确认下一步。

## 7. 卸载与恢复

取消登录后，可以保留已安装的组件，下次从第 4 节继续。若要回退，只还原本次安装改动的用户环境，然后重新验证原有会话。

独立包只撤销新增文件，原生 CLI 按原安装渠道卸载。通过 npm 全新安装时，按需撤销适配器 `npm uninstall -g @agentclientprotocol/claude-agent-acp` 或独立 CLI `npm uninstall -g @anthropic-ai/claude-code`（Windows 用 `npm.cmd`）。若 `CLAUDE_CODE_EXECUTABLE` 仍引用该 CLI，先保留它。不要删除已有登录。

## 附录 A：检查与修复 PATH

对 `claude` 和 `claude-agent-acp` 分别执行以下检查。自动扫描要求 `claude-agent-acp` 可直接运行，仅有独立 CLI 不够。

| 终端 | 环境检查 | 查找所有入口 |
| --- | --- | --- |
| Windows PowerShell | `[Environment]::OSVersion.Version`、`[Runtime.InteropServices.RuntimeInformation]::OSArchitecture` | `where.exe claude-agent-acp`、`where.exe claude`，用 `Get-Command claude-agent-acp -All` 比较别名和脚本 |
| macOS（Zsh / Bash） | `sw_vers -productVersion`、`uname -m` | `type -a claude-agent-acp`、`type -a claude` |
| Linux（Bash / Zsh） | `uname -sm`、`cat /etc/os-release` | `type -a claude-agent-acp`、`type -a claude` |

终端和桌面应用可能找到不同的文件。如果安装了多个版本，请用绝对路径逐一核对。Windows 优先检查 .cmd 或 .exe 文件；只写命令名时，Insight 通过 cmd.exe /c 解析命令。macOS/Linux 直接启动文件，不展开别名或波浪号。

如果通过 npm 安装，Windows 请检查 `npm.cmd prefix -g` 返回的目录，macOS/Linux 请检查 `npm prefix -g` 返回目录下的 `bin`。确认命令对应的文件存在。如果启动脚本依赖 Node.js，还要确认服务能找到 `node`。使用独立包时，检查可执行文件所在的目录。

1. **核对实际路径**：在安装目录之外的空目录中，Windows 用 `where.exe claude-agent-acp` 和 `cmd.exe /c claude-agent-acp --version`，macOS/Linux 用 `type -a claude-agent-acp` 和 `claude-agent-acp --version`。如果找到的路径和版本符合预期，就不必修改 PATH。若优先找到旧版本，请检查各安装目录在 PATH 中的顺序。
2. **补齐缺失目录**：先在临时子进程中把可执行文件所在目录追加到 PATH 末尾，再重复第 1 步。验证通过后，按下一步将缺失的目录加入用户 PATH，保留原有顺序。若仍失败，请检查依赖和文件权限。
3. **保存 PATH 变更**：
   - Windows：检查用户和系统 PATH，按分号分项比较，忽略大小写和末尾分隔符。仅在两者都缺失时，通过用户环境变量设置向用户 Path 追加一项。保留原变量引用，不将进程的 `$env:Path` 整体写回，不修改系统 Path。
   - macOS：先按本附录下方步骤核对登录 Shell。若确实缺少目录，在实际加载的用户启动文件中补齐一次，避免多处重复写入。
   - Linux：从 Shell 启动时，按冒号分项去重后更新用户启动文件；桌面、服务或容器不读取该文件时，核对实际启动环境。
4. **复查**：在更新后的环境中新开终端，重复第 1 步。如果仍找不到预期命令，请核对终端和 Insight 服务是否使用同一账户。命令可用后，按第 4、5 节完成认证并刷新列表。如需回退，只撤销本次新增的 PATH 项或启动文件中的语句。

### 刷新还是重启？

刷新会让 Agent 服务重新探测，但不会重新加载用户的 PATH。先看本轮探测结果，再决定是否需要核对服务环境。

- **本轮探测为 `available`**：无需重启。按第 5 节确认所选条目和实际回复。
- **服务 PATH 已包含安装目录**：通常只需刷新。若仍报 `not_found`，按本附录检查默认命令 `claude-agent-acp` 的实际路径、同名文件优先级、执行权限和依赖。目录存在不代表命令一定可用。
- **服务 PATH 缺少安装目录**：若新终端也找不到命令，先修复持久化 PATH。若确认服务仍用旧环境，而更新后的环境能直接运行目标命令，按第 5 节由用户手动重启桌面版并刷新。远程、容器或 JupyterLab 部署请核对服务端环境，重新打开浏览器不会改变服务的 PATH。
- **服务环境无法确认或探测返回其他状态**：按附录 B 核对本轮日志。超时、协议错误和 `skipped_configured` 分别排查，不默认建议重启。

排查时，先按附录 B 确认当前实例的 Agent 服务 PID。仅核对该进程的 PATH，按目录逐项比较顺序，不按空格切分，也不要输出或粘贴完整环境。

- Linux：有读取权限时，将下方示例中的 PID 换成实际值，只筛选进程启动时的 PATH。进程启动后发生的变化可能不会反映在这里。
- macOS：使用能单独查看 PATH 的本机进程诊断工具核对。下方登录 Shell 检查只能模拟启动环境，不能证明运行中的服务已继承相同的 PATH。

```bash
# 仅限 Linux，先将 12345 替换为已核实的 Agent 服务 PID
pid=12345
grep -az '^PATH=' "/proc/$pid/environ" | tr '\000' '\n'
```

### macOS：只在终端和面板结果不一致时检查登录 Shell

桌面版 Insight 启动时会通过交互式登录 Shell 加载环境变量，最多等待 10 秒。先在当前终端执行 `command -v claude-agent-acp`，再用以下命令近似模拟 Insight 的启动环境。示例适用于 Zsh 和 Bash，使用外部命令查找程序，排除仅在交互终端生效的别名。

```bash
/usr/bin/env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" \
  PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL="${SHELL:-/bin/zsh}" \
  "${SHELL:-/bin/zsh}" -lic 'cd "$HOME" && /usr/bin/which -a claude-agent-acp node'
```

Homebrew 在 Apple 芯片上的默认安装前缀是 `/opt/homebrew`，在 Intel 芯片上是 `/usr/local`，实际以 `brew --prefix` 为准。npm 全局安装的命令通常位于 `$(npm prefix -g)/bin`。独立包不依赖系统 Node.js 时，只需核对目标命令。如果使用 nvm，请确认登录 Shell 加载了 nvm，并选中了安装该包时使用的 Node 版本。不要直接把其他架构或旧版本的目录加入 PATH。

如果登录 Shell 找不到命令，请检查 Zsh 的 `~/.zprofile`、`~/.zshrc` 或 Bash 实际加载的登录文件。备份后仅在一个生效的文件中补齐缺失目录。若两边都能找到命令，但最先找到的路径不同，请先核对版本和 PATH 顺序，避免重复安装。仅在当前终端执行 `export PATH=...` 不会改变正在运行的 Insight 的环境。

如果 Shell 启动卡住或耗时超过 10 秒，请检查启动文件中是否有等待输入的提示、网络请求或耗时的初始化操作。加载超时后，桌面版会沿用原进程环境。修复后，请按第 5、6 节自行刷新并验证。

JupyterLab 插件会缓存登录 Shell 的环境。请检查服务端环境，而非运行浏览器的 Mac。

## 附录 B：自动扫描与 ACP 诊断

### 无法使用图形界面时，怎样找到日志？

macOS 和 Linux 桌面版默认将日志写到运行账户的 `~/.mindstudio_insight/`。JupyterLab 要在服务端、以运行服务的账户查找。若启动时指定了 `--path`，以该目录为准。`--port` 是 Agent 服务端口，不是浏览器或 Profiler 服务的端口。

在服务所在的 macOS 或 Linux 终端中，用户或助手可用以下命令查找当前账户的候选实例。示例匹配桌面版和 JupyterLab 的标准启动参数，只显示 PID、日志目录和端口，目录名可以包含空格。

```bash
ps -ww -U "$(id -un)" -o pid=,args= | awk '
  index($0, "insight_web_agent" "/index.mjs") && / --path / && / --resource-path / && / --port / {
    dir = port = $0
    sub(/^.* --path /, "", dir)
    sub(/ --resource-path .*/, "", dir)
    sub(/^.* --port /, "", port)
    sub(/ .*/, "", port)
    if (port ~ /^[0-9]+$/) print "PID=" $1, "--path", dir, "--port", port
  }'
```

在对应目录查找 `insight_web_agent_YYYYMMDD_<端口>.log`。例如，端口为 `9001` 时，只查找以 `_9001.log` 结尾的文件。若有多个候选实例，请用户刷新一次，用刷新时间和新增记录确认实例。不能仅凭最新文件、文件名日期或示例端口判断。命令无输出时，可按默认目录或启动参数查找；仍无法定位就报告“自动扫描未确认”。

### 如何核对本轮探测日志

1. 桌面版可通过**帮助 → 在资源管理器中显示日志**打开日志目录，查找 `insight_web_agent_YYYYMMDD_<端口>.log`。没有图形界面时，按本附录前一节定位文件。
2. 搜索 `ACP agent refresh probe:`，按本次刷新时间和实例端口定位记录。日志时间戳为 UTC，文件名日期取自服务启动时的本地日期。若有多次刷新，核对本次刷新后新增的记录和随后的 `ACP agent refresh completed`。旧记录和启动时的 `ACP agent discovery probe` 不能代替本次结果。
3. 在同一条探测记录中核对以下字段（仅列关键字段）：

```text
ACP agent refresh probe: {"id":"claude-code","name":"Claude Code","command":"claude-agent-acp","args":[],"status":"available"}
```

`available` 表示 Insight 启动 `claude-agent-acp` 后，ACP v1 初始化探测通过。还需按第 5 节核实实际选中的是默认条目。若无法取得日志、区分实例或对应到本次刷新，报告“自动扫描未确认”。独立握手、列表可选或会话回复都不能补足这项证据。

| 状态 | 下一步 |
| --- | --- |
| not_found | 复查服务账户、PATH 和实际命中路径 |
| timeout | 默认阈值 3 秒。检查冷启动、依赖下载和交互阻塞，解决后再测一次 |
| initialization_failed / invalid_response | 排查参数、依赖、协议版本及标准输出中的非协议文本 |
| skipped_configured | 已有配置占用相同的启动命令和参数，本轮未探测。保留配置，报告“自动扫描未确认”及冲突原因 |

### 需要隔离故障时，单独验证 ACP

正常安装不需要独立握手。仅当用户已确认适配器实际调用的 Claude Code 获得有效授权，且需要隔离启动或协议故障时，才执行下列步骤。若实际入口未登录、授权失效或状态不明，请回到第 4 节，不要启动 `claude-agent-acp`。

在空目录以默认命令 `claude-agent-acp` 启动临时进程。将下面一行和换行符写入 stdin，保持输入流打开，分别读取 stdout 和 stderr。

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false,"auth":{"terminal":false}},"clientInfo":{"name":"insight-web-agent-discovery","version":"0.1.0"}}}
```

在 stdout 中找到 ID 为 1 的响应，确认响应中没有 error，result 是对象，且协议版本兼容。记录耗时，以 3000 ms 为探测时限。测试完成或超时后，只关闭本次创建的临时探测进程。

握手成功不代表会话已获授权。实际对话由用户按第 5 节验证。无法独立测试时，标记为“独立探测未验证”。

## 附录 C：AI 助手执行要求

**验证分工**：助手检查安装环境、命令路径和 ACP 支持情况，协助核对本轮探测日志，并提供面板操作步骤。登录、刷新列表、选择 Agent、新建会话和发送测试消息均由用户本人完成。助手等待用户反馈，不代为操作。独立握手仅在满足附录 B 的前置条件时执行。

1. 确认目标为 Claude Code，并核对文末标记。若文档打不开、内容不完整或证书校验失败，请用户提供完整附件，不要跳过证书校验。复用已安装且可用的组件，保留现有配置和模型。
2. 确认 Insight 服务所在的操作系统，只执行通用步骤和对应平台的步骤。跳过其他平台的环境检查、权限审批、安装命令和故障排查。默认补齐独立 CLI 和 ACP 适配器，无需询问是否安装独立 CLI。按目标平台的说明处理沙箱权限。无需提前探测 CDN，出错后再诊断。
3. 按第 4 节优先检查 `claude-agent-acp` 实际入口的授权。若已授权，即使独立 CLI 未登录也继续引导验证。分别报告两者状态；实际入口未授权或无法确认时，等待用户处理。
4. 仅通过 Insight 自动扫描接入，保留已有 Agent 定义。把第 5 节的步骤和测试消息发给用户，等待用户在面板中验证。
5. 两项都通过第 3.5 节检查且适配器实际入口已获授权，但用户尚未反馈面板结果时，报告“安装已完成，等待用户验证”。任一组件缺失时报告“部分完成”。只有满足第 5 节全部条件才报告接入成功。若无法确认本轮目标探测是否为 `available`、本轮跳过了探测或无法核实实际选中项，报告“自动扫描未确认”。其他失败请说明最后通过的步骤、原因和下一步。

```text
Claude Code：成功 / 部分完成 / 等待用户操作 / 失败
系统、独立 claude 路径与版本：
claude-agent-acp 路径、版本及配套 CLI 检查结果：
PATH 检查、修改范围与复查结果：
新增、保留或还原的内容（仅列变更项，不输出配置内容）：
ACP 实际运行入口认证状态（不含凭据）：
独立 CLI 登录状态（单独记录，不含凭据）：
本轮刷新时间、目标 claude-code 的探测状态及命令 claude-agent-acp 是否匹配：
实际选中条目及来源（按用户反馈）：
Insight Agent 定义是否保持不变：
独立 ACP 探测结果与耗时（用户确认登录或授权后按需执行，未执行则注明原因）：
Insight 验证结果（按用户反馈填写，未反馈则写“等待用户验证”）：
阻塞点、下一步及执行人：
```

**指南结束：Claude Code**
