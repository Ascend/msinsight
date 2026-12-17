# Connect a third-party agent

MindStudio Insight connects to third-party agents through the Agent Client Protocol (ACP). Choose the agent you want to use in Insight. Select its name to open the manual installation guide, or send the corresponding prompt to a local AI assistant.

> **Use automatic discovery only.** Preserve existing settings and models. Do not add, edit, or delete agent definitions through the UI, configuration files, or APIs. If discovery conflicts with an existing configuration, keep it intact and explain the conflict.

## Supported agents

| Installation guide | Required components | Default discovery command |
| --- | --- | --- |
| [OpenCode](./opencode.md) | CLI with built-in ACP support | `opencode acp` |
| [Codex](./codex.md) | Standalone CLI and ACP adapter | `codex-acp` |
| [Claude Code](./claude-code.md) | Standalone CLI and ACP adapter | `claude-agent-acp` |
| [TRAE](./trae.md) | CLI with built-in ACP support | `traecli acp serve` |

## Install with an AI assistant (recommended)

Copy one prompt at a time. For example, if you use OpenCode and want to connect Codex to Insight, send the **Codex** prompt to OpenCode. You do not need to clone the repository or install a skill.

### OpenCode

```text
Follow https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/en/install_guide/agents/opencode.md to install the OpenCode CLI and verify its built-in ACP support.
```

### Codex

```text
Follow https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/en/install_guide/agents/codex.md to install and verify the standalone CLI and ACP adapter for Codex.
```

### Claude Code

```text
Follow https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/en/install_guide/agents/claude-code.md to install and verify the standalone CLI and ACP adapter for Claude Code.
```

### TRAE

```text
Follow https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/en/install_guide/agents/trae.md to install the Trae CLI and verify its built-in ACP support.
```

If the assistant cannot open the link, receives an incomplete document, or encounters a certificate validation error, attach the complete Markdown file for the selected agent.

## Install manually

Open the guide in the table and follow the Windows, macOS, or Linux instructions for **the system running the Insight Agent service**. For WSL, containers, or remote services, confirm the installation location and service account first. Reuse working components and install only what is missing.

## Verify the connection

The assistant provides instructions. You sign in, refresh the list, and verify the session yourself.

1. Check authentication for the runtime Insight actually uses (Section 4 of the selected guide). Codex and Claude Code do not require a separate sign-in to the standalone CLI. If Codex reports `API key configured`, the key is configured but still needs verification in a real session.
2. Click **Refresh agents** in the Insight sidebar. Follow Appendix B to find the `ACP agent refresh probe` record for this agent and this refresh. Confirm the status is `available`, then select the matching default entry.
3. Start a new session and send the test message from Section 5. Report success only if the required components work, the current probe passed, the correct entry is selected, the expected reply arrives, and no agent definitions changed.

If the current record is missing, the status is `skipped_configured`, or you cannot verify the selected entry's source, report "Auto-discovery unconfirmed." A UI message or a reply from an existing session cannot replace the current probe record. For installation or verification failures, see the troubleshooting section and appendices in the selected guide.
