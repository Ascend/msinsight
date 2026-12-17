# Connect OpenCode to MindStudio Insight

MindStudio Insight uses the Agent Client Protocol (ACP) to connect to third-party agents. This guide covers installing and configuring OpenCode and verifying the connection in Insight.

> **Use automatic discovery only.** Insight looks for OpenCode by running `opencode acp`. Both the user and the assistant must leave Insight agent definitions unchanged. Do not bypass discovery through configuration files, the UI, or an API. If definitions conflict, preserve them and report the conflict.

OpenCode has built-in ACP support. No separate adapter is needed. If you can chat in a terminal but Insight cannot find OpenCode, check whether the CLI resolved by the desktop process supports `acp`.

| Item | Details |
| --- | --- |
| Product | MindStudio Insight with the Agent panel |
| Operating systems | Windows, macOS, Linux |
| ACP support | Built into the CLI |
| Default discovery command | `opencode acp` (standard input/output) |

## 1. Quick start

**Install with an AI assistant (recommended).** Send the following prompt to an assistant that can run commands in the target environment. You do not need to clone the repository or install a skill.

The assistant installs only missing components and preserves your settings and models. If the link is inaccessible or certificate validation fails, provide the complete Markdown file as an attachment. Sign in, refresh the list, and verify the session yourself.

```text
Follow https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/en/install_guide/agents/opencode.md to install the OpenCode CLI and verify its built-in ACP support.
```

### Recommended workflow

Choose the OS running the Insight service: **Windows (check 2.1, install 3.2), macOS (check 2.2, install 3.3), or Linux (check 2.3, install 3.4)**. Follow the common steps and only the checks, approvals, installation instructions, and troubleshooting steps for that OS.

1. **Check the existing installation** (Section 2). Run `opencode --version` and `opencode acp --help` on the machine and under the account running the Insight service. If the ACP help appears, skip to Section 4.
2. **Install missing components** (Section 3). Choose the method for your OS in Section 3.1. After installing the CLI, verify it in Section 3.5.
3. **Check authentication** (Section 4). Confirm that the provider is connected and the target model is available. If sign-in is required, the assistant waits for you to authorize access.
4. **Verify the connection** (Section 5). Refresh the list, check the probe log for this refresh as described in Appendix B, confirm which entry is selected, and test a new session. The assistant provides the steps and test message, then waits for your feedback.

Use the npm package or official release for a normal installation. There is no need to test mirrors, probe CDN URLs, inspect installer source code, or perform a separate ACP handshake first. Use Section 6 only if a step fails.

## 2. Check the installation environment

Run the checks on the system and under the account running the Insight Agent service. With WSL, containers, JupyterLab, or remote deployments, this may differ from the assistant's environment. If the target is unclear, the assistant should ask the user first.

Complete the checks for your platform, then go to Section 2.4. If several versions are installed, check each using its absolute path. Skip checks you have already completed.

### 2.1 Windows

In PowerShell, run `where.exe opencode`. To check how the desktop app resolves the command, run `cmd.exe /c opencode --version` after locating it. A native Windows service needs a Windows executable.

### 2.2 macOS

In Zsh or Bash, run `type -a opencode`.

To select a package or troubleshoot an architecture mismatch, run `sw_vers -productVersion` and `uname -m`. If the architecture is `x86_64`, run `/usr/sbin/sysctl -n sysctl.proc_translated 2>/dev/null`. A result of `1` means the terminal is running under Rosetta. Do not select an Intel build based on the architecture string alone. Check **About This Mac**: prefer ARM64 for Apple silicon and x64 for Intel.

The standalone package does not require Node.js. Intel Macs must meet the upstream AVX requirement. If AVX2 is unavailable, choose a compatible baseline build as described in the official instructions.

### 2.3 Linux

In Bash or Zsh, run `type -a opencode`. When selecting a package, check the architecture with `uname -m`. If there are separate glibc and musl builds, check the C library with `ldd --version`.

### 2.4 All platforms: Check the default commands

Under the target account, check the CLI version and ACP help:

```text
opencode --version
opencode acp --help
```

- **ACP help appears:** Keep this version, skip installation, and go to Section 4. When run by itself, `opencode acp` waits for standard input. It does not display a welcome message.
- **Only the desktop app is installed or the command is missing:** Check the download directory, version manager, and desktop PATH. If you find the executable, test it by absolute path instead of installing a second copy.
- **The version prints but acp is missing:** Check the subcommands with `opencode --help`. Compare the versions and help output of executables with the same name. If an upgrade is necessary, check its impact and use the original installation channel. `opencode serve` starts a different service and cannot replace ACP.

If the command is missing after a previous installation, check Appendix A first. Skip Section 3 if the checks pass.

## 3. Install the OpenCode CLI

### 3.1 All platforms: Choose an installation method

OpenCode has built-in ACP support, so you only need the CLI. The npm installation uses optional platform packages and a `postinstall` script.

1. If a previous installation was interrupted, repeat Section 2.4 to identify working components. Follow Section 3.2 for Windows, 3.3 for macOS, or 3.4 for Linux. Then go directly to Section 3.5.
2. Install the latest stable release of each missing component using one method only. Prefer npm. Check the [CLI package requirements](https://registry.npmjs.org/@opencode/cli/latest), write access to the global installation directory, and availability of optional platform dependencies. Insight's bundled Node.js runtime is for its internal service only.
3. If npm is unavailable, use the alternative for your OS. Extract official release archives into a new directory under your user account. For offline installations, transfer the complete archive from a connected machine. If installation fails, check Section 6 before retrying.

### 3.2 Windows

In PowerShell, run `node --version`, `npm.cmd --version`, and `npm.cmd prefix -g` to check the toolchain and installation prefix.

Installation with npm has been tested on Windows x64. However, the [official installation page](https://opencode.ai/docs/) states that Windows package managers are not supported. For an officially supported method, use the Windows ZIP archive.

```powershell
npm.cmd install -g "@opencode/cli@latest" --fetch-timeout=120000 --fetch-retries=0
```

**Alternative:** Get the standalone package from the [OpenCode download page](https://opencode.ai/docs/). Choose the ARM64 or x64 Windows ZIP archive and check for `opencode.exe`. A WSL installation cannot replace a native Windows installation. On x64, check the CPU requirements. Use a baseline build if AVX2 is the only missing feature.

### 3.3 macOS

For npm, check the toolchain and installation prefix with `node --version`, `npm --version`, and `npm prefix -g`. If you use Rosetta or have multiple Node.js installations, check the runtime architecture with `node -p "process.arch"`. If npm is unavailable, use the official standalone package.

If only the AI sandbox prevents writes to the target directory, the assistant must request one-time installation access through its permission prompt before writing. Include the actual command, destination, and PATH changes. For example:

> May I install the OpenCode CLI with one-time permission? Command: [actual command]. Destination: [actual path]. PATH changes: [startup file and directory to add, or none].

Once approved, perform only the requested operation. If approval is declined or the tool cannot request one-time access, install from your terminal and let the assistant repeat Section 2. If the account itself lacks write access, prefer a writable user directory or an official standalone package if available. For persistent permission errors or OS blocks, see Section 6.

```bash
npm install -g @opencode/cli@latest --fetch-timeout=120000 --fetch-retries=0
```

**Alternative:** Download the standalone package from the [OpenCode download page](https://opencode.ai/docs/). Choose the Apple silicon or Intel build as described in Section 2.2 and check that `opencode` is executable. On x64, check the CPU requirements. Use a baseline build if AVX2 is the only missing feature.

### 3.4 Linux

Run `node --version`, `npm --version`, and `npm prefix -g` to check the toolchain and installation prefix.

```bash
npm install -g @opencode/cli@latest --fetch-timeout=120000 --fetch-retries=0
```

**Alternative:** Get the standalone package from the [OpenCode download page](https://opencode.ai/docs/). Match the architecture and C library (glibc or musl), and check that the mount permits execution. On x64, check the CPU requirements. Use a baseline build if AVX2 is the only missing feature.

### 3.5 All platforms: Verify the installation

Run `opencode --version` and `opencode acp --help` to check the version and ACP subcommand. If both checks pass, go to Section 4. For a missing command, see Appendix A. For platform dependency or startup errors, see Section 6.

## 4. Sign in and check authentication

In OpenCode, confirm that the intended provider is connected and the model is available. Skip sign-in if authorization is still valid. Otherwise, the assistant pauses while you enter `/connect` in the terminal UI or run the following command. For an enterprise account, follow your organization's sign-in procedure.

```text
opencode auth login
```

**Model available in the terminal but missing from the panel?** Compare the OS accounts, working directories, and model names. Project settings may override the user-level `~/.config/opencode/opencode.json` or `.jsonc` file. See [native ACP support](https://opencode.ai/docs/acp/) and [configuration precedence](https://opencode.ai/docs/config/).

**When to continue:** If you are signed out, authorization has expired, or you see `Authentication required`, the assistant must pause immediately. Resume only after you sign in and confirm. If the status is unclear, make one read-only check, then ask the user if necessary.

If you cancel or defer sign-in, report "Partially complete: awaiting authentication." Resume here next time. Do not reinstall or repeatedly attempt to create sessions.

## 5. Verify the connection yourself in MindStudio Insight

After installation and authorization, the assistant sends you the following instructions and test message. Perform the panel steps yourself while the assistant waits for your feedback.

> Refresh the Agent list in the Insight sidebar. Check the **OpenCode** probe for this refresh as described in Appendix B. Once you confirm `available` and select the matching default entry, start a new session and send the test message below. Report the probe status, selected entry, and actual reply. If the source is unclear, say so. Do not add a custom agent.
>
> **PATH changes:** Refresh the Agent list first. If the probe found the agent, no restart is needed. Otherwise, check the running service's `PATH` as described in Appendix A. Restart only if the service still uses the old environment and the updated environment resolves the default command. In that case, save your work, fully quit the desktop app, manually reopen Insight from the new environment, and refresh again.

Insight may remember the selected agent. Note the previous selection so you can switch back after verification.

1. Wait for pending messages and permission requests to finish. Click **Refresh agents** in the sidebar's Agent menu, note the time, and wait for the refresh to finish.
2. Check the `ACP agent refresh probe` log for this instance and refresh (Appendix B). The default command passes the probe only if the command and arguments for `opencode` match and `status` is `available`. The UI message "This agent has been automatically detected" is not proof. If the record is missing or the status is `skipped_configured`, report "Auto-discovery unconfirmed" and pause. For other failures, see Appendix B.
3. Check **OpenCode** in **Agent settings** and rule out a custom entry with the same name. If the entry is missing, disabled, or ambiguous, preserve the configuration, report "Auto-discovery unconfirmed," and see Section 6. Otherwise, select the default entry in the sidebar and confirm that the active agent is **OpenCode**.
4. Start a new session and send this test message:

```text
Do not call any tools. Reply with exactly this text: MSINSIGHT_OPENCODE_OK
```

A reply of `MSINSIGHT_OPENCODE_OK` confirms that this session works. Report success only if the current probe passed, the matching default entry was selected, the new session returned the expected reply, and the agent definitions were unchanged. Share only a redacted summary of any errors.

## 6. Troubleshooting

### Why is the native binary missing after npm installation?

OpenCode obtains the native binary through an optional dependency. The `postinstall` script selects the platform file. Run `npm config get omit` and `npm config get ignore-scripts` to check whether `optional` was excluded or install scripts were disabled. If your mirror lacks the matching `@opencode/cli-*` package, ask the administrator to check the mirror or use the standalone package in Section 3.

### What if the npm download fails?

In Section 3, `--fetch-timeout=120000` sets a 120-second timeout per HTTP request, and `--fetch-retries=0` disables npm's automatic retries. The timeout does not cover the entire installation or downloads initiated by install scripts.

In Windows PowerShell, replace `npm` with `npm.cmd` in the following commands.

1. **Identify the cause.** For `ENOTFOUND` or `EAI_AGAIN`, check the hostname and DNS. For `ETIMEDOUT` or `ECONNRESET`, check network and proxy connectivity. HTTP 407 indicates a proxy authentication issue. For 401/403, check access to the registry. For TLS errors, check the certificate chain. If only the platform package is missing, check the mirror and optional dependencies.
2. **Check the cache.** Run `npm cache ls @opencode/cli`. A cache hit does not guarantee that all dependencies are present or that the release is current. Keep the cache so npm can reuse valid entries.
3. **Retry the download.** Confirm the previous operation has ended and the component is still missing. Retry once connectivity returns, or append `--registry=<registry-url>` to the install command, replacing the placeholder with the mirror URL. If the cache contains the latest stable release, add `--prefer-offline` to prefer cached data. Missing items still require a network connection. These flags apply only to this invocation.
4. **Use a release archive.** If npm remains unavailable, follow the standalone installation instructions for your OS in Section 3. For an offline machine, transfer the complete archive for the target platform from a connected machine.

### Why is there no output after startup?

`opencode acp` waits for a client to send requests over standard input. Let Insight start it. Do not substitute `opencode serve`.

### macOS: Why can I run the command in a terminal but Insight cannot start the agent?

| Symptom | Next step |
| --- | --- |
| `command not found` or `not_found` | Compare the paths to `opencode` and `node` in your terminal and login shell (Appendix A). Check for aliases, version managers, and outdated paths. |
| `Bad CPU type in executable` | Check the actual binary with `file -L`. Review the Apple silicon, Intel, and Rosetta instructions in Section 2. |
| `Permission denied` or `Operation not permitted` | Use `ls -l` to check execute permissions and link targets. Check access to the parent directory. Request permission under Section 3 only if the assistant's sandbox is the sole restriction. |
| The developer cannot be verified or the app is blocked | Verify the official source and handle the OS prompt yourself using [Apple's Gatekeeper guidance](https://support.apple.com/en-us/102445). Approving the assistant's installation request does not grant OS authorization. |

### What if the agent is still missing after a refresh?

Follow Appendix A to check whether the Insight service can resolve `opencode` by name. A new terminal and a running service can have different PATH values. Refresh the Agent list after correcting the issue. If the agent is still missing, check the probe results in Appendix B and report the failing step.

### What if a name conflicts or the probe was skipped?

A custom entry with the same name can hide the default entry. Even with different names, identical commands and arguments can cause Insight to skip the probe while still showing the default agent as available. Leave existing entries intact. Do not copy, rename, or delete them. If the current log shows `skipped_configured` or the selection cannot be verified, report "Auto-discovery unconfirmed" and explain the conflict, even if a session works.

### Why can I select the agent but not send a message?

Use the reported error to diagnose the problem instead of repeatedly reinstalling or switching providers.

| Symptom | Action |
| --- | --- |
| Signed out, authorization expired, or `Authentication required` | Pause and return to Section 4. Resume after the user completes authentication. |
| Signed in, but the model is unavailable or access is denied | Check your account, organization, and model permissions. Contact your administrator if access is needed. Do not automatically switch accounts or models. |
| Quota exhausted or rate limit reached | Stop sending messages. Check the quota yourself or wait as directed by the service. Do not retry or purchase credit automatically. |
| Network timeout or proxy refusal | Check the model endpoint, connectivity, and proxy settings in the service environment. |
| "The Agent is busy. Wait for the current message or permission request to finish." (`agent_busy`) | Refresh when the current request finishes. |
| ACP initialization timed out | See Appendix B for startup diagnostics. |

If the cause remains unclear, the assistant should list the completed steps, summarize the error with sensitive details removed, and wait for you to confirm the next action.

## 7. Uninstall and restore previous settings

If you cancel sign-in, you can keep the installed components and resume at Section 4. To roll back, revert only the environment changes made during this installation, then recheck your existing sessions.

For a standalone installation, remove only newly added files that are not in use elsewhere. For a new npm installation, run `npm.cmd uninstall -g @opencode/cli` on Windows or `npm uninstall -g @opencode/cli` on macOS/Linux. Preserve existing models and sessions.

## Appendix A: Check and repair PATH

| Terminal | Check the environment | Locate all matching commands |
| --- | --- | --- |
| Windows PowerShell | `[Environment]::OSVersion.Version`, `[Runtime.InteropServices.RuntimeInformation]::OSArchitecture` | `where.exe opencode`. Use `Get-Command opencode -All` to compare aliases and scripts. |
| macOS (Zsh / Bash) | `sw_vers -productVersion`, `uname -m` | `type -a opencode` |
| Linux (Bash / Zsh) | `uname -sm`, `cat /etc/os-release` | `type -a opencode` |

The terminal and desktop app may resolve different files. Check each installed version by absolute path. On Windows, check .cmd and .exe files first. Insight uses cmd.exe /c for bare command names. On macOS/Linux, Insight launches executables directly without expanding shell aliases or the tilde.

For npm installations, check the directory returned by `npm.cmd prefix -g` on Windows, or the `bin` subdirectory of the prefix returned by `npm prefix -g` on macOS/Linux. Verify that the executable exists. If the launcher requires Node.js, the service must also be able to find `node`. For standalone packages, check the directory containing the actual executable.

1. **Check command resolution.** In an empty directory outside the installation directory, run `where.exe opencode` and `cmd.exe /c opencode --version` on Windows, or `type -a opencode` and `opencode --version` on macOS/Linux. If the path and version are correct, leave PATH unchanged. If an older version takes precedence, check the order of directories in PATH.
2. **Add a missing directory.** Append the executable's directory to PATH in a temporary child process and repeat step 1. If the test passes, persist the missing entry as described next, preserving the order of existing entries. Otherwise check dependencies and file permissions.
3. **Persist the PATH change:**
   - Windows: Compare user and system PATH entries, splitting on semicolons and ignoring case and trailing separators. Append the directory to the user Path only if it is missing from both. Preserve variable references. Do not write the entire process `$env:Path` back to the user Path or modify the system Path.
   - macOS: Check the login shell as described below. Add the missing directory once to a user startup file that the shell actually loads. Avoid duplicate entries.
   - Linux: For shell launches, deduplicate colon-separated entries before updating the user's startup file. For desktop, service, or container launches that do not read that file, check the actual launch environment.
4. **Verify again.** Open a new terminal in the updated environment and repeat step 1. If the wrong command still resolves, compare the OS account used by the terminal with the one running Insight. Once the command works, complete authentication and refresh the list as described in Sections 4 and 5. To roll back, remove only the PATH entries or startup lines added during this installation.

### Should I refresh or restart Insight?

Refreshing triggers a new probe but does not reload the user's PATH. Check the current probe result before investigating the service environment.

- **The current probe returned `available`:** No restart is necessary. Follow Section 5 to verify the selected entry and the actual reply.
- **The service PATH includes the installation directory:** A refresh usually suffices. If you still see `not_found`, check the resolved path of `opencode`, the order of duplicate commands, execute permissions, and dependencies. A directory in PATH does not guarantee a working command.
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

At startup, the Insight desktop app loads the environment from an interactive login shell and waits up to 10 seconds. Run `command -v opencode` in the current terminal, then use the following approximation of Insight's startup environment. This example works with Zsh or Bash and uses an external lookup command to exclude interactive aliases.

```bash
/usr/bin/env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" \
  PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL="${SHELL:-/bin/zsh}" \
  "${SHELL:-/bin/zsh}" -lic 'cd "$HOME" && /usr/bin/which -a opencode node'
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
ACP agent refresh probe: {"id":"opencode","name":"OpenCode","command":"opencode","args":["acp"],"status":"available"}
```

`available` means the ACP v1 initialization probe passed when Insight launched `opencode acp`. Verify the actual selection in Section 5 as well. If the log is missing, the instance is ambiguous, or the record cannot be tied to this refresh, report "Auto-discovery unconfirmed." A standalone handshake, a selectable entry, or a working conversation cannot replace this evidence.

| Status | Next step |
| --- | --- |
| not_found | Check the service account, PATH, and resolved executable. |
| timeout | The default timeout is 15 seconds. Check for a cold start, dependency downloads, or a blocking prompt. Address the cause and retry once. |
| initialization_failed / invalid_response | Check arguments, dependencies, protocol version, and non-protocol text on stdout. |
| skipped_configured | An existing definition uses the same command and arguments. No probe ran for this target. Preserve the configuration and report "Auto-discovery unconfirmed" with the reason for the conflict. |

### Run a separate ACP probe only to isolate a failure

A normal installation needs no standalone handshake. Perform this check only if the user has confirmed valid authorization for the target provider and you need to isolate a startup or protocol failure. If the actual runtime is signed out, its authorization has expired, or its status is unknown, return to Section 4. Do not start `opencode acp`.

In an empty directory, start a temporary process with the default command `opencode acp`. Write the following line followed by a newline to stdin. Keep stdin open and read stdout and stderr separately.

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false,"auth":{"terminal":false}},"clientInfo":{"name":"insight-web-agent-discovery","version":"0.1.0"}}}
```

Find the response with ID 1 on stdout. Check that it has no `error` field, that `result` is an object, and that the protocol version is compatible. Record the elapsed time and use a 15000 ms timeout. On completion or timeout, close only the temporary probe process you started.

A successful handshake does not prove that a session is authorized. The user verifies a real conversation in Section 5. If you cannot perform a standalone test, report "Independent probe not verified."

## Appendix C: Instructions for AI assistants

**Verification responsibilities:** Check the installation environment, command paths, and ACP support. Help interpret the current probe log and provide panel instructions. The user signs in, refreshes the list, selects the agent, creates a session, and sends the test message. Wait for their feedback; do not operate Insight on their behalf. Run a standalone handshake only when the conditions in Appendix B are met.

1. Confirm the target is OpenCode and check the end marker. If the document is inaccessible, incomplete, or fails certificate validation, ask for the complete file as an attachment. Do not skip certificate validation. Reuse working components and preserve existing settings and models.
2. Identify the OS running the Insight service. Follow the common steps and those for that OS only. Skip checks, approvals, commands, and troubleshooting for other platforms. Follow Section 1 in order, handle sandbox permissions as specified for the target platform, and diagnose errors only after they occur. Do not probe CDNs in advance.
3. Check authentication as described in Section 4. If sign-in is needed, wait for the user to authenticate before continuing.
4. Use automatic discovery only. Preserve the existing agent definitions. Give the user the steps and test message in Section 5 and wait for them to verify the connection in the panel.
5. Until the user responds, report "Installed; awaiting user verification." Report success only if all conditions in Section 5 are met. If the probe was skipped, its status cannot be confirmed as `available`, or the selected entry is unclear, report "Auto-discovery unconfirmed." For other failures, state the last successful step, the cause, and the next action.

```text
OpenCode: Success / Partially complete / Waiting for user action / Failed
OS, resolved path, and version:
PATH checks, scope of changes, and verification results:
Components added, preserved, or restored (list changes only, not configuration contents):
Authentication status (no credentials):
Refresh time, probe status for opencode, and whether the command matched opencode acp:
Selected entry and source (as reported by the user):
Insight agent definitions unchanged:
Standalone ACP probe and elapsed time (only after the user confirms authentication and only if needed; give the reason if skipped):
Insight verification (based on user feedback; if none, report "Awaiting user verification"):
Blocker, next step, and person responsible:
```

**End of guide: OpenCode**
