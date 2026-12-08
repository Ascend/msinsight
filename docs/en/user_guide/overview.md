# **Introduction**

## Overview

MindStudio Insight is a visualization tuning tool for Ascend developers. It supports system, operator, serving, and memory tuning, enable developers to quickly tune performance in training, inference, and operator development scenarios.

MindStudio Insight provides a rich set of tuning analysis methods, visually presents real software and hardware running data, analyzes performance bottlenecks from multiple dimensions, and supports visualized cluster performance analysis at scales of hundreds or thousands of ranks and above, helping developers improve performance tuning efficiency.

## Typical Usage Process

When using MindStudio Insight for performance analysis, follow the process below:

1. **Install the tool**: Complete the installation by following the [MindStudio Insight Installation Guide](../install_guide/mindstudio_insight_install_overview.md).
2. **Collect data**: Use msProf, msOpProf, msMemScope, or the serving profiling tool to collect profile data.
3. **Import data**: Import the corresponding file or directory into MindStudio Insight. For basic operations, see [MindStudio Insight Basic Operations](./basic_operations.md).
4. **Select a scenario**: Based on the issue type, enter the System Tuning, Operator Tuning, Service-oriented Tuning, or Memory Tuning interface.
5. **Locate bottlenecks**: Identify issues by combining the Timeline, detail tables, communication analysis, memory view, or source code view.
6. **Handle exceptions**: If the import fails or no data is displayed on the interface, first check the [FAQs](../support/faq.md).

## Scenario Selection Guide

| Issue Symptom | Recommended Entry | Data Collection Tool | Key Content to View |
| --- | --- | --- | --- |
| Slow overall model running, imbalance between ranks, abnormal communication duration | [System Tuning](./system_tuning/system_tuning_overview.md) | msProf | Summary, Communication, Timeline, Host Bound analysis |
| High duration of a single operator, insufficient pipeline parallelism, obvious source code hotspots | [Operator Tuning](./operator_tuning/operator_tuning_overview.md) | msOpProf | Timeline, Source, Details, Cache |
| High inference request latency, long TTFT, abnormal KV Cache usage | [Serving Tuning](./service_optimization.md) | Serving Profiling | Timeline, Curve, request_data, batch_info, forward_info |
| Continuous memory growth, OOM, unreleased memory, or memory pool anomalies | [Memory Tuning](./memory_tuning/memscope_memory_tuning.md) | msMemScope | MemScope memory details, PyTorch Snapshot, call stack flame graph |

## Related Resources

| Resource | Description |
| --- | --- |
| [MindStudio Insight Installation Guide](../install_guide/mindstudio_insight_install_overview.md) | Installation, upgrade, uninstallation, and integrity check. |
| [Release Notes](https://gitcode.com/Ascend/msinsight/releases) | Version compatibility between MindStudio Insight and components such as CANN. |
| [FAQ](../support/faq.md) | Common issues regarding import, display, dependencies, network disks, and JupyterLab. |
| [Quick Start](../quick_start/system_tuning_quick_start.md) | Quickly experience the system tuning analysis path using sample data. |

## Advantages

- MindStudio Insight allows developers to view the profile data in the cluster scenario on the **Timeline** tab page, displays the data by single rank, and automatically traverses all .db, **trace_view.json** files (in PyTorch and MindSpore scenarios), and **msprof*.json** files (in TensorFlow and offline inference scenarios) in the input path. These files do not need to be manually merged.

- With the database, MindStudio Insight supports large-scale profile data processing, analysis of 20 GB cluster profile data, and performance tuning in foundation model scenarios.

## Feature Description

MindStudio Insight supports system, operator, serving, and memory tuning, and visualizes the data for display, enabling developers to quickly tune performance.

- System tuning

  MindStudio Insight provides the timeline view, memory, operator duration, and communication bottleneck analysis to allow developers to quickly locate model performance bottlenecks and perform in-depth tuning.

  | Function Interface             | Description                                                        | Scenario Description                        |
  | --------------------- |------------------------------------------------------------------------------------| -------------------------------- |
  | Timeline|Displays the running status of the entire online inference and training process in the timeline view based on the scheduling process, and provides functions such as cluster timeline display and system view details viewing.|-                                |
  | Memory|Provides visualized display of memory information during collection. Displays the operator memory trend in an operator memory curves.|-                                |
  | Operator|Provides operator duration statistics and analysis.|-                                |
  | Summary|Displays the computing and communication operator duration analysis, and the analysis results in a bar chart, curve, and data pane.|PyTorch cluster scenario is supported.|
  | Communication|Displays the network link performance across the cluster and the communication performance of all nodes. By analyzing the overlapped duration between cluster communication and computation, slow hosts or nodes in the cluster training can be identified.|PyTorch cluster scenario is supported.|
  | Reinforcement Learning (RL)| Performs high-level abstraction based on collected data, visually presents the temporal relationships of control flows, helps quickly locate time-consuming tasks and bubbles, and supports further performance analysis.                     |-                                |

- Operator tuning

  MindStudio Insight provides the instruction pipeline view, operator-source code view, and operator running load analysis view to display the key performance metrics of operators running on the Ascend AI Processor in a visualized manner, helping developers quickly locate software and hardware performance bottlenecks of operators and improve operator performance analysis efficiency.

  | Function Interface          | Description                                                        | Remarks                                    |
    | ------------------ | ------------------------------------------------------------ | ---------------------------------------- |
    | Timeline| Displays the running status of instructions on the Ascend AI Processor in a timeline view, displays the overall running status based on the scheduling process, and allows users to view instruction details and search for instructions.| -                                        |
    | Source    | Displays the operator instruction heatmap, and allows developers to view the mapping between the operator source code and instruction sets as well as the time consumption.| BIN files of operator profiling collected by msProf are supported.|
    | Details   | Displays the basic operator information, computing workload analysis, and memory workload analysis, as well as the analysis results in charts and data panes. | BIN files of operator profiling collected by msProf are supported.|
    | Cache     | Displays the L2 cache access of kernel functions in user programs, helping users optimize the cache hit rate.| BIN files of operator profiling collected by msProf are supported.|

- Serving tuning

  MindStudio Insight displays the end-to-end request execution in the timeline view, showing the duration of the request in each key phase and the status of the request. This helps users quickly identify service performance bottlenecks and adjust the tuning policy accordingly.

  | Function Interface          | Description                                                        | Scenario Description                               |
  | ------------------ | ------------------------------------------------------------ | --------------------------------------- |
  | Timeline| Displays the end-to-end request execution status in a timeline view, helping users intuitively view the duration of the request in each key phase and the current request status.| JSON files of trace data of inference service requests are supported.|
  | Curve   | Displays the end-to-end performance of the inference service process in a curve and a data details table.| The **profiler.db** file is supported.                  |

- Memory Tuning

  MindStudio Insight displays the detailed memory allocation on the device in graphics, and marks the usage details of various memory allocations based on the Python call stack and custom dotting tags to locate and optimize memory problems.

  | Function Interface         | Description                                                        | Scenario Description                                     |
  | ----------------- | ------------------------------------------------------------ | --------------------------------------------- |
  | msMemScope| Displays call stack diagrams, curve block charts, and memory breakdown diagrams to visualize memory usage, helping developers analyze and locate memory issues and effectively reduce diagnosis time.| Memory result files in .db format collected by msMemScope are supported.|

## Constraints

### Import Data Specifications

MindStudio Insight allows you to import and display profile data files in various formats and provides suggestions and restrictions on file specifications.

During import, the absolute paths of files and directories are measured in UTF-8 bytes. Each path must be shorter than **4096 bytes** on Windows and shorter than the system `PATH_MAX` (typically **4096 bytes**) on Linux.

| File Type| Suggestions                                           | Specification Restrictions              |
| ----------- | --------------------------------------------- | ---------------------- |
| JSON | A single file of up to 10 GB is recommended. Confirm to continue if the file exceeds 10 GB. | Single files must not exceed 20 GB. |
| BIN | A single file of up to 10 GB is recommended. Confirm to continue if the file exceeds 10 GB. | Single files must not exceed 20 GB. |
| DB | A single file of up to 10 GB is recommended. Confirm to continue if the file exceeds 10 GB. | Single files must not exceed 20 GB. |
| CSV | CSV files are stored in text data. A single file of up to 2 GB is recommended. Confirm to continue if the file exceeds 2 GB. | Single files must not exceed 20 GB. |

#### Directory Import Constraints

- The maximum directory depth is **8**, counting the selected import directory as depth 0. Files in directories at depth 8 pass the depth check. If MindStudio Insight finds any subdirectory at depth 9 or deeper during import, it reports **Directory nesting is too deep**, regardless of whether that subdirectory contains parsable data. The entire import is blocked even if shallower directories contain parsable data.
- MindStudio Insight checks up to **1,000,000 paths per import**, including the selected directory, its subdirectories, and files. If the count exceeds this limit, it reports **Too many files and folders** and blocks the import.

### Export Data Specifications

| Export Feature | File Format | Single-File Size Threshold |
| --- | --- | --- |
| Operator statistics and details | CSV | 2 GB |
| Affinity API in Timeline expert advice | CSV | 2 GB |
