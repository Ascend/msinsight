# 接入 TRAE

MindStudio Insight 通过 Agent Client Protocol（ACP）接入第三方 Agent。本文介绍如何安装和配置 TRAE CLI，并在 Insight 中验证是否接入成功。

> **仅通过自动扫描接入。** Insight 使用 `traecli acp serve` 发现 TRAE。接入时，你和助手都不能新增、修改或删除 Insight 中的 Agent 定义，也不能通过配置文件、界面或接口绕过扫描。如有冲突，请保留原配置并说明原因。

TRAE CLI 内置 ACP。如果已安装 `traex`，先检查 Insight 能否找到兼容命令 `traecli`。无需另装 ACP 适配器。

| 项目 | 说明 |
| --- | --- |
| 适用产品 | MindStudio Insight（带 Agent 面板） |
| 操作系统 | Windows、macOS、Linux |
| ACP 接入方式 | CLI 内置 |
| 默认扫描命令 | `traecli acp serve`（标准输入输出） |

## 1. 快速开始

**使用 AI 助手安装（推荐）**：把下面的指令发给能在目标环境中执行终端命令的助手，无需克隆仓库或安装 Skill。

助手只补齐缺失的组件，保留现有配置和模型。若链接打不开或证书校验失败，请将完整的 Markdown 文件作为附件发给助手。登录、刷新列表和验证会话由你完成。

```text
请参考 https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/zh/install_guide/agents/trae.md 为 TRAE 安装并验证 CLI 和内置 ACP 功能。
```

### 推荐执行顺序

按运行 Insight 服务的操作系统选择章节：**Windows（检查 2.1，安装 3.2）、macOS（检查 2.2，安装 3.3）、Linux（检查 2.3，安装 3.4）**。执行通用步骤和所选平台的步骤即可。请跳过其他平台的检查、审批、安装和排障。

1. **检查现有入口**（第 2 节）：在 Insight 服务所在的系统和账户下检查 `traecli`。若已支持 `acp serve`，直接去第 4 节。
2. **只补缺项**（第 3 节）：先按第 3.1 节记录已有命令和 PATH。若有冲突，请先决定保留还是迁移。安装后按第 3.5 节复查。
3. **检查登录**（第 4 节）：运行 `traecli login status`。如果尚未登录，助手会提示你登录，等你完成认证后再验证会话。
4. **验证接入**（第 5 节）：请刷新列表，按附录 B 核对本轮探测日志，再确认实际选中的条目并测试新会话。助手提供操作步骤和测试消息，等待你的反馈。

正常安装无需事先测试 CDN、分析安装器源码或单独验证 ACP 握手。遇到错误时再按第 6 节排查。

## 2. 检查安装环境

请在运行 Insight Agent 服务的系统和账户下检查。使用 WSL、容器、JupyterLab 或远程部署时，服务和助手可能不在同一环境。助手若无法确定目标环境，应先询问用户。

完成当前平台的检查后，直接转到第 2.4 节。若安装了多个版本，请用各自的绝对路径核对。已完成的检查无需重复。

### 2.1 Windows

在 PowerShell 中运行 `where.exe traecli` 和 `where.exe traex`。检查 `%LOCALAPPDATA%\Programs\TraeCLI\bin` 中的 `traecli.cmd` 是否指向预期的 `traex.exe`。如需确认桌面端能否找到该命令，找到入口后再运行 `cmd.exe /c traecli --version`。Windows 原生服务需要 Windows 版程序。

### 2.2 macOS

在 Zsh 或 Bash 中运行 `type -a traecli` 和 `type -a traex`。检查 `~/.local/bin` 或 `TRAECLI_INSTALL_DIR`、`XDG_BIN_HOME` 指向的目录，核对 `traecli` 兼容链接及其目标。

选择安装包或排查架构问题时，运行 `sw_vers -productVersion` 和 `uname -m`。如果架构显示为 `x86_64`，再运行 `/usr/sbin/sysctl -n sysctl.proc_translated 2>/dev/null`。返回 `1` 表示终端正在通过 Rosetta 转译运行，此时不能仅凭架构输出选择 Intel 包。请在“关于本机”中确认芯片类型：Apple 芯片优先选 ARM64，Intel 选 x64。

官方安装器能识别 Rosetta 环境，并优先选择 Apple 芯片的原生包。离线包应匹配目标机的 `macos-aarch64` 或 `macos-x86_64`。

### 2.3 Linux

在 Bash 或 Zsh 中运行 `type -a traecli` 和 `type -a traex`。检查 `~/.local/bin` 或 `TRAECLI_INSTALL_DIR`、`XDG_BIN_HOME` 指向的目录，核对 `traecli` 兼容链接及其目标。选包时用 `uname -m` 确认架构。若服务部署在容器中，请在该容器内检查。

### 2.4 通用：检查默认入口

```text
traecli --version
traecli --help
traecli acp --help
```

| 观察结果 | 怎么做 |
| --- | --- |
| `traecli` 支持 `acp serve` | 跳过安装，核对用户登录 |
| 只有 `traex` | 检查官方 `traecli` 兼容入口和 PATH。`traex` 能运行不能替代默认入口，缺失时按第 6 节排查 |
| 旧版不支持这些参数 | 参考[迁移说明](https://docs.trae.cn/cli_upgrade-trae-cli)，备份后再决定是否迁移 |
| 两个命令都不存在 | 先查对应平台的安装目录，仍未找到才安装 |

如果找不到命令但已安装过，请先看附录 A。检查通过可跳过第 3 节。

## 3. 安装 TRAE CLI

### 3.1 通用安装流程

使用[官方快速开始](https://docs.trae.cn/cli_get-started-with-trae-cli-2)提供的最新稳定版安装器。安装器负责平台识别、版本选择、依赖下载和完整性校验。`install_v2` 是脚本文件名，不限定 CLI 版本。无需安装 Node.js 或查询 npm。

1. 若上次安装中断，先按第 2.4 节复查。在线安装和离线安装都要先在目标机完成下方检查，再按平台选择第 3.2 节（Windows）、第 3.3 节（macOS）或第 3.4 节（Linux）。
2. 优先在线安装。如果目标机无法联网或下载反复超时，请在系统和架构相同的联网机器上准备离线包，再把整个 `traecli-offline` 目录（含 `offline-manifest.json`、安装器和配套文件）传到目标机。登录和模型访问仍需联网。
3. 安装完成后直接进入第 3.5 节。若安装失败，按第 6 节对应的错误排查。

#### 安装前记录已有命令和 PATH

官方安装器除了安装 `traex`，还会处理 `coco`、`traecli`、`trae-cli`、`trae-agent` 和 `ta`。即使 `traecli` 不存在，也可能有其他同名命令。请按当前平台检查，记录各命令的实际路径、解析顺序、版本及链接目标，备份可能被替换的文件。记录保存在本地，供第 7 节恢复使用。

- **Windows PowerShell**：用 `Get-Command traex,coco,traecli,trae-cli,trae-agent,ta -All -ErrorAction SilentlyContinue` 查看命令。另查实际安装目录及 `%LOCALAPPDATA%\trae-cli\bin`、`%LOCALAPPDATA%\coco\bin` 中未加入 PATH 的旧入口。用 `[Environment]::GetEnvironmentVariable('Path','User')` 单独记录用户 PATH 原值和顺序。安装器默认可能将安装目录移到用户 PATH 首位，改变同名命令的优先级。
- **macOS / Linux**：用 `type -a traex coco traecli trae-cli trae-agent ta` 查看命令，并用 `ls -l` 检查实际安装目录中的同名文件和链接。记录 `printf '%s\n' "$PATH"` 的输出，备份安装器可能修改的 Shell 启动文件。即使旧链接保留，新增 PATH 项也可能改变命令解析顺序。

**发现冲突时，先请用户选择保留还是迁移。** 列出受影响的旧入口和 PATH 变化，未确认前不要执行安装。无冲突时或用户确认迁移并完成备份后，才使用下方默认命令。选择保留时，按对应平台说明使用保留选项。该选项不保证 PATH 顺序不变，也不保证旧 `traecli` 支持 ACP。若无法兼顾原入口和默认扫描，请保留现状并报告冲突。

### 3.2 Windows

Windows 原生 Insight 需要 Windows 版 CLI。**目录可写不代表 PowerShell 可以执行其中的脚本。** 部分 AI 沙箱工作区（如带 Low 完整性标签的 DSH 工作区）可能被 Windows 识别为 Internet 区域。在 `RemoteSigned` 下，未签名脚本可能因此无法运行。

如果不确定能否运行脚本，请在准备保存安装器的目录中打开 Windows PowerShell 5.1，执行以下只读检查：

```powershell
Get-ExecutionPolicy
[System.Security.Policy.Zone]::CreateFromUrl((Get-Location).Path).SecurityZone
```

目录检查只能初步判断脚本能否运行，实际结果还取决于脚本签名和文件来源。请根据检查结果选择安装方式：

| 检查结果 | 下一步 |
| --- | --- |
| 当前环境支持官方安装器，且可写入用户安装目录 | 直接按下方步骤在线安装，已有完整离线包时使用离线安装 |
| 仅助手工作区受限，例如 `RemoteSigned` 下沙箱目录显示 `Internet`，或沙箱不允许写入用户安装目录 | 先申请下述一次性权限，获批后在用户指定的合规环境中安装 |
| Windows 或组织策略明确要求签名、阻止脚本执行，或无法判断限制来源 | 请本人或管理员提供符合策略的安装方式。助手权限审批不能替代系统授权，离线包也不能解决脚本执行限制 |

#### Windows 工作区受限时：申请一次性安装权限

助手先说明安装位置和预计改动，再通过当前工具的审批界面申请一次性安装权限。获批前，助手不要在工作区外创建目录、下载文件或运行安装器。审批提示示例：

> 当前工作区不支持直接安装 TRAE CLI。是否允许本次在你指定的用户目录中创建独立安装目录，下载并运行 TRAE 官方安装器？安装器将写入 `%LOCALAPPDATA%\Programs\TraeCLI` 和 `%LOCALAPPDATA%\TraeCLI`，并可能将 `bin` 目录移到用户 PATH 首位。你也可以选择自行安装或暂不安装。

- **批准本次安装**：助手使用你指定的、允许执行安装脚本的用户目录，例如 `%LOCALAPPDATA%` 下新建的独立空目录。先确认目录创建成功、可写且符合系统策略，再从官方地址重新下载或使用完整官方离线包。助手按下方步骤安装并复查，不修改沙箱 ACL、完整性标签或 PowerShell 执行策略。
- **拒绝、未确认或工具不支持单次审批**：助手暂停并保留进度。请你在交互式终端按本节安装，完成后通知助手按第 2 节复查。工具开启自动批准不代表你已同意本次安装。
- **获批后仍被阻止**：助手记录失败步骤和错误后，交给你或管理员处理，不再换目录试跑或扩大权限申请范围。

#### Windows 安装命令

**保留旧入口**：使用 `-KeepExistingCommands` 跳过安装器对已识别旧命令的清理。在线安装用 `& .\install_v2.ps1 -KeepExistingCommands`，离线安装用 `& .\install_v2.ps1 offline-install -KeepExistingCommands`，替代对应的默认安装命令。若安装目录转换时无法保留自定义包装脚本，安装器可能会报错；此时保留旧文件并报告，不要去掉选项重试。此选项不控制用户 PATH。

**在线安装**：在新建空目录中下载一次安装器。

```powershell
Invoke-WebRequest -Uri https://trae.cn/trae-cli/install_v2.ps1 -OutFile .\install_v2.ps1
```

下载成功后，在同一目录运行 `& .\install_v2.ps1`。安装成功后直接转到第 3.5 节。

**离线安装**：在联网机器上用已保存的官方安装器执行 `& .\install_v2.ps1 offline-download -Output .\traecli-offline`。按第 3.1 节传输完整离线包。然后在目标机上进入离线包目录，执行 `& .\install_v2.ps1 offline-install`。

### 3.3 macOS

检查 `TRAECLI_INSTALL_DIR`、`XDG_BIN_HOME` 指向的实际目录，均未设置时默认使用 `~/.local/bin`。若已存在同名文件，先核对来源；安装器可能更新兼容链接和 `~/.zshrc`。

**保留旧入口**：使用 `--keep-existing-commands` 保留已有兼容命令，缺失的链接仍会创建。在线用 `sh ./install_v2.sh --keep-existing-commands`，离线用 `sh ./install_v2.sh offline-install --keep-existing-commands`，替代对应的默认安装命令。该选项不阻止更新主程序 `traex`。

如果只有 AI 沙箱限制了目录写入，助手应在写入前通过工具申请一次性安装权限。申请时，请按实际情况填写安装命令、目标目录和 PATH 变更。例如：

> 是否允许本次安装 TRAE CLI？安装器会写入 `~/.local/bin` 和配套资源目录，可能更新 `~/.zshrc`。你也可以自行安装。

获批后，助手只执行本次申请的操作。若你未批准或工具不支持单次审批，请自行在终端安装，再由助手按第 2 节复查。若账户本身没有写权限，请指定一个可写的用户安装目录。若系统仍拦截安装或权限不足，按第 6 节排查。

**在线安装**：在新建空目录中下载一次安装器。

```bash
curl -fS https://trae.cn/trae-cli/install_v2.sh -o ./install_v2.sh
```

下载成功后，在同一目录运行 `sh ./install_v2.sh`。安装成功后直接转到第 3.5 节。

**离线安装**：在联网机器上用已保存的官方安装器执行 `sh ./install_v2.sh offline-download --output ./traecli-offline`。按第 3.1 节传输完整离线包。然后在目标机上进入离线包目录，执行 `sh ./install_v2.sh offline-install`。

### 3.4 Linux

检查 `curl` 和 `sh` 是否可用，确认目标架构为 x86_64 或 ARM64。若服务在容器内，确认安装目录对服务账户可见且允许执行。

**保留旧入口**：使用 `--keep-existing-commands` 保留已有兼容命令，缺失的链接仍会创建。在线用 `sh ./install_v2.sh --keep-existing-commands`，离线用 `sh ./install_v2.sh offline-install --keep-existing-commands`，替代对应的默认安装命令。该选项不阻止更新主程序 `traex`。

**在线安装**：在新建空目录中下载一次安装器。

```bash
curl -fS https://trae.cn/trae-cli/install_v2.sh -o ./install_v2.sh
```

下载成功后，在同一目录运行 `sh ./install_v2.sh`。安装成功后直接转到第 3.5 节。

**离线安装**：在联网机器上用已保存的官方安装器执行 `sh ./install_v2.sh offline-download --output ./traecli-offline`。按第 3.1 节传输完整离线包。然后在目标机上进入离线包目录，执行 `sh ./install_v2.sh offline-install`。

### 3.5 通用：验证安装结果

安装器结束后，重复第 3.1 节的检查。对照安装前记录，确认 PATH 顺序、兼容入口和链接目标符合用户的选择。若其他命令被意外替换或旧版仍优先，请暂停并报告差异，按第 7 节处理。

运行 `traecli --version` 和 `traecli acp --help`。版本正确且帮助中包含 `serve` 时，进入第 4 节。若命令不可见，先查附录 A。后台任务结束不代表安装成功；若报告错误，按第 6 节处理具体原因。

## 4. 登录与认证

确认 `traecli` 可直接运行后，在 Insight 服务所在账户下检查默认环境的登录状态。不要自行切换配置档、企业域或 `TRAE_HOME`。

```text
traecli login status
```

| 结果 | 下一步 |
| --- | --- |
| 已登录且账户正确 | 无需重复登录，由本人按第 5 节验证 |
| 提示未登录（如 `Not logged in`）、授权失效或需要认证（如 `Authentication required`） | 助手暂停，不启动 Insight，不做独立握手或会话探测。请本人按下方说明登录 |
| 无法判断 | 只核对一次实际命令路径、运行账户与配置档；仍不明确时等待本人确认 |

如需登录，请你在可信目录中打开交互式终端，运行以下命令。按提示确认是否信任该目录，并处理迁移、沙箱初始化和登录。企业账号按组织的认证流程操作。退出后再次执行 `traecli login status`，只需反馈登录是否成功。

若暂不登录，助手保留已安装的组件，报告“部分完成：等待认证”。下次从本节继续。

```text
traecli
```

Insight 默认扫描命令为 `traecli acp serve`，不附加命名配置档参数。若只有其他配置档已登录，助手应报告默认环境尚未授权，等你处理。参见 [TRAE 官方 ACP 说明](https://docs.trae.cn/cli_agent-client-protocol)。

## 5. 由你在 MindStudio Insight 中使用和验证

确认安装和授权后，助手会把下面的操作提示和测试消息发给你。请你在面板中完成验证，助手等待你的反馈。

> 请在 Insight 侧栏刷新 Agent 列表，按附录 B 核对本次 **Trae** 的探测结果。确认是 `available` 且选中了对应的默认条目后，再新建会话并发送下方测试消息。请反馈探测状态、选中的条目和实际回复；无法确认来源时请说明原因，不要添加自定义 Agent。
>
> **环境变量生效说明**：先刷新 Agent 列表。若本轮已探测到目标，无需重启。若仍找不到，按附录 A 核对运行中服务的 `PATH`。只有确认服务仍用旧环境、更新后的环境已能解析默认命令时，才请你保存工作，完全退出桌面版 Insight，从新环境手动启动后再刷新。

Insight 可能会记住你选中的 Agent。切换前请记下原选项，验证后可切回。

1. 等当前消息和权限请求处理完，在侧栏 Agent 菜单点击**刷新**，记下时间，等刷新完成。
2. 按附录 B 查看当前实例本轮 `ACP agent refresh probe` 日志。只有目标 `trae` 的命令和参数匹配、`status` 为 `available`，才说明默认命令通过了本次探测。界面提示“该 Agent 已由系统自动识别”不能代替日志。若缺少本轮记录或状态为 `skipped_configured`，请报告“自动扫描未确认”并暂停；其他失败状态按附录 B 排查。
3. 在 Agent 设置中查看 **Trae**，排除同名自定义项。若条目缺失、置灰或来源不明，请保留原配置，报告“自动扫描未确认”并按第 6 节排查。否则，在侧栏选中默认条目，确认当前 Agent 为 **Trae**。
4. 新建会话，发送以下测试消息：

```text
只回复 MSINSIGHT_TRAE_OK，不要调用任何工具。
```

收到 `MSINSIGHT_TRAE_OK` 只说明当前会话能正常回复。只有本轮目标探测通过、选中对应的默认条目、新会话回复正确且 Agent 定义未改动，才算接入成功。错误信息只需反馈脱敏摘要。

## 6. 常见问题

### 下载或安装失败，怎么定位？

| 实际错误 | 下一步 |
| --- | --- |
| Windows：脚本未签名、PowerShell 拒绝执行或目录不可写 | 按第 3.2 节区分助手工作区限制和系统策略。仅前者可申请一次性安装权限；已获批仍失败时请本人或管理员处理 |
| 域名解析、代理或证书错误 | 只检查报错指向的域名、代理认证或证书链，无需猜测其他下载地址 |
| 下载超时 | 确认原任务已结束，复查 CLI；确实缺失时，在网络恢复后重试或使用第 3 节的官方离线包 |
| 文件校验失败 | 核对发行包平台和完整性，重新获取对应的官方文件 |

### 只有 traex 时需要重新安装吗？

不一定。若官方 `traecli.cmd` 或 `traecli` 兼容链接已经存在，先按附录 A 检查所在目录是否已加入 PATH。如果兼容入口缺失或失效，请通过原安装渠道修复，不要自行创建转发脚本或链接。修复后重复第 2 节检查；仍无法解析 `traecli` 时，报告默认入口不可用并暂停。

### macOS：终端能运行命令，Insight 却无法启动 Agent 怎么办？

| 现象 | 下一步 |
| --- | --- |
| `command not found` 或 `not_found` | 按附录 A 比较终端和登录 Shell 中的 `traecli` 路径，先排除别名、版本管理器和旧路径 |
| `Bad CPU type in executable` | 用 `file -L` 检查实际二进制文件的架构，对照第 2 节核对 Apple 芯片、Intel 和 Rosetta |
| `Permission denied` 或 `Operation not permitted` | 用 `ls -l` 检查文件执行权限及链接目标，核对父目录访问权限。仅助手沙箱受限时才按第 3 节申请权限 |
| 提示无法验证开发者或应用被阻止 | 核对官方发行来源，按 [Apple 的 Gatekeeper 说明](https://support.apple.com/zh-cn/102445)由本人处理系统提示。助手的安装审批不能替代系统授权 |

### 刷新后仍找不到目标怎么办？

按附录 A 检查 Insight 服务所在环境能否直接解析 `traecli`。新终端和正在运行的服务可能使用不同的 PATH。修复后，请刷新 Agent 列表。如果仍找不到目标，按附录 B 核对扫描结果，说明问题出在哪一步。

### 已有同名条目或扫描被跳过怎么办？

同名自定义项可能遮蔽默认项。即使名称不同，只要命令和参数相同，Insight 也可能跳过探测，同时仍显示默认项可用。请保留原条目，不要复制、改名或删除。即使能对话，若本轮日志为 `skipped_configured` 或无法核实所选条目，请报告“自动扫描未确认”并说明冲突原因。

### 能选中但无法对话怎么办？

自动发现日志里的 `available` 只说明 ACP `initialize` 成功；手动配置的条目即使可选，也可能未经过探测。创建会话时仍可能返回 `Authentication required`。如果面板提示“无法为所选 Agent 准备消息，请查看服务日志。”（`prompt_setup_failed`），请先核对具体原因，不要直接判定为未登录。

请根据以下错误排查，不要反复重装或切换供应商。

| 现象 | 如何处理 |
| --- | --- |
| 未登录、授权失效或 `Authentication required` | 暂停并回到第 4 节，由本人完成认证后再继续 |
| 已登录但无模型权限、模型不可用 | 由本人核对当前账号、组织和模型授权；需要开通时联系管理员，不自动换模型或账号 |
| 额度耗尽或请求限流 | 停止发送消息。额度不足请本人核实配额；限流则按服务提示等待，不自动重试或付费 |
| 网络超时或代理拒绝连接 | 检查服务所在环境的模型地址、网络连通性和代理配置 |
| “Agent 正忙，请等待当前消息或权限请求处理完成。”（`agent_busy`） | 等当前请求结束后再刷新 |
| ACP 初始化超时 | 按附录 B 排查启动问题 |

如果仍无法判断原因，助手应说明已完成哪些步骤，提供脱敏后的错误摘要，等你确认下一步。

## 7. 卸载与恢复

取消登录后，可以保留已安装的组件，下次从第 4 节继续。若要回退，只还原本次安装改动的用户环境，然后重新验证原有会话。

按第 3.1 节的记录和备份恢复：只移除本次新增的 PATH 项，将被前移的已有项放回原位置，恢复本次改动的 Shell 启动项、旧文件和链接目标。不要用旧快照覆盖安装后其他改动。仅按对应发行版的卸载方式处理本轮新增文件，无法判断来源时停止。保留 TRAE_HOME 和会话，最后复查各命令的解析顺序。

## 附录 A：检查与修复 PATH

| 终端 | 环境检查 | 查找所有入口 |
| --- | --- | --- |
| Windows PowerShell | `[Environment]::OSVersion.Version`、`[Runtime.InteropServices.RuntimeInformation]::OSArchitecture` | `where.exe traecli`、`where.exe traex`，用 `Get-Command traecli -All` 比较别名和脚本 |
| macOS（Zsh / Bash） | `sw_vers -productVersion`、`uname -m` | `type -a traecli`、`type -a traex` |
| Linux（Bash / Zsh） | `uname -sm`、`cat /etc/os-release` | `type -a traecli`、`type -a traex` |

终端和桌面应用可能找到不同的文件。如果安装了多个版本，请用绝对路径逐一核对。Windows 优先检查 .cmd 或 .exe 文件；只写命令名时，Insight 通过 cmd.exe /c 解析命令。macOS/Linux 直接启动文件，不展开别名或波浪号。

安装器可能已更新用户 PATH 或 Shell 启动文件。先检查其写入结果，使用包含 `traecli.cmd` 或 `traecli` 兼容链接的目录，不要只看 `traex` 所在目录。

1. **核对实际路径**：在安装目录之外的空目录中，Windows 用 `where.exe traecli` 和 `cmd.exe /c traecli --version`，macOS/Linux 用 `type -a traecli` 和 `traecli --version`。如果找到的路径和版本符合预期，就不必修改 PATH。若优先找到旧版本，请检查各安装目录在 PATH 中的顺序。
2. **补齐缺失目录**：先在临时子进程中把可执行文件所在目录追加到 PATH 末尾，再重复第 1 步。验证通过后，按下一步将缺失的目录加入用户 PATH，保留原有顺序。若仍失败，请检查依赖和文件权限。
3. **保存 PATH 变更**：
   - Windows：检查用户和系统 PATH，按分号分项比较，忽略大小写和末尾分隔符。仅在两者都缺失时，通过用户环境变量设置向用户 Path 追加一项。保留原变量引用，不将进程的 `$env:Path` 整体写回，不修改系统 Path。
   - macOS：先按本附录下方步骤核对登录 Shell。若确实缺少目录，在实际加载的用户启动文件中补齐一次，避免多处重复写入。
   - Linux：从 Shell 启动时，按冒号分项去重后更新用户启动文件；桌面、服务或容器不读取该文件时，核对实际启动环境。
4. **复查**：在更新后的环境中新开终端，重复第 1 步。如果仍找不到预期命令，请核对终端和 Insight 服务是否使用同一账户。命令可用后，按第 4、5 节完成认证并刷新列表。如需回退，只撤销本次新增的 PATH 项或启动文件中的语句。

### 刷新还是重启？

刷新会让 Agent 服务重新探测，但不会重新加载用户的 PATH。先看本轮探测结果，再决定是否需要核对服务环境。

- **本轮探测为 `available`**：无需重启。按第 5 节确认所选条目和实际回复。
- **服务 PATH 已包含安装目录**：通常只需刷新。若仍报 `not_found`，按本附录检查默认命令 `traecli` 的实际路径、同名文件优先级、执行权限和依赖。目录存在不代表命令一定可用。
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

桌面版 Insight 启动时会通过交互式登录 Shell 加载环境变量，最多等待 10 秒。先在当前终端执行 `command -v traecli`，再用以下命令近似模拟 Insight 的启动环境。示例适用于 Zsh 和 Bash，使用外部命令查找程序，排除仅在交互终端生效的别名。

```bash
/usr/bin/env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" \
  PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL="${SHELL:-/bin/zsh}" \
  "${SHELL:-/bin/zsh}" -lic 'cd "$HOME" && /usr/bin/which -a traecli'
```

先用 `type -a traecli traex` 比较两条入口。在默认目录安装时，可运行 `ls -l ~/.local/bin/traecli ~/.local/bin/traex` 核对链接目标。若自定义了安装目录，改查实际目录。`traex` 正常而 `traecli` 缺失或链接失效时，按第 6 节修复官方兼容入口。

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
ACP agent refresh probe: {"id":"trae","name":"Trae","command":"traecli","args":["acp","serve"],"status":"available"}
```

`available` 表示 Insight 启动 `traecli acp serve` 后，ACP v1 初始化探测通过。还需按第 5 节核实实际选中的是默认条目。若无法取得日志、区分实例或对应到本次刷新，报告“自动扫描未确认”。独立握手、列表可选或会话回复都不能补足这项证据。

| 状态 | 下一步 |
| --- | --- |
| not_found | 复查服务账户、PATH 和实际命中路径 |
| timeout | 默认阈值 3 秒。检查冷启动、依赖下载和交互阻塞，解决后再测一次 |
| initialization_failed / invalid_response | 排查参数、依赖、协议版本及标准输出中的非协议文本 |
| skipped_configured | 已有配置占用相同的启动命令和参数，本轮未探测。保留配置，报告“自动扫描未确认”及冲突原因 |

### 需要隔离故障时，单独验证 ACP

正常安装不需要独立握手。仅当用户已确认 TRAE 默认环境登录有效，且需要隔离启动或协议故障时，才执行下列步骤。若实际入口未登录、授权失效或状态不明，请回到第 4 节，不要启动 `traecli acp serve`。

在空目录以默认命令 `traecli acp serve` 启动临时进程。将下面一行和换行符写入 stdin，保持输入流打开，分别读取 stdout 和 stderr。

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false,"auth":{"terminal":false}},"clientInfo":{"name":"insight-web-agent-discovery","version":"0.1.0"}}}
```

在 stdout 中找到 ID 为 1 的响应，确认响应中没有 error，result 是对象，且协议版本兼容。记录耗时，以 3000 ms 为探测时限。测试完成或超时后，只关闭本次创建的临时探测进程。

握手成功不代表会话已获授权。实际对话由用户按第 5 节验证。无法独立测试时，标记为“独立探测未验证”。

## 附录 C：AI 助手执行要求

**验证分工**：助手检查安装环境、命令路径和 ACP 支持情况，协助核对本轮探测日志，并提供面板操作步骤。登录、刷新列表、选择 Agent、新建会话和发送测试消息均由用户本人完成。助手等待用户反馈，不代为操作。独立握手仅在满足附录 B 的前置条件时执行。

1. 确认目标为 TRAE，并核对文末标记。若文档打不开、内容不完整或证书校验失败，请用户提供完整附件，不要跳过证书校验。复用已安装且可用的组件，保留现有配置和模型。
2. 确认 Insight 服务所在的操作系统，只执行通用步骤和对应平台的步骤。跳过其他平台的环境检查、权限审批、安装命令和故障排查。按第 1 节的顺序操作，按目标平台的说明处理沙箱权限。无需提前探测 CDN，出错后再诊断。
3. 在线或离线安装前，按第 3.1 节记录原入口和 PATH。发现冲突时先等用户选择保留或迁移，安装后按第 3.5 节对照复查。按第 4 节检查登录状态，需要登录时等用户完成认证。
4. 仅通过 Insight 自动扫描接入，保留已有 Agent 定义。把第 5 节的步骤和测试消息发给用户，等待用户在面板中验证。
5. 未收到反馈时报告“安装已完成，等待用户验证”。只有满足第 5 节全部条件才报告接入成功。若无法确认本轮目标探测是否为 `available`、本轮跳过了探测或无法核实实际选中项，报告“自动扫描未确认”。其他失败请说明最后通过的步骤、原因和下一步。

```text
TRAE：成功 / 部分完成 / 等待用户操作 / 失败
系统、实际路径与版本：
PATH 检查、修改范围与复查结果：
新增、保留或还原的内容（仅列变更项，不输出配置内容）：
认证状态（不含凭据）：
本轮刷新时间、目标 trae 的探测状态及命令 traecli acp serve 是否匹配：
实际选中条目及来源（按用户反馈）：
Insight Agent 定义是否保持不变：
独立 ACP 探测结果与耗时（用户确认登录或授权后按需执行，未执行则注明原因）：
Insight 验证结果（按用户反馈填写，未反馈则写“等待用户验证”）：
阻塞点、下一步及执行人：
```

**指南结束：TRAE**
