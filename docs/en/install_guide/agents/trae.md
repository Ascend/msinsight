# Connect TRAE to MindStudio Insight

MindStudio Insight uses the Agent Client Protocol (ACP) to connect to third-party agents. This guide covers installing and configuring the TRAE CLI and verifying the connection in Insight.

> **Use automatic discovery only.** Insight looks for TRAE by running `traecli acp serve`. Both the user and the assistant must leave Insight agent definitions unchanged. Do not bypass discovery through configuration files, the UI, or an API. If definitions conflict, preserve them and report the conflict.

The TRAE CLI has built-in ACP support. If `traex` is installed, check whether Insight can find the compatibility command `traecli`. No separate ACP adapter is needed.

| Item | Details |
| --- | --- |
| Product | MindStudio Insight with the Agent panel |
| Operating systems | Windows, macOS, Linux |
| ACP support | Built into the CLI |
| Default discovery command | `traecli acp serve` (standard input/output) |

## 1. Quick start

**Install with an AI assistant (recommended).** Send the following prompt to an assistant that can run commands in the target environment. You do not need to clone the repository or install a skill.

The assistant installs only missing components and preserves your settings and models. If the link is inaccessible or certificate validation fails, provide the complete Markdown file as an attachment. Sign in, refresh the list, and verify the session yourself.

```text
Follow https://raw.gitcode.com/Ascend/msinsight/raw/msinsight2.0/docs/en/install_guide/agents/trae.md to install the Trae CLI and verify its built-in ACP support.
```

### Recommended workflow

Choose the OS running the Insight service: **Windows (check 2.1, install 3.2), macOS (check 2.2, install 3.3), or Linux (check 2.3, install 3.4)**. Follow the common steps and only the checks, approvals, installation instructions, and troubleshooting steps for that OS.

1. **Check the existing installation** (Section 2). Check `traecli` on the system and under the account running the Insight service. If it supports `acp serve`, skip to Section 4.
2. **Install missing components** (Section 3). Record existing commands and PATH as described in Section 3.1. Resolve any conflicts by choosing whether to keep or migrate existing commands before installation. Verify the result in Section 3.5.
3. **Check authentication** (Section 4). Run `traecli login status`. If you are signed out, the assistant prompts you to sign in and waits for you to authenticate before proceeding to session verification.
4. **Verify the connection** (Section 5). Refresh the list, check the probe log for this refresh as described in Appendix B, confirm which entry is selected, and test a new session. The assistant provides the steps and test message, then waits for your feedback.

A normal installation does not require a CDN connectivity test, installer source analysis, or a separate ACP handshake. Use Section 6 only if a step fails.

## 2. Check the installation environment

Run the checks on the system and under the account running the Insight Agent service. With WSL, containers, JupyterLab, or remote deployments, this may differ from the assistant's environment. If the target is unclear, the assistant should ask the user first.

Complete the checks for your platform, then go to Section 2.4. If several versions are installed, check each using its absolute path. Skip checks you have already completed.

### 2.1 Windows

In PowerShell, run `where.exe traecli` and `where.exe traex`. In `%LOCALAPPDATA%\Programs\TraeCLI\bin`, check that `traecli.cmd` points to the expected `traex.exe`. To check how the desktop app resolves the command, run `cmd.exe /c traecli --version`. A native Windows service requires a Windows executable.

### 2.2 macOS

In Zsh or Bash, run `type -a traecli` and `type -a traex`. Check `~/.local/bin` or the directory specified by `TRAECLI_INSTALL_DIR` or `XDG_BIN_HOME`. Inspect the `traecli` compatibility symlink and its target.

To select a package or troubleshoot an architecture mismatch, run `sw_vers -productVersion` and `uname -m`. If the architecture is `x86_64`, run `/usr/sbin/sysctl -n sysctl.proc_translated 2>/dev/null`. A result of `1` means the terminal is running under Rosetta. Do not select an Intel build based on the architecture string alone. Check **About This Mac**: prefer ARM64 for Apple silicon and x64 for Intel.

The official installer detects Rosetta and prefers the native Apple silicon package. For offline installation, match the target machine: `macos-aarch64` or `macos-x86_64`.

### 2.3 Linux

In Bash or Zsh, run `type -a traecli` and `type -a traex`. Check `~/.local/bin` or the directory specified by `TRAECLI_INSTALL_DIR` or `XDG_BIN_HOME`. Inspect the `traecli` compatibility symlink and its target. Check the architecture with `uname -m` when selecting a package. For a container deployment, run these checks inside the container running the service.

### 2.4 All platforms: Check the default commands

```text
traecli --version
traecli --help
traecli acp --help
```

| Observation | Action |
| --- | --- |
| `traecli` supports `acp serve` | Skip installation and check the user's sign-in status. |
| Only `traex` is present | Check the official `traecli` compatibility command and PATH. A working `traex` is not a substitute for the default command. If it is missing, see Section 6. |
| The installed version does not support these arguments | Read the [migration guide](https://docs.trae.cn/cli_upgrade-trae-cli), back up the installation, then decide whether to migrate. |
| Neither command is present | Check the installation directory for your platform. Install only if both commands are still missing. |

If the command is missing after a previous installation, check Appendix A first. Skip Section 3 if the checks pass.

## 3. Install the TRAE CLI

### 3.1 All platforms: Choose an installation method

Use the latest stable installer from the [official quick start](https://docs.trae.cn/cli_get-started-with-trae-cli-2). The installer detects the platform, selects the release, downloads dependencies, and checks integrity. The `install_v2` filename does not pin the CLI version. No Node.js installation or npm lookup is needed.

1. If a previous installation was interrupted, repeat Section 2.4. For both online and offline installation, perform the checks below on the target machine before following Section 3.2 (Windows), 3.3 (macOS), or 3.4 (Linux).
2. Prefer online installation. If the target has no network access or downloads repeatedly time out, prepare an offline bundle on a connected machine with the same OS and architecture. Transfer the entire `traecli-offline` directory, including `offline-manifest.json`, the installer, and all companion files. Sign-in and model access still require connectivity.
3. After installation, go directly to Section 3.5. If installation fails, look up the specific error in Section 6.

#### Record existing commands and PATH before installation

In addition to `traex`, the official installer handles `coco`, `traecli`, `trae-cli`, `trae-agent`, and `ta`. Other commands may conflict even if `traecli` is missing. Follow the instructions for your OS. Record each command's resolved path, lookup order, version, and link target. Back up files that could be replaced. Keep these records locally for rollback in Section 7.

- **Windows PowerShell:** Run `Get-Command traex,coco,traecli,trae-cli,trae-agent,ta -All -ErrorAction SilentlyContinue`. Also check the installation directory, `%LOCALAPPDATA%\trae-cli\bin`, and `%LOCALAPPDATA%\coco\bin` for old launchers not on PATH. Use `[Environment]::GetEnvironmentVariable('Path','User')` to record the user PATH value and order separately. By default the installer may move its directory to the front of the user PATH, changing which executable takes precedence.
- **macOS / Linux:** Run `type -a traex coco traecli trae-cli trae-agent ta` and use `ls -l` to check for matching files and symlinks in the installation directory. Record the output of `printf '%s\n' "$PATH"` and back up shell startup files that the installer might edit. Adding a PATH entry can change lookup order even if the old links are preserved.

**If commands conflict, ask the user whether to keep or migrate them before installing.** List the affected commands and PATH changes. Wait for confirmation. Use the default commands below only if there is no conflict or the user has approved migration and backups are complete. To preserve commands, use the option for your platform. It does not guarantee that PATH order stays the same or that the old `traecli` supports ACP. If you cannot preserve existing commands and support automatic discovery, keep the current setup and report the conflict.

### 3.2 Windows

The Windows desktop app requires the native Windows CLI. **Write access to a directory does not guarantee that PowerShell can run scripts in it.** Windows may classify some AI sandbox workspaces, such as DSH workspaces with a Low integrity label, as Internet zone locations. Under `RemoteSigned`, unsigned scripts may fail to run there.

If you are unsure, open Windows PowerShell 5.1 in the intended download directory and run these read-only checks:

```powershell
Get-ExecutionPolicy
[System.Security.Policy.Zone]::CreateFromUrl((Get-Location).Path).SecurityZone
```

Directory checks are preliminary. The script's signature and origin also affect execution. Choose the next step based on the result:

| Result | Next step |
| --- | --- |
| The environment supports the official installer and the user installation directory is writable | Use the online steps below, or install offline if you already have the complete bundle. |
| Only the assistant workspace is restricted, for example the sandbox directory is classified as `Internet` under `RemoteSigned` or the sandbox cannot write to the user installation directory | Request one-time permission as described below. Once approved, use the compliant environment specified by the user. |
| Windows or organizational policy requires signing or blocks scripts, or the source of the restriction is unclear | Ask the user or administrator for an installation method that meets policy. Assistant approval cannot override OS policy. An offline bundle does not resolve script execution restrictions. |

#### Restricted Windows workspace: Request one-time installation permission

The assistant must describe the destination and expected changes, then request one-time installation permission in the tool's approval UI. Before approval, do not create directories, download files, or run installers outside the workspace. Example request:

> This workspace cannot install the TRAE CLI directly. May I create a separate installation directory under a user directory you specify, then download and run the official TRAE installer? It writes to `%LOCALAPPDATA%\Programs\TraeCLI` and `%LOCALAPPDATA%\TraeCLI` and may move the `bin` directory to the front of your user PATH. You can also install it yourself or defer installation.

- **Approved for this installation:** Use a user-specified directory where system policy permits script execution, such as a new empty directory under `%LOCALAPPDATA%`. Verify that the directory was created, is writable, and meets policy. Download the installer again from the official source or use a complete official offline bundle. Install and verify as described below without changing sandbox ACLs, integrity labels, or the PowerShell execution policy.
- **Declined, unconfirmed, or one-time approval unavailable:** The assistant pauses and preserves progress. Perform this section yourself in an interactive terminal. Tell the assistant when you are done so it can repeat Section 2. A tool's automatic approval mode does not count as your consent to this installation.
- **Still blocked after approval:** Record the failed step and error. Refer the issue to the user or administrator. Do not keep trying other directories or requesting broader access.

#### Windows installation commands

**Preserve existing commands:** `-KeepExistingCommands` skips cleanup of recognized legacy commands. Instead of the default install command, use `& .\install_v2.ps1 -KeepExistingCommands` online or `& .\install_v2.ps1 offline-install -KeepExistingCommands` offline. If the installer cannot preserve a custom wrapper while converting the installation directory, it may fail. Keep the original file and report the error rather than retrying without the option. This option does not control the user PATH.

**Online installation:** Download the installer once in a new empty directory.

```powershell
Invoke-WebRequest -Uri https://trae.cn/trae-cli/install_v2.ps1 -OutFile .\install_v2.ps1
```

Once the download succeeds, run `& .\install_v2.ps1` in the same directory. If installation succeeds, go directly to Section 3.5.

**Offline installation:** On the connected machine, run `& .\install_v2.ps1 offline-download -Output .\traecli-offline` using the saved official installer. Transfer the complete bundle as described in Section 3.1. On the target machine, enter the bundle directory and run `& .\install_v2.ps1 offline-install`.

### 3.3 macOS

Check the directories specified by `TRAECLI_INSTALL_DIR` and `XDG_BIN_HOME`. If neither is set, the default is `~/.local/bin`. Identify any existing files with matching names first. The installer may update compatibility symlinks and `~/.zshrc`.

**Preserve existing commands:** `--keep-existing-commands` keeps existing compatibility commands and still creates missing symlinks. Instead of the default install command, use `sh ./install_v2.sh --keep-existing-commands` online or `sh ./install_v2.sh offline-install --keep-existing-commands` offline. The option does not prevent an update to the main `traex` executable.

If only the AI sandbox prevents writes to the target directory, the assistant must request one-time installation access through its permission prompt before writing. Include the actual command, destination, and PATH changes. For example:

> May I have one-time permission to install the TRAE CLI? The installer writes to `~/.local/bin` and the accompanying resource directory and may update `~/.zshrc`. You can also install it yourself.

Once approved, perform only the requested operation. If approval is declined or the tool cannot request one-time access, install from your terminal and let the assistant repeat Section 2. If the account itself lacks write access, specify a writable user installation directory. For persistent permission errors or OS blocks, see Section 6.

**Online installation:** Download the installer once in a new empty directory.

```bash
curl -fS https://trae.cn/trae-cli/install_v2.sh -o ./install_v2.sh
```

Once the download succeeds, run `sh ./install_v2.sh` in the same directory. If installation succeeds, go directly to Section 3.5.

**Offline installation:** On the connected machine, run `sh ./install_v2.sh offline-download --output ./traecli-offline` using the saved official installer. Transfer the complete bundle as described in Section 3.1. On the target machine, enter the bundle directory and run `sh ./install_v2.sh offline-install`.

### 3.4 Linux

Check that `curl` and `sh` are available and the target architecture is x86_64 or ARM64. For a container deployment, ensure the service account can access the installation directory and execute files there.

**Preserve existing commands:** `--keep-existing-commands` keeps existing compatibility commands and still creates missing symlinks. Instead of the default install command, use `sh ./install_v2.sh --keep-existing-commands` online or `sh ./install_v2.sh offline-install --keep-existing-commands` offline. The option does not prevent an update to the main `traex` executable.

**Online installation:** Download the installer once in a new empty directory.

```bash
curl -fS https://trae.cn/trae-cli/install_v2.sh -o ./install_v2.sh
```

Once the download succeeds, run `sh ./install_v2.sh` in the same directory. If installation succeeds, go directly to Section 3.5.

**Offline installation:** On the connected machine, run `sh ./install_v2.sh offline-download --output ./traecli-offline` using the saved official installer. Transfer the complete bundle as described in Section 3.1. On the target machine, enter the bundle directory and run `sh ./install_v2.sh offline-install`.

### 3.5 All platforms: Verify the installation

After installation, repeat the checks in Section 3.1. Compare PATH order, compatibility commands, and symlink targets with the original records and the user's choice. If another command was unexpectedly replaced or an older version still takes precedence, pause, report the differences, and see Section 7.

Run `traecli --version` and `traecli acp --help`. If the version is correct and the help lists `serve`, proceed to Section 4. If a command cannot be found, see Appendix A. A completed background job is not proof of installation. Check any reported errors against Section 6.

## 4. Sign in and check authentication

Check that `traecli` runs by name. Under the Insight service account, check sign-in in the default environment. Do not switch profiles, enterprise domains, or `TRAE_HOME` on your own.

```text
traecli login status
```

| Result | Next step |
| --- | --- |
| Signed in to the correct account | Do not sign in again. The user proceeds to Section 5. |
| Signed out (for example, `Not logged in`), authorization expired, or authentication required (for example, `Authentication required`) | The assistant pauses without opening Insight, performing a standalone handshake, or probing a session. The user signs in as described below. |
| Unclear | Check the resolved executable, account, and profile once. If the result is still unclear, wait for the user to confirm. |

To sign in, open an interactive terminal in a trusted directory and run the command below yourself. Follow the prompts for directory trust, migration, sandbox initialization, and sign-in. Use your organization's procedure for an enterprise account. After exiting, run `traecli login status` again and report only whether sign-in succeeded.

If you defer sign-in, the assistant keeps installed components and reports "Partially complete: awaiting authentication." Resume here next time.

```text
traecli
```

Insight runs `traecli acp serve` without named-profile arguments. If you are signed in only under another profile, the assistant should report that the default environment lacks authorization and wait for you. See the [official TRAE ACP documentation](https://docs.trae.cn/cli_agent-client-protocol).

## 5. Verify the connection yourself in MindStudio Insight

After installation and authorization, the assistant sends you the following instructions and test message. Perform the panel steps yourself while the assistant waits for your feedback.

> Refresh the Agent list in the Insight sidebar. Check the **Trae** probe for this refresh as described in Appendix B. Once you confirm `available` and select the matching default entry, start a new session and send the test message below. Report the probe status, selected entry, and actual reply. If the source is unclear, say so. Do not add a custom agent.
>
> **PATH changes:** Refresh the Agent list first. If the probe found the agent, no restart is needed. Otherwise, check the running service's `PATH` as described in Appendix A. Restart only if the service still uses the old environment and the updated environment resolves the default command. In that case, save your work, fully quit the desktop app, manually reopen Insight from the new environment, and refresh again.

Insight may remember the selected agent. Note the previous selection so you can switch back after verification.

1. Wait for pending messages and permission requests to finish. Click **Refresh agents** in the sidebar's Agent menu, note the time, and wait for the refresh to finish.
2. Check the `ACP agent refresh probe` log for this instance and refresh (Appendix B). The default command passes the probe only if the command and arguments for `trae` match and `status` is `available`. The UI message "This agent has been automatically detected" is not proof. If the record is missing or the status is `skipped_configured`, report "Auto-discovery unconfirmed" and pause. For other failures, see Appendix B.
3. Check **Trae** in **Agent settings** and rule out a custom entry with the same name. If the entry is missing, disabled, or ambiguous, preserve the configuration, report "Auto-discovery unconfirmed," and see Section 6. Otherwise, select the default entry in the sidebar and confirm that the active agent is **Trae**.
4. Start a new session and send this test message:

```text
Do not call any tools. Reply with exactly this text: MSINSIGHT_TRAE_OK
```

A reply of `MSINSIGHT_TRAE_OK` confirms that this session works. Report success only if the current probe passed, the matching default entry was selected, the new session returned the expected reply, and the agent definitions were unchanged. Share only a redacted summary of any errors.

## 6. Troubleshooting

### How do I diagnose a download or installation failure?

| Error | Next step |
| --- | --- |
| Windows: Unsigned script, PowerShell execution denied, or directory not writable | Use Section 3.2 to distinguish workspace restrictions from system policy. Only the former qualify for one-time approval. If the operation still fails after approval, involve the user or administrator. |
| DNS, proxy, or certificate error | Check only the host, proxy authentication, or certificate chain identified by the error. Do not guess alternative download URLs. |
| Download timeout | Confirm the previous task ended and check the CLI. If it is still missing, retry after connectivity returns or use the official offline bundle in Section 3. |
| File integrity check failed | Verify that the package matches the platform and download it again from the official source. |

### Do I need to reinstall if only traex is available?

Not necessarily. If the official `traecli.cmd` wrapper or the `traecli` symlink already exists, check that its directory is on PATH (Appendix A). If the compatibility command is missing or broken, repair it using the original installation channel. Do not create your own wrapper or symlink. Repeat Section 2. If `traecli` still cannot be resolved, report the missing default command and pause.

### macOS: Why can I run the command in a terminal but Insight cannot start the agent?

| Symptom | Next step |
| --- | --- |
| `command not found` or `not_found` | Compare the path to `traecli` in your terminal and login shell (Appendix A). Check for aliases, version managers, and outdated paths. |
| `Bad CPU type in executable` | Check the actual binary with `file -L`. Review the Apple silicon, Intel, and Rosetta instructions in Section 2. |
| `Permission denied` or `Operation not permitted` | Use `ls -l` to check execute permissions and link targets. Check access to the parent directory. Request permission under Section 3 only if the assistant's sandbox is the sole restriction. |
| The developer cannot be verified or the app is blocked | Verify the official source and handle the OS prompt yourself using [Apple's Gatekeeper guidance](https://support.apple.com/en-us/102445). Approving the assistant's installation request does not grant OS authorization. |

### What if the agent is still missing after a refresh?

Follow Appendix A to check whether the Insight service can resolve `traecli` by name. A new terminal and a running service can have different PATH values. Refresh the Agent list after correcting the issue. If the agent is still missing, check the probe results in Appendix B and report the failing step.

### What if a name conflicts or the probe was skipped?

A custom entry with the same name can hide the default entry. Even with different names, identical commands and arguments can cause Insight to skip the probe while still showing the default agent as available. Leave existing entries intact. Do not copy, rename, or delete them. If the current log shows `skipped_configured` or the selection cannot be verified, report "Auto-discovery unconfirmed" and explain the conflict, even if a session works.

### Why can I select the agent but not send a message?

In the discovery log, `available` means only that ACP `initialize` succeeded. A manually configured entry can be selectable without being probed. Session creation may still return `Authentication required`. If the panel displays "The message could not be prepared for the selected Agent." (`prompt_setup_failed`), check the underlying cause before concluding that sign-in is required.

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

Use the records and backups from Section 3.1. Remove only PATH entries added by this installation. Restore existing entries to their original positions and restore any changed shell startup lines, old files, and link targets. Do not overwrite later changes with an old snapshot. Use the release's uninstall procedure only for files added during this installation. Stop if their origin is unclear. Preserve TRAE_HOME and sessions. Recheck the lookup order for every command.

## Appendix A: Check and repair PATH

| Terminal | Check the environment | Locate all matching commands |
| --- | --- | --- |
| Windows PowerShell | `[Environment]::OSVersion.Version`, `[Runtime.InteropServices.RuntimeInformation]::OSArchitecture` | `where.exe traecli`, `where.exe traex`. Use `Get-Command traecli -All` to compare aliases and scripts. |
| macOS (Zsh / Bash) | `sw_vers -productVersion`, `uname -m` | `type -a traecli`, `type -a traex` |
| Linux (Bash / Zsh) | `uname -sm`, `cat /etc/os-release` | `type -a traecli`, `type -a traex` |

The terminal and desktop app may resolve different files. Check each installed version by absolute path. On Windows, check .cmd and .exe files first. Insight uses cmd.exe /c for bare command names. On macOS/Linux, Insight launches executables directly without expanding shell aliases or the tilde.

The installer may have updated the user PATH or shell startup file. Check the changes first. Use the directory containing `traecli.cmd` or the `traecli` compatibility symlink, not just the directory containing `traex`.

1. **Check command resolution.** In an empty directory outside the installation directory, run `where.exe traecli` and `cmd.exe /c traecli --version` on Windows, or `type -a traecli` and `traecli --version` on macOS/Linux. If the path and version are correct, leave PATH unchanged. If an older version takes precedence, check the order of directories in PATH.
2. **Add a missing directory.** Append the executable's directory to PATH in a temporary child process and repeat step 1. If the test passes, persist the missing entry as described next, preserving the order of existing entries. Otherwise check dependencies and file permissions.
3. **Persist the PATH change:**
   - Windows: Compare user and system PATH entries, splitting on semicolons and ignoring case and trailing separators. Append the directory to the user Path only if it is missing from both. Preserve variable references. Do not write the entire process `$env:Path` back to the user Path or modify the system Path.
   - macOS: Check the login shell as described below. Add the missing directory once to a user startup file that the shell actually loads. Avoid duplicate entries.
   - Linux: For shell launches, deduplicate colon-separated entries before updating the user's startup file. For desktop, service, or container launches that do not read that file, check the actual launch environment.
4. **Verify again.** Open a new terminal in the updated environment and repeat step 1. If the wrong command still resolves, compare the OS account used by the terminal with the one running Insight. Once the command works, complete authentication and refresh the list as described in Sections 4 and 5. To roll back, remove only the PATH entries or startup lines added during this installation.

### Should I refresh or restart Insight?

Refreshing triggers a new probe but does not reload the user's PATH. Check the current probe result before investigating the service environment.

- **The current probe returned `available`:** No restart is necessary. Follow Section 5 to verify the selected entry and the actual reply.
- **The service PATH includes the installation directory:** A refresh usually suffices. If you still see `not_found`, check the resolved path of `traecli`, the order of duplicate commands, execute permissions, and dependencies. A directory in PATH does not guarantee a working command.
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

At startup, the Insight desktop app loads the environment from an interactive login shell and waits up to 10 seconds. Run `command -v traecli` in the current terminal, then use the following approximation of Insight's startup environment. This example works with Zsh or Bash and uses an external lookup command to exclude interactive aliases.

```bash
/usr/bin/env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" \
  PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL="${SHELL:-/bin/zsh}" \
  "${SHELL:-/bin/zsh}" -lic 'cd "$HOME" && /usr/bin/which -a traecli'
```

Compare the two commands with `type -a traecli traex`. For the default location, check the link targets with `ls -l ~/.local/bin/traecli ~/.local/bin/traex`. Otherwise, check the actual installation directory. If `traex` works but `traecli` is missing or the symlink is broken, repair the official compatibility command as described in Section 6.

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
ACP agent refresh probe: {"id":"trae","name":"Trae","command":"traecli","args":["acp","serve"],"status":"available"}
```

`available` means the ACP v1 initialization probe passed when Insight launched `traecli acp serve`. Verify the actual selection in Section 5 as well. If the log is missing, the instance is ambiguous, or the record cannot be tied to this refresh, report "Auto-discovery unconfirmed." A standalone handshake, a selectable entry, or a working conversation cannot replace this evidence.

| Status | Next step |
| --- | --- |
| not_found | Check the service account, PATH, and resolved executable. |
| timeout | The default timeout is 3 seconds. Check for a cold start, dependency downloads, or a blocking prompt. Address the cause and retry once. |
| initialization_failed / invalid_response | Check arguments, dependencies, protocol version, and non-protocol text on stdout. |
| skipped_configured | An existing definition uses the same command and arguments. No probe ran for this target. Preserve the configuration and report "Auto-discovery unconfirmed" with the reason for the conflict. |

### Run a separate ACP probe only to isolate a failure

A normal installation needs no standalone handshake. Only perform this check to isolate startup or protocol failures after the user confirms a valid TRAE sign-in in the default environment. If the user is signed out, authorization has expired, or the status is unknown, return to Section 4. Do not start `traecli acp serve`.

In an empty directory, start a temporary process with the default command `traecli acp serve`. Write the following line followed by a newline to stdin. Keep stdin open and read stdout and stderr separately.

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false,"auth":{"terminal":false}},"clientInfo":{"name":"insight-web-agent-discovery","version":"0.1.0"}}}
```

Find the response with ID 1 on stdout. Check that it has no `error` field, that `result` is an object, and that the protocol version is compatible. Record the elapsed time and use a 3000 ms timeout. On completion or timeout, close only the temporary probe process you started.

A successful handshake does not prove that a session is authorized. The user verifies a real conversation in Section 5. If you cannot perform a standalone test, report "Independent probe not verified."

## Appendix C: Instructions for AI assistants

**Verification responsibilities:** Check the installation environment, command paths, and ACP support. Help interpret the current probe log and provide panel instructions. The user signs in, refreshes the list, selects the agent, creates a session, and sends the test message. Wait for their feedback; do not operate Insight on their behalf. Run a standalone handshake only when the conditions in Appendix B are met.

1. Confirm the target is TRAE and check the end marker. If the document is inaccessible, incomplete, or fails certificate validation, ask for the complete file as an attachment. Do not skip certificate validation. Reuse working components and preserve existing settings and models.
2. Identify the OS running the Insight service. Follow the common steps and those for that OS only. Skip checks, approvals, commands, and troubleshooting for other platforms. Follow Section 1 in order, handle sandbox permissions as specified for the target platform, and diagnose errors only after they occur. Do not probe CDNs in advance.
3. Before an online or offline installation, record the current commands and PATH as described in Section 3.1. If a conflict exists, wait for the user to choose preservation or migration. Recheck the outcome in Section 3.5. Follow Section 4 to check sign-in and wait for the user to authenticate if needed.
4. Use automatic discovery only. Preserve the existing agent definitions. Give the user the steps and test message in Section 5 and wait for them to verify the connection in the panel.
5. Until the user responds, report "Installed; awaiting user verification." Report success only if all conditions in Section 5 are met. If the probe was skipped, its status cannot be confirmed as `available`, or the selected entry is unclear, report "Auto-discovery unconfirmed." For other failures, state the last successful step, the cause, and the next action.

```text
TRAE: Success / Partially complete / Waiting for user action / Failed
OS, resolved path, and version:
PATH checks, scope of changes, and verification results:
Components added, preserved, or restored (list changes only, not configuration contents):
Authentication status (no credentials):
Refresh time, probe status for trae, and whether the command matched traecli acp serve:
Selected entry and source (as reported by the user):
Insight agent definitions unchanged:
Standalone ACP probe and elapsed time (only after the user confirms authentication and only if needed; give the reason if skipped):
Insight verification (based on user feedback; if none, report "Awaiting user verification"):
Blocker, next step, and person responsible:
```

**End of guide: TRAE**
