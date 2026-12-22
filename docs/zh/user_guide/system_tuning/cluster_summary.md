# 新版集群概览（Summary）<a id="cluster-summary"></a>

## 功能说明

当集群中有上千张卡时，可以在新版概览（Summary）中使用Top N筛选耗时最长的卡（Rank），按卡号或总耗时排序，再放大横轴查看局部数据。通过对比各卡的计算、通信和空闲时间，结合不同传输类型的带宽明细，确定需要进一步分析的卡和通信域。

## 使用前准备

如果已有包含迭代耗时和通信统计的`cluster_analysis.db`，可直接[进入新版概览](#进入新版概览)。以下以Ascend PyTorch Profiler采集的DB格式数据为例，介绍如何生成该文件。

1. 将同一次采集得到的所有`*_ascend_pt`目录汇总到`cluster_data`目录下，保留原有目录结构和`profiler_info_*.json`文件。确认各Rank的`ASCEND_PROFILER_OUTPUT`目录中包含`analysis.db`。如需分析带宽，建议采集时将`profiler_level`设置为`Level1`或更高级别。
2. 安装支持`cluster_statistic`模式的[msprof-analyze工具](https://gitcode.com/Ascend/msprof-analyze/blob/master/docs/zh/install_guide/msprof-analyze_install_guide.md)，在`cluster_data`的上一级目录执行以下命令。

    ```bash
    msprof-analyze cluster -m cluster_statistic -d ./cluster_data
    ```

3. 确认已生成`cluster_data/cluster_analysis_output/cluster_analysis.db`。文件包含的统计项取决于采集数据，具体请参见[超大集群通信统计](https://gitcode.com/Ascend/msprof-analyze/blob/master/docs/zh/advanced_features/cluster_statistic_instruct.md)。

## 进入新版概览

以下各图均先展示中文界面，再展示对应的英文界面。

1. 在MindStudio Insight界面左上角单击“导入数据”，选择包含`cluster_analysis.db`的`cluster_analysis_output`目录，单击“确认”。
2. 单击“概览（Summary）”页签。首次使用且未保存版本偏好时，默认显示旧版。单击右上角的“前往新版”，如[**图 1** 版本切换入口](#版本切换入口)所示。若已显示“集群基本信息”和四张分析图表，则无需切换。
3. 如需使用集群对比、并行策略分析或MoE专家负载均衡分析，将鼠标移至右上角的返回图标，待显示“返回旧版”后单击该图标。

**图 1** 版本切换入口（上：前往新版；下：返回旧版）<a id="版本切换入口"></a>

![概览页签右上角的版本切换按钮，上图标出旧版中的“前往新版”，下图标出新版中的返回图标和“返回旧版”提示](../figures/system_tuning/cluster_summary_switch.png "版本切换入口")

![Summary tab with Go to new view above and Return to legacy view below](../figures/system_tuning/cluster_summary_switch_en.png "版本切换入口（英文界面）")

> [!NOTE]
>
> - 新版适用于DB格式的集群数据。TEXT格式数据和VS Code插件使用旧版，不显示版本切换按钮。
> - “概览（Summary）”和“通信（Communication）”共用版本设置。切换版本后保留当前集群，迭代、排序和图表选中状态恢复为默认值。下次打开支持新版的集群时，工具沿用已保存的版本偏好。

## 界面介绍

在界面上方选择“集群（Cluster）”和“迭代（Step）”。默认汇总全部迭代。选择某个迭代后，四张图表显示该迭代的统计结果，集群基本信息不变。切换集群后，迭代恢复为“全部”。

本文以1024卡模拟集群`B060_mock_1024`的迭代1为例。如[**图 2** 新版集群概览界面](#新版集群概览界面)所示，“设备数量”为1024，“各卡耗时分析”初始显示卡号0～39。图下方的滑块用于查看其他卡，未显示的卡仍参与集群统计。

**图 2** 新版集群概览界面<a id="新版集群概览界面"></a>

![1024卡集群的迭代1，区域1为集群基本信息，区域2至5为集群耗时、各卡耗时、通信时长耗时和集群带宽分析。两张卡级图表分别提供排序、Top N和横轴滑块](../figures/system_tuning/cluster_summary_overview.png "新版集群概览界面")

![Step 1 on 1,024 devices: cluster information, cluster time, rank time, communication time and bandwidth](../figures/system_tuning/cluster_summary_overview_en.png "新版集群概览界面（英文界面）")

**表 1** 界面区域说明<a id="界面区域说明"></a>

|区域|中文名称|英文名称|说明|
|--|--|--|--|
|1|集群基本信息|Cluster basic information|查看采集时间、采集时长（分钟）、设备数量和迭代数量，确认导入的数据是否符合预期。|
|2|集群耗时分析|Cluster time analysis|通过环形图查看各类耗时占集群累计总耗时的比例。|
|3|各卡耗时分析|Rank time analysis|通过堆叠柱比较各卡耗时，通过折线比较计算占比和通信占比。|
|4|通信时长耗时分析|Communication time analysis|按Rank汇总各通信域的耗时，比较传输、等待、同步和空闲时间。|
|5|集群带宽分析|Cluster bandwidth analysis|按传输类型查看集群带宽，单位为GB/s。|

## 使用说明

### 筛选高耗时卡并调整显示范围

“各卡耗时分析”和“通信时长耗时分析”分别提供“Top N”和“排序”选框，如[**图 3** 筛选与排序选项](#筛选与排序选项)所示。**Top N决定显示哪些卡，排序决定这些卡的排列顺序，滑块决定当前能看到哪一段。** 两张图的设置互不影响。

**图 3** 筛选与排序选项（左：Top N；右：排序）<a id="筛选与排序选项"></a>

![左侧Top N可选全部、10、20、50、100；右侧排序可选按卡号升序、按卡号降序、按总耗时升序、按总耗时降序](../figures/system_tuning/cluster_summary_controls.png "筛选与排序选项")

![Top N options on the left and sort options for rank and total time on the right](../figures/system_tuning/cluster_summary_controls_en.png "筛选与排序选项（英文界面）")

1. **筛选耗时最长的卡：** 在“各卡耗时分析”中，将“Top N”从“全部”改为“10”。工具从1024张卡中选出总耗时最长的10张卡，而不是选取卡号0～9。
2. **调整显示顺序：** 选择“按总耗时降序”，最左侧依次为Rank 888、777、999。切换为“按卡号升序”，最左侧依次为Rank 0、222、333，选中的仍是同一组卡。选择“按总耗时升序”只会将这10张卡从短到长排列，不会改选耗时最短的10张卡。
3. **放大局部数据：** 将“Top N”改为“50”，选择“按总耗时降序”。筛选结果超过40张卡时，图表初始显示前40张卡。拖动下方滑块的左、右边缘调整可见范围，或按住Ctrl键在绘图区滚动鼠标滚轮缩放，如[**图 4** 缩放横轴](#缩放横轴)所示。
4. **查看其他卡：** 拖动滑块中间的选中区域向左或向右平移。若要查找未入选的卡，将“Top N”恢复为“全部”，按卡号排序后再移动滑块。筛选结果不超过40张卡时，图表直接显示所有入选卡，不显示滑块。

**图 4** 缩放横轴（Top N为50，缩小滑块选中范围后）<a id="缩放横轴"></a>

![各卡耗时按总耗时降序排列，Top N保留50张卡，拖动滑块右边缘后放大查看最左侧的一组卡](../figures/system_tuning/cluster_summary_zoom.png "缩放横轴")

![The slider zooms in on the first 17 of the top 50 ranks by total time](../figures/system_tuning/cluster_summary_zoom_en.png "缩放横轴（英文界面）")

### 比较集群与各卡的耗时

“集群耗时分析”通过环形图展示五类耗时。图例空间不足时自动换行，无需翻页。将鼠标移至标题右侧的问号图标查看指标说明，移至扇区查看耗时（ms）。环形图中心显示所有Rank的累计耗时，而非单次迭代的实际持续时间。

在“各卡耗时分析”中，将“Top N”设为“10”，选择“按总耗时降序”。单击环形图中紫色的“空闲时间”扇区，两张图中的空闲时间同时高亮，如[**图 5** 高亮空闲时间](#高亮空闲时间)所示。单击其他扇区可切换高亮项，再次单击已选扇区可取消高亮。

**图 5** 高亮空闲时间<a id="高亮空闲时间"></a>

![环形图中空闲时间占58.123%，右侧总耗时最高的10张卡同步高亮紫色柱段，Rank 999位于第3列](../figures/system_tuning/cluster_summary_highlight.png "高亮空闲时间")

![Free accounts for 58.123% of cluster time and is highlighted in purple for the top 10 ranks](../figures/system_tuning/cluster_summary_highlight_en.png "高亮空闲时间（英文界面）")

图5中，环形图的总耗时为19588048.805 ms，空闲时间占58.123%。右侧虽然只显示10张卡，左侧统计范围仍是全部1024张卡。读取柱段时，请根据图例区分深蓝色的“计算时间（未重叠）”、蓝色的“计算通信重叠时间”和绿色的“通信时间（未重叠）”。

**表 2** 耗时指标说明<a id="耗时指标说明"></a>

|中文字段|英文字段|说明|
|--|--|--|
|计算时间（未重叠）|Computing (not overlapped)|计算总时间减去计算通信重叠时间。|
|通信时间（未重叠）|Communication (not overlapped)|执行通信且未被计算覆盖的时间。|
|计算通信重叠时间|Computing / communication overlapped|计算与通信同时进行的时间，在堆叠柱中只计一次。|
|空闲时间|Free|除预处理外，设备既未计算也未通信的时间。|
|预处理时间|Preparing|从迭代开始到首个计算或通信算子启动的时间。|

左侧纵轴表示堆叠柱的耗时（ms），右侧纵轴表示折线的占比（%）。每张卡的总耗时为表2中五项耗时之和。

- 计算占比 =（计算时间（未重叠）+ 计算通信重叠时间）/ 该卡总耗时 × 100%。
- 通信占比 =（通信时间（未重叠）+ 计算通信重叠时间）/ 该卡总耗时 × 100%。

两项占比都包含重叠时间，因此相加可能超过100%。选择“全部”时，先累加所有迭代的耗时，再计算占比。总耗时为0时，两项占比均为0。

### 对比各卡耗时与通信耗时

“各卡耗时分析”默认按卡号升序排列，按表2中五项耗时之和筛选。“通信时长耗时分析”默认按总耗时降序排列，按表3中四项耗时跨通信域累加后的总和筛选。即使两张图都选择“Top N”为“10”，入选的卡也可能不同。

**表 3** 通信耗时指标说明<a id="通信耗时指标说明"></a>

|中文字段|英文字段|说明|
|--|--|--|
|传输时间|Transit|通信算子传输数据所用的时间。|
|等待时间|Wait|通信过程中等待其他参与方就绪的时间。|
|同步时间|Synchronization|首次传输数据前，通信参与方进行同步所用的时间。|
|空闲时间|Free|通信算子内部的空闲时间，区别于表2中的设备空闲时间。|

**示例：为什么Rank 999在各卡耗时中排第3，却不在通信耗时前10名？**

1. 保持图5的设置，将鼠标移至第3根柱。如[**图 6** Rank 999的耗时明细](#各卡耗时明细)所示，Rank 999的空闲时间为20332.293 ms，通信时间（未重叠）为3404.764 ms。该卡约七成的迭代时间处于空闲状态。

   **图 6** Rank 999的耗时明细<a id="各卡耗时明细"></a>

   ![Rank 999的提示框显示空闲时间20332.293 ms，计算占比17.430%，通信占比13.596%](../figures/system_tuning/cluster_summary_rank_comparison.png "Rank 999的耗时明细")

   ![Rank 999: 20332.293 ms of free time and 3404.764 ms of non-overlapped communication](../figures/system_tuning/cluster_summary_rank_comparison_en.png "Rank 999的耗时明细（英文界面）")

2. 在“通信时长耗时分析”中单独将“Top N”设为“10”，保留“按总耗时降序”。如[**图 7** 通信耗时前10名](#通信耗时前10名)所示，前三张卡是Rank 888、0、444，Rank 999未入选。将鼠标移至Rank 777的柱上，可查看该卡的传输、等待、同步和空闲时间。

   **图 7** 通信耗时前10名<a id="通信耗时前10名"></a>

   ![通信耗时排名前10的卡中没有Rank 999，Rank 777的提示框显示等待时间7014.427 ms，传输时间157.399 ms](../figures/system_tuning/cluster_summary_communication.png "通信耗时前10名")

   ![Top 10 ranks by communication time. Rank 777 spent 7014.427 ms waiting and 157.399 ms in transit](../figures/system_tuning/cluster_summary_communication_en.png "通信耗时前10名（英文界面）")

3. 如需核对Rank 999的通信明细，将通信图的“Top N”恢复为“全部”，选择“按卡号降序”，在首屏查找Rank 999。跨图比较时请核对卡号，不要直接比较相同位置的柱。
4. Rank 999的迭代总耗时较长，不能据此判定其通信链路慢。若已导入原始时间线数据，可在“时间线（Timeline）”中查看该卡空闲区间前后的任务，检查计算任务的下发和通信等待情况。

### 查看集群带宽及传输明细

“集群带宽分析”优先按RDMA、SDMA、HCCS的顺序显示有数据的传输类型。将鼠标移至目标柱上，可同时查看带宽（GB/s）、传输大小（MB）和传输时长（ms），如[**图 8** RDMA传输明细](#传输明细)所示。

**图 8** RDMA传输明细<a id="传输明细"></a>

![集群带宽图从左到右为RDMA、SDMA和HCCS，RDMA的带宽为20.205 GB/s，传输大小为3402612.279 MB，传输时长为168407.550 ms](../figures/system_tuning/cluster_summary_bandwidth.png "RDMA传输明细")

![RDMA bandwidth: 20.205 GB/s for 3402612.279 MB transferred in 168407.550 ms](../figures/system_tuning/cluster_summary_bandwidth_en.png "RDMA传输明细（英文界面）")

同一传输类型的带宽 = 总传输大小（MB）/ 总传输时长（ms）。例如，迭代1中，RDMA的带宽为3402612.279 MB / 168407.550 ms ≈ 20.205 GB/s。该值不是各卡带宽的算术平均值，也不随卡级图表的Top N变化。

比较不同迭代时，应对照同一传输类型的传输大小和传输时长。若需定位具体通信域或某张卡，请在“通信（Communication）”页签选择相同的集群和迭代，查看“通信域性能波动分析”和“通信时间与带宽分析”。

## 常见问题

|现象|处理方法|
|--|--|
|找不到“前往新版”按钮，或按钮不可用。|确认已打开“概览”或“通信”页签，使用的是DB格式的集群数据，且不在VS Code插件中。如提示“请先退出集群对比”，右键单击基线集群目录，选择“取消设置基线数据”，再切换版本。|
|“迭代”下拉框不可用，或提示“请选择已解析完成的集群”。|选择已完成解析的集群。如果集群名称后显示“解析中”，请等待集群数据和通信耗时数据解析完成。|
|环形图总耗时为0，或部分图表显示“暂无数据”。|先将迭代切换为“全部”。若仍无数据，检查导入的DB是否包含对应统计：集群和各卡耗时依赖`ClusterStepTraceTime`，通信耗时依赖`CommTimeStatistic`，带宽依赖`TransitStatistic`。若缺少统计，请按“使用前准备”重新生成并导入数据。|
|某项耗时或带宽为0。|某项通信耗时全部缺测，或某类传输的总耗时不大于0时，相应指标显示为0。请核对采集范围和原始数据，不要仅据此判断没有通信。|
|某张图表提示“数据加载失败”。|单击该图表中的“重试”，无需重新加载其余图表。若整个新版页面不可用，可单击“重试”或“返回旧版”。|
