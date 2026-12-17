# 接入第三方 Agent

MindStudio Insight 通过 Agent Client Protocol（ACP）接入第三方 Agent。请选择你想在 Insight 中使用的 Agent，点击名称查看手动安装指南，或复制对应指令交给本地 AI 助手。

> **仅通过自动扫描接入。** 保留已有配置和模型，不通过界面、配置文件或接口新增、修改或删除 Agent 定义。若扫描结果与已有配置冲突，请保留原状并说明原因。

## 支持的 Agent

| 安装指南 | 需要安装的组件 | Insight 默认扫描命令 |
| --- | --- | --- |
| [OpenCode](./opencode.md) | CLI（内置 ACP） | `opencode acp` |
| [Codex](./codex.md) | 独立 CLI 和 ACP 适配器 | `codex-acp` |
| [Claude Code](./claude-code.md) | 独立 CLI 和 ACP 适配器 | `claude-agent-acp` |
| [TRAE](./trae.md) | CLI（内置 ACP） | `traecli acp serve` |

## 使用 AI 助手安装（推荐）

一次只复制一条指令。例如，你正在使用 OpenCode，希望在 Insight 中接入 Codex，就把 **Codex** 的指令发给 OpenCode。无需克隆仓库或预装 Skill。

### OpenCode

```text
请参考 https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/zh/install_guide/agents/opencode.md 为 OpenCode 安装并验证 CLI 和内置 ACP 功能。
```

### Codex

```text
请参考 https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/zh/install_guide/agents/codex.md 为 Codex 安装并验证独立 CLI 和 ACP 适配器。
```

### Claude Code

```text
请参考 https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/zh/install_guide/agents/claude-code.md 为 Claude Code 安装并验证独立 CLI 和 ACP 适配器。
```

### TRAE

```text
请参考 https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/zh/install_guide/agents/trae.md 为 TRAE 安装并验证 CLI 和内置 ACP 功能。
```

如果助手无法读取链接、正文不完整或证书校验失败，请将对应的完整 Markdown 文件作为附件发送给助手。

## 手动安装

打开表中的安装指南，按 **Insight Agent 服务所在的操作系统** 选择 Windows、macOS 或 Linux 步骤。使用 WSL、容器或远程服务时，请先确认安装位置和运行账户。已有可用组件直接复用，只安装缺失项。

## 验证接入

安装后，助手提供指引，由你完成登录、刷新和会话验证。

1. 按对应指南第 4 节检查 Insight 实际使用的入口。Codex 和 Claude Code 的独立 CLI 无需另行登录。若 Codex 显示 `API key configured`，说明已配置密钥，仍需通过实际会话验证。
2. 在 Insight 侧栏刷新 Agent 列表，按指南附录 B 核对本轮目标的 `ACP agent refresh probe` 记录，确认状态为 `available`，再选中对应的默认条目。
3. 新建会话，发送指南第 5 节的测试消息。确认所需组件均可用、本轮探测通过、选中正确条目、收到预期回复且 Agent 定义未变，才算接入成功。

如果缺少本轮日志、状态为 `skipped_configured` 或无法确认所选条目的来源，请报告“自动扫描未确认”。界面提示或已有会话的回复不能代替本轮探测结果。安装或验证遇到问题时，参见对应指南的常见问题和附录。
