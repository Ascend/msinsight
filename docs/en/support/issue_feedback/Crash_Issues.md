# Crash Issues

## MindStudio Insight Crashes Immediately on Startup

### Problem Description

MindStudio Insight crashes immediately after startup. How can I resolve this issue? Installing Edge WebView2 Runtime reports the following error.

![image](figures/Crash_Issues/webview2-install-error.png)

[Environment Information]

Tool version: MindStudio Insight 8.2.RC1

Operating system: Windows 11

### Solution

**Symptom**

After Insight is installed, the application crashes on startup and cannot be used normally. Attempting to install the dependency WebView2 Runtime also reports the error "already installed".

**Troubleshooting Progress**

1. When the crash on startup occurred, no `profiler_server_x_x.log` was generated, scoping the issue to an OS-related dependency problem at startup.

2. Communication with the user revealed that some files on the C drive had been cleaned, which may have accidentally deleted WebView2 Runtime or compromised dependency integrity.

[Workaround/Fix]

1. It is difficult to directly locate the missing dependencies and perform targeted repairs. It is recommended to try reinstalling MSVC and then reinstalling WebView2 Runtime.

2. If the environment cannot be repaired, the tool can be temporarily used through browser access (users need to ensure environment security on their own).

---

## MindStudio Insight Keeps Crashing on Startup, and Reinstallation Does Not Resolve the Issue

### Problem Description

MindStudio Insight crashes on startup even after reinstallation.

### Problem Analysis

On the affected Windows 11 system, the `.mindstudio_insight` folder was missing from the installation directory, and Microsoft Edge would not open. MindStudio Insight relies on the Edge WebView2 Runtime to display its interface. A damaged installation can prevent Insight from starting.

### Solution

Download the Edge WebView2 Runtime installer from the official Microsoft website. If your network restricts downloads, contact customer service at 12345 for proxy access.
