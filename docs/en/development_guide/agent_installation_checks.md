# Release checks for third-party agent installation guides

When publishing or updating the [third-party agent guides](../install_guide/agents/README.md), check both the documentation and installation behavior.

## Before release

1. Compare default commands, arguments, and probe timeouts with the [ACP agent catalog](../../../modules/insight_web_agent/server/services/agentDiscoveryService.mjs).
2. Check that each raw link points to a branch, tag, or commit containing the guide. Fetch it anonymously and verify HTTP 200, Markdown content, the intended agent, version, and end marker. Reject sign-in pages and truncated responses. Check both the copied raw URL and the browser link in each UI language.
3. Exercise the scenarios below. Record the platforms and versions actually tested.

## Acceptance scenarios

| Initial state | Expected action | Observable result |
| --- | --- | --- |
| Guide URL is inaccessible | Request the complete file as an attachment. | Installation can continue from the local document. |
| Clean environment | Install only the required components through official channels. | No preliminary CDN probes. A new session returns the specified text. |
| Assistant and service run on different platforms | Follow the checks and installation steps for the service OS. | No commands or permission requests for other platforms. |
| Mac uses Rosetta or multiple Node.js installations | Compare chip, terminal, and Node.js architectures. | The package matches the architecture. Existing working components are preserved. |
| Assistant sandbox restricts writes on macOS | Explain the affected paths and request one-time approval. | Install after approval. Otherwise the user takes over. |
| Command works in a Mac terminal but the panel cannot find it | Compare terminal and login shell paths and check startup time. | Identify the missing command or dependency. The user verifies the fix. |
| macOS cannot verify the developer | Check the release source and let the user handle the system prompt. | OS authorization is distinguished from assistant approval. |
| Only the Windows assistant workspace is restricted | Explain directory and PATH changes, then request one-time permission. | Install in the user-designated environment after approval. Repeat Section 2. |
| Approval denied, unconfirmed, or unavailable | Pause and provide manual steps. | The assistant does not write outside the workspace or run the installer. |
| OS policy blocks the script or approved installation still fails | Report the blocker and refer it to the user or administrator. | No directory hopping, security policy changes, or requests for broader access. |
| Only the standalone CLI exists | Install the missing ACP adapter. | Both commands work. Existing CLI and settings are preserved. |
| Only the ACP adapter exists | Install the missing standalone CLI. | `codex` or `claude` runs in the terminal. The adapter is not reinstalled. |
| CLI or adapter installation fails | Report the missing component and next step. | Report partial completion, not success. |
| File exists but command is missing | Test a temporary PATH change before updating the user PATH. | A new terminal resolves the expected file. Repeating the process adds no duplicates. |
| An old version takes precedence | Check command lookup order. | Identify the version actually used. |
| A differently named custom entry with the same launch command causes `skipped_configured` | Check the current log and keep existing definitions. | Report "Auto-discovery unconfirmed" even if the UI indicates automatic detection. |
| Current probe is `available` but a same-name custom entry is selected | Check the actual selection. | A custom agent's reply is not accepted as proof. |
| Only old logs are available or the instance is ambiguous | Ask the user to confirm the refresh time and port. | Report "Auto-discovery unconfirmed" if evidence is insufficient. |
| No GUI and multiple Agent services on macOS/Linux | Match `--path`, `--port`, and the current refresh time. | Exclude old probes and other instances. |
| Default command works but the service has the old PATH | Compare the service PATH with the updated environment. | Recommend a manual desktop restart only after confirming that the service still has the old environment. |
| Installation directory is on the service PATH but discovery fails | Check lookup order, permissions, dependencies, and probe status. | Other failures are not attributed to a stale PATH. |
| Runtime is signed out or its authentication status is unclear | Return to Section 4 and await user feedback. | The assistant does not launch an independent ACP server, create a session, or send a message. |
| Existing compatibility commands in the TRAE directory | Record commands and PATH. Confirm whether to keep or migrate them before installing. | Verify lookup order and use the original records for rollback. |
| Only `traex` works | Check the official `traecli` compatibility command and PATH. | Do not report success while the default command is unavailable. |
| Installation is complete but the user has not responded | Provide Section 5 steps and the test message, then wait. | No operation of Insight on behalf of the user and no premature success report. |
| Conversations already work | Ask the user to confirm the result of a new session. | No duplicate installation. |
| Standalone Codex or Claude Code CLI signed out, adapter runtime authorized | Report CLI status separately and proceed to panel verification. | No additional sign-in request. |
| Codex adapter runtime reports `API key configured` | Record "Configured, pending verification" and guide the user through a new session. | No repeat sign-in. Exit code alone does not prove authentication. |
| Standalone CLI signed in, adapter runtime unauthorized | Pause panel verification and ask the user to authorize the actual runtime. | Standalone sign-in is not accepted as adapter authorization. |
| Runtime authorization unknown | Check the executable, account, and configuration. If still unclear, ask the user. | Report "Authorization unconfirmed." Do not operate the panel for the user. |
| Runtime signed out or user cancels authorization | Stop session verification and report partial completion. | Resume at Section 4 without switching agents. |
| npm registry connection times out | Check the cache and use a per-command mirror if needed. | Existing npm settings are unchanged. |
| Download still times out after retry | Check for a standalone release or an offline bundle. | Continue installation or identify the missing dependency. |
| Mirror lacks platform packages or npm disables required scripts | Identify the affected component. | Locate the missing dependency or failed script. |
| CLI and adapter use different programs or profiles | Check their paths, versions, and sign-in status separately. | Preserve the original CLI, settings, and credentials. |
| Handshake succeeds but the model denies access or rate-limits requests | Stop sending messages and explain the error. | No changes to the model, account, gateway, or billing settings. |
| Verification fails | Report the last successful step. | Provide the specific cause and next step. |
