# Connect Claude Code to MindStudio Insight

MindStudio Insight uses the Agent Client Protocol (ACP) to connect to third-party agents. This guide covers installing and configuring Claude Code and its ACP adapter and verifying the connection in Insight.

> **Use automatic discovery only.** Insight looks for Claude Code by running `claude-agent-acp`. Both the user and the assistant must leave Insight agent definitions unchanged. Do not bypass discovery through configuration files, the UI, or an API. If definitions conflict, preserve them and report the conflict.

Insight calls Claude Code through `claude-agent-acp`. The adapter may use a different executable from `claude` in your terminal. Check both versions before deciding what to install or where to sign in.

| Item | Details |
| --- | --- |
| Product | MindStudio Insight with the Agent panel |
| Operating systems | Windows, macOS, Linux |
| Terminal command | `claude` (`@anthropic-ai/claude-code`) |
| ACP support | Separate adapter: `@agentclientprotocol/claude-agent-acp` |
| Default discovery command | `claude-agent-acp` (standard input/output) |

## 1. Quick start

**Install with an AI assistant (recommended).** Send the following prompt to an assistant that can run commands in the target environment. You do not need to clone the repository or install a skill.

The assistant installs only missing components and preserves your settings and models. If the link is inaccessible or certificate validation fails, provide the complete Markdown file as an attachment. Sign in, refresh the list, and verify the session yourself.

```text
Follow https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/en/install_guide/agents/claude-code.md to install and verify the standalone CLI and ACP adapter for Claude Code.
```

### Recommended workflow

Choose the OS running the Insight service: **Windows (check 2.1, install 3.2), macOS (check 2.2, install 3.3), or Linux (check 2.3, install 3.4)**. Follow the common steps and only the checks, approvals, installation instructions, and troubleshooting steps for that OS.

1. **Check both commands** (Section 2). Test the standalone CLI `claude` and the ACP adapter `claude-agent-acp` separately. Skip installation only if both work.
2. **Install both components** (Section 3). For your OS, install the standalone CLI first and then the ACP adapter. Reuse any working component. Verify both in Section 3.5.
3. **Check authentication** (Section 4). First verify that the Claude Code runtime used by `claude-agent-acp` is authorized. Record the standalone `claude` sign-in separately. You do not need to sign in to both.
4. **Verify the connection** (Section 5). Refresh the list, check the probe log for this refresh as described in Appendix B, confirm which entry is selected, and test a new session. The assistant provides the steps and test message, then waits for your feedback.

Use the npm package or official release for a normal installation. There is no need to test mirrors, probe CDN URLs, inspect installer source code, or perform a separate ACP handshake first. Use Section 6 only if a step fails.

## 2. Check the installation environment

Run the checks on the system and under the account running the Insight Agent service. With WSL, containers, JupyterLab, or remote deployments, this may differ from the assistant's environment. If the target is unclear, the assistant should ask the user first.

Complete the checks for your platform, then go to Section 2.4. If several versions are installed, check each using its absolute path. Skip checks you have already completed.

### 2.1 Windows

In PowerShell, run `where.exe claude` and `where.exe claude-agent-acp`. To check how the desktop app resolves the adapter, run `cmd.exe /c claude-agent-acp --version` after locating it. A native Windows service needs Windows executables.

### 2.2 macOS

In Zsh or Bash, run `type -a claude` and `type -a claude-agent-acp`.

To select a package or troubleshoot an architecture mismatch, run `sw_vers -productVersion` and `uname -m`. If the architecture is `x86_64`, run `/usr/sbin/sysctl -n sysctl.proc_translated 2>/dev/null`. A result of `1` means the terminal is running under Rosetta. Do not select an Intel build based on the architecture string alone. Check **About This Mac**: prefer ARM64 for Apple silicon and x64 for Intel.

For a standalone release, choose `darwin-arm64` or `darwin-x64` and keep `claude-agent-acp` and `claude` in the same directory.

### 2.3 Linux

In Bash or Zsh, run `type -a claude` and `type -a claude-agent-acp`. Use `uname -m` to check the architecture when selecting a package. If there are separate glibc and musl builds, check the C library with `ldd --version`.

### 2.4 All platforms: Check the default commands

Run `claude --version` and `claude-agent-acp --version` separately. If the files exist but the commands cannot be found, check PATH in Appendix A before reinstalling.

| Working commands | Next step |
| --- | --- |
| Neither | Install the standalone CLI and then the ACP adapter in Section 3. |
| Only `claude` | Keep the standalone CLI and install the ACP adapter. |
| Only `claude-agent-acp` | Keep the adapter and install the directly callable `claude` command. |
| Both | Verify the CLI actually used by the adapter. If the checks pass, go to Section 4. |

If the adapter supports `--cli` forwarding, run `claude-agent-acp --cli --version` to check the bundled CLI version. Otherwise, check the corresponding executable using the installed release's documentation.

If forwarding fails, check the copy of Claude Code next to the standalone adapter. For an npm installation, check the SDK platform dependencies.

If `CLAUDE_CODE_EXECUTABLE` is set, verify that it contains the absolute path to an executable without arguments. Compare that executable's version with the minimum specified in the [adapter README](https://github.com/agentclientprotocol/claude-agent-acp#readme) under `CLAUDE_CODE_EXECUTABLE`. Use the release tag matching the installed adapter.

An older external CLI may pass the ACP handshake but fail to start sessions with MCP servers or custom settings. Prefer the CLI bundled with the adapter by default.

Compatible versions do not have to match. If the external path is invalid or versions are incompatible, report the cause and pause. Do not change `CLAUDE_CODE_EXECUTABLE` or `CLAUDE_CONFIG_DIR` on your own or replace the global CLI.

## 3. Install the Claude Code CLI and ACP adapter

### 3.1 All platforms: Choose an installation method

Install the standalone CLI `@anthropic-ai/claude-code` and ACP adapter `@agentclientprotocol/claude-agent-acp` by default. For a standalone release archive, keep the bundled CLI alongside the adapter. If the package already makes both `claude` and `claude-agent-acp` callable directly, do not install a second copy. See [Claude Code system requirements](https://code.claude.com/docs/en/setup).

1. If a previous installation was interrupted, repeat Section 2.4 to identify working components. Follow Section 3.2 for Windows, 3.3 for macOS, or 3.4 for Linux. Then go directly to Section 3.5.
2. Use one installation method per missing component and choose the latest stable release. Prefer npm. Check the [CLI requirements](https://registry.npmjs.org/@anthropic-ai/claude-code/latest), [adapter requirements](https://registry.npmjs.org/@agentclientprotocol/claude-agent-acp/latest), global directory write access, and optional platform dependencies. Insight's bundled Node.js runtime is for internal services only. The npm adapter also needs a compatible `node` on the service PATH.
3. If npm is unavailable, use the alternative for your OS. Extract official release archives into a new directory under your user account. For offline installations, transfer the complete archive from a connected machine. If installation fails, check Section 6 before retrying.

### 3.2 Windows

In PowerShell, run `node --version`, `npm.cmd --version`, and `npm.cmd prefix -g` to check the toolchain and installation prefix.

#### Step 1: Standalone CLI

```powershell
npm.cmd install -g "@anthropic-ai/claude-code@latest" --fetch-timeout=120000 --fetch-retries=0
```

**Alternative:** If WinGet is installed, use `winget install Anthropic.ClaudeCode`. See the [official installation guide](https://code.claude.com/docs/en/setup).

#### Step 2: ACP adapter

```powershell
npm.cmd install -g "@agentclientprotocol/claude-agent-acp@latest" --fetch-timeout=120000 --fetch-retries=0
```

**Alternative:** Check the [latest adapter release](https://github.com/agentclientprotocol/claude-agent-acp/releases/latest). Choose the windows-x64 or windows-arm64 ZIP archive and verify that it contains `claude-agent-acp.exe` and `claude.exe`.

### 3.3 macOS

For npm installations, check the toolchain and installation prefix with `node --version`, `npm --version`, and `npm prefix -g`. If you use Rosetta or have multiple Node.js installations, check the runtime architecture with `node -p "process.arch"`.

If only the AI sandbox prevents writes to the target directory, the assistant must request one-time installation access through its permission prompt before writing. Include the actual command, destination, and PATH changes. For example:

> May I install the missing components of the standalone Claude Code CLI and ACP adapter with one-time permission? Command: [actual command]. Destination: [actual path]. PATH changes: [startup file and directory to add, or none].

Once approved, perform only the requested operation. If approval is declined or the tool cannot request one-time access, install from your terminal and let the assistant repeat Section 2. If the account itself lacks write access, prefer a writable user directory or an official standalone package if available. For persistent permission errors or OS blocks, see Section 6.

#### Step 1: Standalone CLI

```bash
npm install -g @anthropic-ai/claude-code@latest --fetch-timeout=120000 --fetch-retries=0
```

**Alternative:** If Homebrew is installed, use `brew install --cask claude-code`. Alternatively, run `curl -fsSL https://claude.ai/install.sh -o install.sh` in a new empty directory and, after the download succeeds, run `bash ./install.sh`.

#### Step 2: ACP adapter

```bash
npm install -g @agentclientprotocol/claude-agent-acp@latest --fetch-timeout=120000 --fetch-retries=0
```

**Alternative:** Check the [latest adapter release](https://github.com/agentclientprotocol/claude-agent-acp/releases/latest). Select darwin-arm64 or darwin-x64 and check execute permissions on `claude-agent-acp` and `claude`.

### 3.4 Linux

Run `node --version`, `npm --version`, and `npm prefix -g` to check the toolchain and installation prefix.

#### Step 1: Standalone CLI

```bash
npm install -g @anthropic-ai/claude-code@latest --fetch-timeout=120000 --fetch-retries=0
```

**Alternative:** Run `curl -fsSL https://claude.ai/install.sh -o install.sh` in a new empty directory. After the download succeeds, run `bash ./install.sh`. See the [official installation guide](https://code.claude.com/docs/en/setup).

#### Step 2: ACP adapter

```bash
npm install -g @agentclientprotocol/claude-agent-acp@latest --fetch-timeout=120000 --fetch-retries=0
```

**Alternative:** Check the [latest adapter release](https://github.com/agentclientprotocol/claude-agent-acp/releases/latest). Match the architecture and libc (glibc or musl). On Alpine, also check `libgcc` and `libstdc++`.

### 3.5 All platforms: Verify the installation

From outside the installation directory, run both commands separately:

```text
claude --version
claude-agent-acp --version
```

If forwarding is supported, also run `claude-agent-acp --cli --version` to check the CLI used by the adapter. Go to Section 4 when both commands work and the adapter can start its CLI.

If a command is missing, see Appendix A. For dependency or startup failures, see Section 6. If only one component is installed, report "Partially complete" and identify what is missing.

## 4. Sign in and check authentication

Both the standalone CLI and the ACP adapter must run. Proceed to Section 5 only after confirming authorization for the Claude Code executable that `claude-agent-acp` actually uses.

**Check the runtime used by Insight first.** If the adapter supports `--cli` forwarding, run `claude-agent-acp --cli auth status --text` under the same account and with the same configuration as the Insight service. Do not sign in again if authorization is valid. If you are signed out or authorization has expired, run the following command yourself. Authorize in the browser and check the status again. For enterprise accounts, follow your organization's procedure.

```text
claude-agent-acp --cli auth login
```

If forwarding is unavailable, identify the actual executable as described in Section 2, including any override set by `CLAUDE_CODE_EXECUTABLE`. Replace the command name in `claude auth status --text` and `claude auth login` with the absolute path to that `claude` executable. Check the OS account and `CLAUDE_CONFIG_DIR`. See the [official authentication guide](https://code.claude.com/docs/en/authentication).

**Record terminal status separately.** Check the standalone CLI with `claude auth status --text`. If the adapter's runtime is authorized, continue with panel verification even if the standalone CLI is signed out. To sign in for terminal use, run `claude auth login` yourself. A signed-in standalone CLI does not prove that a different authentication environment is authorized.

**When to pause:** If the adapter's runtime lacks authorization, its authorization has expired, or it returns `Authentication required`, pause panel verification until the user authenticates. If its status is uncertain, make one read-only check of the program, account, and configuration environment. If still unclear, report "Authorization unconfirmed" and ask the user. If they defer authorization, report "Partially complete: awaiting authentication." Resume here without reinstalling or repeatedly creating sessions.

## 5. Verify the connection yourself in MindStudio Insight

When both executables work and the adapter's runtime is authorized, the assistant sends you the instructions and test message below. Perform the panel steps yourself while the assistant waits for your feedback.

> Refresh the Agent list in the Insight sidebar. Check the **Claude Code** probe for this refresh as described in Appendix B. Once you confirm `available` and select the matching default entry, start a new session and send the test message below. Report the probe status, selected entry, and actual reply. If the source is unclear, say so. Do not add a custom agent.
>
> **PATH changes:** Refresh the Agent list first. If the probe found the agent, no restart is needed. Otherwise, check the running service's `PATH` as described in Appendix A. Restart only if the service still uses the old environment and the updated environment resolves the default command. In that case, save your work, fully quit the desktop app, manually reopen Insight from the new environment, and refresh again.

Insight may remember the selected agent. Note the previous selection so you can switch back after verification.

1. Wait for pending messages and permission requests to finish. Click **Refresh agents** in the sidebar's Agent menu, note the time, and wait for the refresh to finish.
2. Check the `ACP agent refresh probe` log for this instance and refresh (Appendix B). The default command passes the probe only if the command and arguments for `claude-code` match and `status` is `available`. The UI message "This agent has been automatically detected" is not proof. If the record is missing or the status is `skipped_configured`, report "Auto-discovery unconfirmed" and pause. For other failures, see Appendix B.
3. Check **Claude Code** in **Agent settings** and rule out a custom entry with the same name. If the entry is missing, disabled, or ambiguous, preserve the configuration, report "Auto-discovery unconfirmed," and see Section 6. Otherwise, select the default entry in the sidebar and confirm that the active agent is **Claude Code**.
4. Start a new session and send this test message:

```text
Do not call any tools. Reply with exactly this text: MSINSIGHT_CLAUDE_CODE_OK
```

A reply of `MSINSIGHT_CLAUDE_CODE_OK` confirms only that this session works. Report success only if the standalone CLI and ACP adapter both work, the current probe passed, the matching default entry was selected, the new session returned the expected reply, and the agent definitions were unchanged. Share only a redacted summary of any errors.

## 6. Troubleshooting

### What if the enterprise mirror lacks platform dependencies?

The standalone CLI uses `postinstall` to install the native binary from a platform-specific optional dependency. If the command fails after npm installation, run `npm config get omit` and `npm config get ignore-scripts` (use `npm.cmd` on Windows).

| Failure | Check | Action |
| --- | --- | --- |
| Standalone `claude --version` fails | CLI platform dependencies and `postinstall` | Ask the administrator to check the matching `@anthropic-ai/claude-code-*` package or use the official native installation. |
| Adapter version prints but supported `--cli --version` forwarding fails | Rule out an external CLI override, then check SDK platform dependencies. | Ask the administrator to check the mirror for `@anthropic-ai/claude-agent-sdk-*` packages. Do not reinstall the global `claude` CLI. |
| Offline target lacks the adapter | Standalone adapter archive for the platform in Section 3 | Transfer the complete archive from a connected machine, verify it, and extract both executables together. Do not copy just one file. |

### What if the npm download fails?

In Section 3, `--fetch-timeout=120000` sets a 120-second timeout per HTTP request, and `--fetch-retries=0` disables npm's automatic retries. The timeout does not cover the entire installation or downloads initiated by install scripts.

In Windows PowerShell, replace `npm` with `npm.cmd` in the following commands.

1. **Identify the cause.** For `ENOTFOUND` or `EAI_AGAIN`, check the hostname and DNS. For `ETIMEDOUT` or `ECONNRESET`, check network and proxy connectivity. HTTP 407 indicates a proxy authentication issue. For 401/403, check access to the registry. For TLS errors, check the certificate chain. If only the platform package is missing, check the mirror and optional dependencies.
2. **Check the cache.** Run `npm cache ls @agentclientprotocol/claude-agent-acp` for the adapter or `npm cache ls @anthropic-ai/claude-code` for the standalone CLI. A cache hit does not guarantee that all dependencies are present or that the release is current. Keep the cache so npm can reuse valid entries.
3. **Retry the download.** Confirm the previous operation has ended and the component is still missing. Retry once connectivity returns, or append `--registry=<registry-url>` to the install command, replacing the placeholder with the mirror URL. If the cache contains the latest stable release, add `--prefer-offline` to prefer cached data. Missing items still require a network connection. These flags apply only to this invocation.
4. **Use a release archive.** If npm remains unavailable, choose the native CLI or standalone adapter package for your OS in Section 3. For an offline machine, transfer the complete matching archive from a connected machine.

### Why does the panel request authorization when I am already signed in at the command line?

The adapter may use its bundled copy of Claude Code. Identify the actual executable in Section 2, then check sign-in for the account running it.

If ACP initialization fails, check whether `CLAUDE_AGENT_ACP_PROTOCOL=v2` forces a protocol version incompatible with Insight's v1 client.

### macOS: Why can I run the command in a terminal but Insight cannot start the agent?

| Symptom | Next step |
| --- | --- |
| `command not found` or `not_found` | Compare the paths to `claude-agent-acp` and `node` in your terminal and login shell (Appendix A). Check for aliases, version managers, and outdated paths. |
| `Bad CPU type in executable` | Check the actual binary with `file -L`. Review the Apple silicon, Intel, and Rosetta instructions in Section 2. |
| `Permission denied` or `Operation not permitted` | Use `ls -l` to check execute permissions and link targets. Check access to the parent directory. Request permission under Section 3 only if the assistant's sandbox is the sole restriction. |
| The developer cannot be verified or the app is blocked | Verify the official source and handle the OS prompt yourself using [Apple's Gatekeeper guidance](https://support.apple.com/en-us/102445). Approving the assistant's installation request does not grant OS authorization. |

### What if the agent is still missing after a refresh?

Follow Appendix A to check whether the Insight service can resolve `claude-agent-acp` by name. A new terminal and a running service can have different PATH values. Refresh the Agent list after correcting the issue. If the agent is still missing, check the probe results in Appendix B and report the failing step.

### What if a name conflicts or the probe was skipped?

A custom entry with the same name can hide the default entry. Even with different names, identical commands and arguments can cause Insight to skip the probe while still showing the default agent as available. Leave existing entries intact. Do not copy, rename, or delete them. If the current log shows `skipped_configured` or the selection cannot be verified, report "Auto-discovery unconfirmed" and explain the conflict, even if a session works.

### Why can I select the agent but not send a message?

Use the reported error to diagnose the problem instead of repeatedly reinstalling or switching providers.

| Symptom | Action |
| --- | --- |
| The adapter's runtime is signed out, authorization has expired, or it returns `Authentication required` | Pause and return to Section 4. Resume after the user authenticates. |
| Signed in, but the model is unavailable or access is denied | Check your account, organization, and model permissions. Contact your administrator if access is needed. Do not automatically switch accounts or models. |
| Quota exhausted or rate limit reached | Stop sending messages. Check the quota yourself or wait as directed by the service. Do not retry or purchase credit automatically. |
| Network timeout or proxy refusal | Check the model endpoint, connectivity, and proxy settings in the service environment. |
| "The Agent is busy. Wait for the current message or permission request to finish." (`agent_busy`) | Refresh when the current request finishes. |
| ACP initialization timed out | See Appendix B for startup diagnostics. |

If the cause remains unclear, the assistant should list the completed steps, summarize the error with sensitive details removed, and wait for you to confirm the next action.

## 7. Uninstall and restore previous settings

If you cancel sign-in, you can keep the installed components and resume at Section 4. To roll back, revert only the environment changes made during this installation, then recheck your existing sessions.

For standalone packages, remove only newly added files. Uninstall a native CLI through its original channel. For a new npm installation, remove the adapter with `npm uninstall -g @agentclientprotocol/claude-agent-acp` or the standalone CLI with `npm uninstall -g @anthropic-ai/claude-code` as needed (use `npm.cmd` on Windows). Keep the CLI if `CLAUDE_CODE_EXECUTABLE` still points to it. Preserve existing sign-ins.

## Appendix A: Check and repair PATH

Check `claude` and `claude-agent-acp` separately. Automatic discovery requires `claude-agent-acp` to run directly. Having only the standalone CLI is insufficient.

| Terminal | Check the environment | Locate all matching commands |
| --- | --- | --- |
| Windows PowerShell | `[Environment]::OSVersion.Version`, `[Runtime.InteropServices.RuntimeInformation]::OSArchitecture` | `where.exe claude-agent-acp`, `where.exe claude`. Use `Get-Command claude-agent-acp -All` to compare aliases and scripts. |
| macOS (Zsh / Bash) | `sw_vers -productVersion`, `uname -m` | `type -a claude-agent-acp`, `type -a claude` |
| Linux (Bash / Zsh) | `uname -sm`, `cat /etc/os-release` | `type -a claude-agent-acp`, `type -a claude` |

The terminal and desktop app may resolve different files. Check each installed version by absolute path. On Windows, check .cmd and .exe files first. Insight uses cmd.exe /c for bare command names. On macOS/Linux, Insight launches executables directly without expanding shell aliases or the tilde.

For npm installations, check the directory returned by `npm.cmd prefix -g` on Windows, or the `bin` subdirectory of the prefix returned by `npm prefix -g` on macOS/Linux. Verify that the executable exists. If the launcher requires Node.js, the service must also be able to find `node`. For standalone packages, check the directory containing the actual executable.

1. **Check command resolution.** In an empty directory outside the installation directory, run `where.exe claude-agent-acp` and `cmd.exe /c claude-agent-acp --version` on Windows, or `type -a claude-agent-acp` and `claude-agent-acp --version` on macOS/Linux. If the path and version are correct, leave PATH unchanged. If an older version takes precedence, check the order of directories in PATH.
2. **Add a missing directory.** Append the executable's directory to PATH in a temporary child process and repeat step 1. If the test passes, persist the missing entry as described next, preserving the order of existing entries. Otherwise check dependencies and file permissions.
3. **Persist the PATH change:**
   - Windows: Compare user and system PATH entries, splitting on semicolons and ignoring case and trailing separators. Append the directory to the user Path only if it is missing from both. Preserve variable references. Do not write the entire process `$env:Path` back to the user Path or modify the system Path.
   - macOS: Check the login shell as described below. Add the missing directory once to a user startup file that the shell actually loads. Avoid duplicate entries.
   - Linux: For shell launches, deduplicate colon-separated entries before updating the user's startup file. For desktop, service, or container launches that do not read that file, check the actual launch environment.
4. **Verify again.** Open a new terminal in the updated environment and repeat step 1. If the wrong command still resolves, compare the OS account used by the terminal with the one running Insight. Once the command works, complete authentication and refresh the list as described in Sections 4 and 5. To roll back, remove only the PATH entries or startup lines added during this installation.

### Should I refresh or restart Insight?

Refreshing triggers a new probe but does not reload the user's PATH. Check the current probe result before investigating the service environment.

- **The current probe returned `available`:** No restart is necessary. Follow Section 5 to verify the selected entry and the actual reply.
- **The service PATH includes the installation directory:** A refresh usually suffices. If you still see `not_found`, check the resolved path of `claude-agent-acp`, the order of duplicate commands, execute permissions, and dependencies. A directory in PATH does not guarantee a working command.
- **The service PATH lacks the installation directory:** If a new terminal cannot find the command either, fix the persistent PATH first. If the service still uses the old environment and the new one resolves the command, the user should manually restart the desktop app and refresh as described in Section 5. For remote, container, or JupyterLab deployments, check the server environment. Reopening the browser will not change the service PATH.
- **The service environment is unknown or the probe reports a different status:** Check the current log in Appendix B. Diagnose timeouts, protocol errors, and `skipped_configured` separately. Do not recommend a restart by default.

Identify the Agent service PID for this instance using Appendix B. Compare only its PATH directories and their order. Preserve spaces in paths. Do not display or paste the entire process environment.

- Linux: If you have read access, replace the example PID below with the actual PID. The command extracts only the initial PATH. Later changes may not appear here.
- macOS: Use a local process diagnostic tool that can show PATH separately. The login shell check below approximates startup conditions but does not prove that the running service inherited the same PATH.

```bash
# Linux only: replace 12345 with the verified Agent service PID first
pid=12345
grep -az '^PATH=' "/proc/$pid/environ" | tr '\000' '\n'
```

### macOS: Check the login shell only if the terminal and panel disagree

At startup, the Insight desktop app loads the environment from an interactive login shell and waits up to 10 seconds. Run `command -v claude-agent-acp` in the current terminal, then use the following approximation of Insight's startup environment. This example works with Zsh or Bash and uses an external lookup command to exclude interactive aliases.

```bash
/usr/bin/env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" \
  PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL="${SHELL:-/bin/zsh}" \
  "${SHELL:-/bin/zsh}" -lic 'cd "$HOME" && /usr/bin/which -a claude-agent-acp node'
```

The default Homebrew prefix is `/opt/homebrew` on Apple silicon and `/usr/local` on Intel. Use `brew --prefix` to check the actual prefix. Global npm commands usually reside in `$(npm prefix -g)/bin`. For standalone packages that do not require system Node.js, check only the target command. If you use nvm, ensure the login shell loads nvm and selects the Node version used to install the package. Do not add directories for other architectures or obsolete versions to PATH.

If the login shell cannot find the command, check `~/.zprofile` and `~/.zshrc` for Zsh or the login file actually loaded by Bash. Back it up, then add the missing directory to one effective file only. If both environments find the command but the first match differs, check versions and PATH order before reinstalling. Running `export PATH=...` in one terminal does not change the environment of a running Insight instance.

If shell startup hangs or takes more than 10 seconds, check startup files for interactive prompts, network calls, and slow initialization. On timeout, the desktop app keeps its inherited environment. After fixing the issue, refresh and verify manually as described in Sections 5 and 6.

The JupyterLab plugin caches the login shell environment. Check the server's environment, not the Mac running the browser.

## Appendix B: Automatic discovery and ACP diagnostics

### How do I find the log without a GUI?

On macOS and Linux, the desktop app writes logs to `~/.mindstudio_insight/` under the account running the service by default. For JupyterLab, look on the server under the service account. If the service was started with `--path`, use that directory instead. `--port` identifies the Agent service port, not the browser or Profiler service port.

On the macOS or Linux host running the service, you or the assistant can use the following command to find candidate instances for the current account. It matches the standard desktop and JupyterLab launch arguments and prints only the PID, log directory, and port. Directory names may contain spaces.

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

Look for `insight_web_agent_YYYYMMDD_<port>.log` in the corresponding directory. For example, for port `9001`, look only at files ending in `_9001.log`. If several instances match, ask the user to refresh once and identify the instance by the time and newly written records. Do not rely on the newest file, file date, or example port alone. If the command returns nothing, check the default directory or startup arguments. If the instance remains unclear, report "Auto-discovery unconfirmed."

### How do I verify the probe for this refresh?

1. On the desktop, choose **Help > Show Log in Explorer** and locate `insight_web_agent_YYYYMMDD_<port>.log`. Without a GUI, use the previous section to find the file.
2. Search for `ACP agent refresh probe:`. Match the refresh time and instance port. Log timestamps use UTC; the filename uses the local date when the service started. If there were multiple refreshes, match the newly appended probe to the subsequent `ACP agent refresh completed` entry. Neither old records nor a startup `ACP agent discovery probe` entry counts as evidence for this refresh.
3. Check these fields in the same probe record (only relevant fields are shown):

```text
ACP agent refresh probe: {"id":"claude-code","name":"Claude Code","command":"claude-agent-acp","args":[],"status":"available"}
```

`available` means the ACP v1 initialization probe passed when Insight launched `claude-agent-acp`. Verify the actual selection in Section 5 as well. If the log is missing, the instance is ambiguous, or the record cannot be tied to this refresh, report "Auto-discovery unconfirmed." A standalone handshake, a selectable entry, or a working conversation cannot replace this evidence.

| Status | Next step |
| --- | --- |
| not_found | Check the service account, PATH, and resolved executable. |
| timeout | The default timeout is 3 seconds. Check for a cold start, dependency downloads, or a blocking prompt. Address the cause and retry once. |
| initialization_failed / invalid_response | Check arguments, dependencies, protocol version, and non-protocol text on stdout. |
| skipped_configured | An existing definition uses the same command and arguments. No probe ran for this target. Preserve the configuration and report "Auto-discovery unconfirmed" with the reason for the conflict. |

### Run a separate ACP probe only to isolate a failure

A normal installation needs no standalone handshake. Run this check only if the user has confirmed valid authorization for the Claude Code runtime used by the adapter and you need to isolate a startup or protocol failure. If the runtime is signed out, authorization has expired, or its status is unknown, return to Section 4. Do not start `claude-agent-acp`.

In an empty directory, start a temporary process with the default command `claude-agent-acp`. Write the following line followed by a newline to stdin. Keep stdin open and read stdout and stderr separately.

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false,"auth":{"terminal":false}},"clientInfo":{"name":"insight-web-agent-discovery","version":"0.1.0"}}}
```

Find the response with ID 1 on stdout. Check that it has no `error` field, that `result` is an object, and that the protocol version is compatible. Record the elapsed time and use a 3000 ms timeout. On completion or timeout, close only the temporary probe process you started.

A successful handshake does not prove that a session is authorized. The user verifies a real conversation in Section 5. If you cannot perform a standalone test, report "Independent probe not verified."

## Appendix C: Instructions for AI assistants

**Verification responsibilities:** Check the installation environment, command paths, and ACP support. Help interpret the current probe log and provide panel instructions. The user signs in, refreshes the list, selects the agent, creates a session, and sends the test message. Wait for their feedback; do not operate Insight on their behalf. Run a standalone handshake only when the conditions in Appendix B are met.

1. Confirm the target is Claude Code and check the end marker. If the document is inaccessible, incomplete, or fails certificate validation, ask for the complete file as an attachment. Do not skip certificate validation. Reuse working components and preserve existing settings and models.
2. Identify the OS running the Insight service. Follow only common and matching platform steps. Skip checks, approvals, commands, and troubleshooting for other platforms. Install both the standalone CLI and ACP adapter by default without asking whether to install the standalone CLI. Follow the platform's sandbox approval procedure. Do not probe CDNs in advance; diagnose errors only if they occur.
3. Follow Section 4 to check authorization for the runtime used by `claude-agent-acp` first. If authorized, continue guiding the user even if the standalone CLI is signed out. Report both statuses separately. If the runtime is unauthorized or its status is unclear, wait for the user.
4. Use automatic discovery only. Preserve the existing agent definitions. Give the user the steps and test message in Section 5 and wait for them to verify the connection in the panel.
5. If both components pass Section 3.5 and the adapter's runtime is authorized, report "Installed; awaiting user verification" until the user responds. Report "Partially complete" if either component is missing. Report success only when all Section 5 conditions are met. If you cannot confirm `available` for this refresh, the probe was skipped, or the selection is unclear, report "Auto-discovery unconfirmed." For other failures, state the last successful step, cause, and next action.

```text
Claude Code: Success / Partially complete / Waiting for user action / Failed
OS, standalone claude path and version:
claude-agent-acp path, version, and result of the bundled CLI check:
PATH checks, scope of changes, and verification results:
Components added, preserved, or restored (list changes only, not configuration contents):
Adapter runtime authentication (no credentials):
Standalone CLI sign-in status (report separately, no credentials):
Refresh time, probe status for claude-code, and whether the command matched claude-agent-acp:
Selected entry and source (as reported by the user):
Insight agent definitions unchanged:
Standalone ACP probe and elapsed time (only after the user confirms authentication and only if needed; give the reason if skipped):
Insight verification (based on user feedback; if none, report "Awaiting user verification"):
Blocker, next step, and person responsible:
```

**End of guide: Claude Code**
