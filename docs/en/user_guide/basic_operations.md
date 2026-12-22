# **Basic Operations on MindStudio Insight**

## Overview

MindStudio Insight is a visualization tuning tool. You need to complete the basic configuration of the tool and be familiar with common operations. This document describes how to configure the theme and language, import data, manage data and logs, and use shortcut keys.

## Installation Description

Install MindStudio Insight first. For details, see [MindStudio Insight Installation Guide](../install_guide/mindstudio_insight_install_overview.md).

## Setting the Theme and Language

**Setting the Theme**

1. Open MindStudio Insight.
2. Click ![icon](./figures/basic_operations/en-us_image_0000002532040191.png) in the upper right corner of the page to switch the theme to light or dark.

**Setting the Language**

1. Open MindStudio Insight.
2. Click ![icon](./figures/basic_operations/en-us_image_0000002531920169.png) in the upper right corner of the page to switch the language of MindStudio Insight to Chinese or English.

## Importing Data

MindStudio Insight supports three data import modes. This section describes how to import data. Different tuning scenarios support different data formats. Before importing, check whether the data source and file type match.

| Tuning Scenario | Common Import Data | Detailed Description |
| --- | --- | --- |
| System | `json`, `db`, `csv`, cluster analysis directory | See [System Tuning Data Description](./system_tuning/system_tuning_overview.md#data-description). |
| Operator | `trace.json`, `visualize_data.bin` | See [Operator Tuning Data Description](./operator_tuning/operator_tuning_overview.md#data-description). |
| Memory | `memscope_dump_*.db`, `pickle` | See [Memory Tuning Data Description](./memory_tuning/memscope_memory_tuning.md#data-description). |
| Tuning as a service | `profiler.db`, `chrome_tracing.json`, `ms_service_*.db` | See [Serving Tuning Data Description](./service_optimization.md#data-description). |

**Procedure**

- Method 1: Selecting a profile data path
    1. Open MindStudio Insight and click **Import Data** in the upper left corner of the page.
    2. In the dialog box that is displayed, select a profile data file or directory and click **OK**, as shown in [Figure 1 Selecting a path](#selecting-a-path).

        Figure 1 Selecting a path <a id="selecting-a-path"> </a>
        ![](./figures/basic_operations/select_path_1.png "Selecting a path")

- Method 2: Entering the profile data path
    1. Open MindStudio Insight and click **Import Data** in the upper left corner of the page.
    2. In the dialog box that is displayed, enter the correct path of the profile data to be imported in the text box and press **Enter** to locate the directory automatically in the lower part.
    3. Click **OK** to import the data, as shown in [Figure 2 Entering the correct path](#entering-the-correct-path).

        Figure 2 Entering the correct path <a id="entering-the-correct-path"> </a>
        ![](./figures/basic_operations/enter_correct_path_1.png "Entering the correct path")

- Method 3: Dragging a performance file to the MindStudio Insight GUI

    Start MindStudio Insight and drag a performance file to the MindStudio Insight GUI to open the corresponding page. A single file or a single folder of profile data can be dragged.

> [!NOTE]
>
> - Only local drive data can be imported. If the network drive is used, map the network drive to the local PC and then import the data to the corresponding directory. For details about how to map the network drive to the local PC, see [Data Cannot Be Loaded When a Network Drive Directory Is Dragged to MindStudio Insight](../support/faq.md#faq-network-disk-import).
> - If dragging a file into MindStudio Insight on a Windows system is not allowed, refer to [File Drag and Drop in MindStudio Insight Is Disabled](../support/faq.md#faq-drag-file-disabled) for resolution.

**Import Failure Troubleshooting**

| Symptom | Possible Cause | Suggestion |
| --- | --- | --- |
| The target tab is not displayed after import. | The imported data lacks the files required for the tab, or the collection switch is not enabled. | Check whether the data files are complete by referring to the data description in the corresponding tuning guide. |
| The page is empty after importing a directory. | An incorrect directory level was selected, or there are no parsable files in the directory. | Select the root directory containing the profile data files again, or specify the files. |
| The import reports that directory nesting is too deep. | A subdirectory exceeds depth 8, with the selected import directory counted as depth 0. | Select a subdirectory closer to the target data and import it again. |
| Dragging a file has no effect. | Restricted by network disk access, system permissions, or drag‑and‑drop capabilities. | Use the "Select profile Data Path" or "Enter profile Data Path" method to import. |
| Importing a large file takes a long time. | The data volume is large or preprocessing is required. | Wait for parsing to complete. For large-scale cluster data, it is recommended to preprocess it with the corresponding tool before importing. |
| The cause still cannot be identified. | Logs or FAQs need to be checked. | For the log path, see [Managing Logs](#managing-logs). For common issues, see [FAQs](../support/faq.md). |

## Managing Data

After data is imported to MindStudio Insight, a project is generated under **Data Manager**. The project displays details about the imported data. MindStudio Insight has the data memory, data management, and data comparison functions.

**Data Memory**

When you start MindStudio Insight of the same version again, the data displayed last time is automatically remembered and displayed in the navigation pane.

**Data Management**

MindStudio Insight allows you to create, delete, add, and modify data project information.

Table 1 Data management operations

|Operation|Step|
|--|--|
|Creating a data project|Click **Import Data** in the upper left corner of the page. After the data is successfully imported, a data project is automatically created in the data manager's list.|
|Changing the data project name|In the data manager list, select the required project, double-click the project name, and enter a new name.|
|Deleting a single data project|Click ![icon](./figures/basic_operations/en-us_image_0000002531941261.png) next to the project to delete the project.|
|Deleting multiple data projects|Click ![icon](./figures/basic_operations/en-us_image_0000002500061370.png) next to **Import Data**, select the projects to be deleted, and click ![icon](./figures/basic_operations/en-us_image_0000002500221370.png) in the row where the all button is located in the list to delete the selected projects. By default, all projects are selected.|
|Importing data to a project|Click ![icon](./figures/basic_operations/en-us_image_0000002532061303.png) next to a project to import data to the project.|
|Deleting data from a project|Click ![icon](./figures/basic_operations/en-us_image_0000002531941263.png) next to the selected data in a project to delete the selected data from the project.|
|Viewing the data path|In the data manager's list, right-click the required project or data and choose **Open in File Explorer** from the shortcut menu to go to the corresponding data file path.|

> [!NOTE]
>
> Deleting a data project does not affect the original performance files.

**Data Comparison**

MindStudio Insight supports performance comparison between single-rank data and between cluster data. You need to set baseline data and comparison data for comparison.

- Setting single-rank comparison
    1. Right-click the rank directory to be set as the baseline and choose **Set as Baseline Data** from the shortcut menu to set the selected rank as the baseline rank, as shown in [Figure 1 Setting as baseline data](#setting_as_baseline_data).

        After the setting is complete, the current rank directory is marked in a color. Right-click the current rank again and choose **Unset as Baseline Data** from the shortcut menu to cancel the baseline status of the current rank. Alternatively, right-click any rank directory and choose **Set as Baseline Data** from the shortcut menu to set the selected rank as the baseline data.

        **Figure 1** Setting as baseline data <a id="setting_as_baseline_data"></a>
        ![](./figures/basic_operations/set_baseline_data_1.png "Setting baseline data")

    2. Right-click the rank directory to be set as the comparison rank and choose **Set as Comparison Data** from the shortcut menu to set the selected rank as the comparison rank, as shown in [Figure 2 Setting as comparison data](#setting_as_comparison_data).

        After the setting is complete, the comparison rank directory is marked in a color, which is different from the color of the baseline data directory. Only the rank directory in the current project can be selected as the comparison rank. Right-click the current comparison rank again and choose **Unset as Comparison Data** from the shortcut menu to cancel the comparison status of the current comparison rank. Alternatively, right-click any rank directory and choose **Set as Comparison Data** from the shortcut menu to set the comparison data again.

        **Figure 2** Setting as comparison data <a id="setting_as_comparison_data"> </a>
        ![](./figures/basic_operations/set_comparison_data_1.png "Setting as comparison data")

    3. After the baseline data and comparison data are set, go to the **Timeline**, **Memory**, and **Operator** tab pages to view the data comparison details.

- Setting cluster comparison
    1. Select comparison data. The data that is currently selected is the comparison data.
    2. Select baseline data.

        Right-click the cluster directory to be set as the baseline and choose **Set as Baseline Data** from the shortcut menu, as shown in [**Figure 3** Setting as baseline data](#setting_as_baseline_data_2).

        After the setting is complete, the current cluster directory is marked in a color. Right-click the current cluster directory again and choose **Unset as Baseline Data** from the shortcut menu to cancel the baseline status of the current cluster directory. Alternatively, right-click any cluster directory and choose **Set as Baseline Data** from the shortcut menu to set the selected cluster directory as the baseline data.

        > [!NOTE]
        >
        > If the cluster data directory imported to a project is `cluster\_analysis\_output`, you can also set the data in the project as the baseline data.

        **Figure 3** Setting as baseline data <a id="setting_as_baseline_data_2"> </a>
        ![](./figures/basic_operations/set_baseline_data_0_1.png "Setting baseline data-0")

    3. After the baseline data is set, go to the **Summary** and **Communication** tab pages to view the data comparison details.

## Managing Logs

**Viewing the Log Storage Path**

You can view the log file storage path in two ways: directly viewing the path, or through the GUI.

- Log file storage paths

    For details about the log file paths of MindStudio Insight, see [**Table 1** Log file paths](#log_file_paths).

    **Table 1** Log file paths <a id="log_file_paths"> </a>

    |System|Log Storage Path|
    |--|--|
    |Windows|- If the installation directory and the home directory of the account running MindStudio Insight are on the same drive: `%USERPROFILE%\.mindstudio_insight`<br>- If they are on different drives: `{Installation_directory}\.mindstudio_insight`|
    |Linux|`$HOME/.mindstudio_insight`|
    |macOS|`/Users/{Username}/.mindstudio_insight`|

- GUI operations

    On the MindStudio Insight page, click ![icon](./figures/basic_operations/en-us_image_0000002531920179.png) in the upper right corner and choose **Show Logs in Explorer** to go to the log storage directory.

    > [!NOTE]
    >
    > This function is supported only on Windows and macOS.

**Log File Description**

The log file of MindStudio Insight is named `profiler_server_\{_Port_number_\}\_\{_ID_\}.log`. It is a program run log and is used by developers to locate faults.

**Log Clearance Mechanism**

The logs of MindStudio Insight can be cleared automatically or manually.

- Automatic clearance

    The log files of MindStudio Insight can be cleared automatically. Each port of MindStudio Insight can store only 10 log files. If the number of log files exceeds 10, the new log files will overwrite the earliest log files in sequence. The size of a single log file cannot exceed 10 MB.

- Manual clearance

    Go to the log file storage path and manually delete the log files. For details about the log file storage paths, see [Viewing the Log File Paths](#log_file_paths).

## Common Shortcut Keys

This section describes the common shortcut keys of MindStudio Insight. You can also click ![icon](./figures/basic_operations/en-us_image_0000002500056862.png) in the upper right corner of MindStudio Insight and choose **Keyboard Shortcuts** to view the shortcut key information.

**Table 1** Common shortcut keys

|Shortcut Key|Description|
|--|--|
|W|Zooms in on the graphical pane on the **Timeline** tab page.|
|S|Zooms out on the graphical pane on the **Timeline** tab page.|
|Ctrl+mouse wheel|Zooms in or out on the graphical pane on the **Timeline** tab page. On macOS, press **Command** and scroll the mouse wheel.|
|Alt+left mouse button|Zooms in on the selected area on the **Timeline** tab page. On macOS, press **Option** and click the left mouse button.|
|Shift + Z|Zooms in on the selected area on the **Timeline** tab page to the current screen.|
|Backspace|Undoes the zooming of the graphical pane on the **Timeline** tab page.|
|A/Left arrow key|Moves the graphical pane on the **Timeline** tab page to the left.|
|D/Right arrow key|Moves the graphical pane on the **Timeline** tab page to the right.|
|Ctrl+left mouse button|Drags the graphical pane on the **Timeline** tab page to the left or right. In macOS, press **Command** and click the left mouse button.|
|Up arrow key|Moves the graphical pane on the **Timeline** tab page upward.|
|Down arrow key|Moves the graphical pane on the **Timeline** tab page downward.|
|Ctrl + 0|Resets the graphical pane on the **Timeline** tab page. In macOS, press **Command** and **0**.|
|M|Select the operator area on the **Timeline** tab page and press **M** again to cancel the selection.|
|L|On the **Timeline** page, select an operator and press **L** to align the start time (left boundary) of the selected operator with that of the reference operator.|
|R|On the **Timeline** page, select an operator and press **R** to align the end time (right boundary) of the selected operator with that of the reference operator.|
|Q|Collapses or expands the panel at the bottom of the **Timeline** tab page.|
|K|On the **Timeline** tab page, you can press **K** to quickly set area marks and single-point marks.|
|Shift+mouse wheel/Ctrl+mouse drag|Moves the pipeline parallelism chart and communication operator thumbnail to the left or right.|
|Ctrl+mouse wheel|Zooms in or out on the pipeline parallelism chart and communication operator thumbnail.|
|Ctrl + F|Displays the search box in the source file code area on the **Source** tab page. In macOS, press **Command** and **F**.|

## Checking for Updates (Desktop)

If your desktop build supports online updates and has a valid update source, choose **Help > About** in the upper right corner to check for updates. The browser version and builds without online installation support do not offer an installation option. If no update source is configured, **About** explains why updates are unavailable. Other features are unaffected. Support depends on the releases tested and approved for your platform.

1. MindStudio Insight checks for updates in the background at startup. A notification and a red dot indicate that an update is available. If the automatic check fails, no error dialog appears.
2. Click **Details** or choose **Help > About** to see the target version and release notes without downloading the package. Click **Check for updates** in the upper right corner of **About** to refresh both available updates and release history.
3. Click **Download**. To continue working, click **Minimize**. The progress indicator in the lower right corner lets you cancel the download or click **Details** to return to **About**.
4. After the download passes verification, click **Later** to keep the package. To install it now, finish running tasks, save your work, and click **Install & restart**. You can still cancel during preparation. The updater does not check for or save InsightBot drafts, running tasks, or unsaved settings.
5. Grant installation permissions if prompted. The application stays open if you deny permission or the installer is not ready. Once the installer is ready, the application closes as usual. After installation, the coordinator reopens the application from its original location with the original user's permissions. No confirmation dialog appears on success.
6. If the download fails, click **Re-download** in the notification in the lower right corner or in **About**. For other errors, check **About** for details. Click **View update logs** at the bottom of the left sidebar in **About** to open the local log directory.

On Linux, start the application from the original extraction directory. Online installation requires Python 3, Zenity, and the necessary system authorization tools. On macOS, start the installed application. The package must pass publisher signature and system security checks. Missing tools, an unsupported installation layout, or failed checks block only the update. The updater does not install tools, move user data, or bypass system security checks.

On Windows, a per-user installation usually does not require User Account Control (UAC) approval if the directory is writable. A machine-wide installation requests authorization. If the registered path differs from the installation directory, repair the installation using the original installation method.

Online updates replace different files on each platform:

- **Windows**: In `config` and the workspace Skill directory `.mindstudio_insight/agent-workspace/.agents/skills` under the installation directory, the updater overwrites only files with the same paths as bundled files. It keeps files you added and files no longer shipped. It replaces the entire built-in knowledge base and the entire source directory for built-in Skills.
- **Linux**: The updater replaces the entire `resources` directory. Keep the packages for any plugins you installed so you can reinstall them after the update. In `.mindstudio_insight/agent-workspace/.agents/skills` under the installation directory, the updater overwrites only files with the same paths as bundled files. If the existing installation lacks a resource manifest, update preparation stops. Reinstall using a trusted full installer.
- **macOS**: The updater replaces the entire `.app` bundle.

> [!WARNING]
>
> Before clicking **Install & restart**, finish any Bot, parsing, export, and data collection tasks and save your work. Online updates do not save or restore tasks. Automatic rollback is not guaranteed on all platforms. SHA-256 and package size checks verify integrity, not publisher identity.
>
> Back up important files before updating. InsightBot syncs built-in Skills at startup. Place each custom Skill in a separate directory under `.agents/skills` in the workspace. Choose a name that differs from all built-in Skill names. InsightBot may replace an entire directory with a matching name, including any files you added.
>
> After the update, the application opens on the home page. Open your project or Bot manually. The application does not restore tabs or resume tasks. Cross-version updates, system authorization, and usability after installation must be verified with actual release packages. Code tests alone are not sufficient.

If the update source is missing, its address is invalid, or package integrity or system security checks fail, the application blocks the update and explains why. You can continue working. Do not disable security checks, install unknown certificates, or bypass signature warnings. Contact the release maintainers for a trusted version.

If the installation location is in use, close the relevant installers or application instances normally and retry. The native Windows installer can attempt to recover from some file replacement failures, but recovery is not guaranteed. Linux does not perform a full rollback. macOS only attempts to restore the original application if the switch fails.

If the message says the application files were unchanged or restored, follow the prompt to reopen the application. If some files may have been replaced, the outcome is uncertain, or the message calls for repair, use a trusted full installer to repair the installation first. Do not delete the update state or saved user data.

### Viewing Release History

The timeline on the left of **Help > About** shows up to five releases from the installed version through the latest confirmed version. The installed version is marked **Current**. When an update is available, the target version at the top is marked **Latest**.

Select a version to view its release date and notes. Click the target version to return to the update details, or click **View more on GitCode** for the full release list. Viewing release history does not download a package or let you install an older version or downgrade.

Separate messages indicate whether the source does not provide history, has no releases, or failed to load. You can retry a failed request without interrupting the update. Missing release notes and invalid dates are shown as unavailable. When installation preparation begins, the progress view opens automatically and you cannot switch to release history.

## What's New

MindStudio Insight automatically opens **What's New** if the package contains valid notes and their content version is newer than the highest version previously shown. If there is no record, the notes appear the first time. The same or an older version does not appear automatically again. The content version comes from the release notes configuration, not the package version.

To view the bundled notes at any time, choose **Help > What's New** in the upper right corner. Opening valid notes automatically or manually records the highest content version shown. You do not need to finish reading or close the page. If no notes are bundled, an empty view appears and no record is added. This page does not list previous releases. To check for updates, choose **Help > About**.

The record is stored in `.mindstudio_insight/onboarding/whats-new.json` under the home directory of the account running MindStudio Insight. All installations and versions run by that account share it. Clearing the browser cache does not reset the record. It resets only when you explicitly clear all product user data. In a browser or JupyterLab, the record resides on the machine running the backend, not on the browser user's computer. Users of the same service account share one record.

If the record cannot be read, the application treats this as the first viewing and automatically opens the notes at most once per session. If the record cannot be saved, you can continue working, but the notes may appear again at the next startup.

## Help Documentation

This section describes the document viewing feature of the MindStudio Insight tool. If you encounter any issues, you can first click ![](./figures/basic_operations/en-us_image_0000002500056862.png) in the upper right corner of the MindStudio Insight tool interface, and select "Help Documentation" to view the documentation for this tool. If the issue persists, click [Help and Feedback](#help-and-feedback) to go to the community and submit an issue for assistance.

## Help and Feedback

This section describes the help and feedback feature of the MindStudio Insight tool. If you encounter unresolved issues or have constructive comments or suggestions, you can click ![](./figures/basic_operations/en-us_image_0000002500056862.png) in the upper right corner of the MindStudio Insight tool interface, select "Help and Feedback", and go to the community to seek assistance or submit feedback.
