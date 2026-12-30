# 基于 MindStudio Insight 的 DeepSeek-V2-Lite 分组 GEMM 算子调优

> **快速导航**：[1. 案例背景](#sec-1) · [2. 分析方法论](#sec-2) · [3. 环境准备与数据采集](#sec-3) · [4. 基线算子性能分析](#sec-4) · [5. 优化方案与效果验证](#sec-5) · [6. 总结](#sec-6) · [7. 参考信息](#sec-7)

## 1. 案例背景<a id="sec-1"></a>

DeepSeek-V2-Lite 的混合专家（Mixture of Experts，MoE）层将每个 Token 分配给多个专家。以 gate 投影为例，每个专家都要将分配给自己的输入矩阵 A 与权重矩阵 B 的转置相乘。使用 DeepGEMM-Ascend 的分组矩阵乘（Grouped GEMM）可以在一次算子调用中完成多个专家的计算，但不同专家使用的权重并不相同。

对单个专家而言，输入矩阵 A 的每一行对应一个 Token，行数记为 M。沿行方向划分出的计算块称为 **M 块**。本例每块最多处理 256 行，因此接收 255 个 Token 的专家只需一个 M 块，接收 333 个 Token 的专家则需要两个 M 块。

同一专家的不同 M 块在计算相同的输出列时，可以复用同一份权重分片。如果大部分专家只有一个 M 块，缺少这种复用机会，默认的 L2 Cache 读取策略是否仍然合适？

本案例以 DeepSeek-V2-Lite 第一个 MoE 层的 gate、up 和 down 投影为例，介绍如何使用 MindStudio Insight 的算子详情界面分析计算负载和数据搬运，结合专家分组情况调整权重矩阵 B 的 L2 Cache 读取提示，并验证调整前后的精度和性能。

## 2. 分析方法论<a id="sec-2"></a>

1. **确认分析对象**：使用 `msprof op` 采集两种投影形状的算子数据，导入 MindStudio Insight，在基础信息中核对 Kernel 名称、形状和执行时长。
2. **分析计算与访存负载**：在同一个 Block 上查看 Cube、Vector 的活动占比，再沿 GM → L2 Cache → L1 查看数据搬运，区分读命中率和读写合计命中率。
3. **确定优化方案**：结合各专家的 M 块数和算子源码，判断哪些权重分片有跨 M 块复用的机会，选择需要调整的读取提示。
4. **验证优化效果**：对比相同 Block 和全部 Cube 子块的采集指标，检查算子精度，再测量预热后连续调用的设备耗时。

## 3. 环境准备与数据采集<a id="sec-3"></a>

### 3.1 验证环境

基线版本和优化版本的精度检查、算子回放及连续计时均在同一张 NPU 上完成。

| 项目 | 验证环境 | 用途 |
| --- | --- | --- |
| NPU | Ascend 950PR，单卡 | 上板执行算子 |
| CANN Toolkit、950-ops | 9.3.0-beta.1 | 编译、运行算子 |
| PyTorch、torch_npu | 2.14.0 | 构造输入并检查精度 |
| msProf（`msprof`） | 26.3.0 | 记录每次调用的设备耗时 |
| msOpProf（`msprof op`） | 26.3.0 | 采集算子回放及计算、访存指标 |
| MindStudio Insight | 26.2.0，JupyterLab 插件 | 导入并分析算子数据 |

工具安装参见《[msOpProf 安装指南](https://gitcode.com/Ascend/msopprof/blob/master/docs/zh/install_guide/msopprof_install_guide.md)》、《[MindStudio Insight 安装指南](../../install_guide/mindstudio_insight_install_overview.md)》和《[JupyterLab 插件安装指南](../Jupyter_Plugin_Installation_Guide.md)》。本例从 Toolkit 的 `share/info/msprof/version.info` 核对系统采集工具版本，用 `msprof op --version` 核对算子采集工具版本。

### 3.2 准备算子输入

本案例采用 [deepseek-ai/DeepSeek-V2-Lite 的固定版本配置](https://huggingface.co/deepseek-ai/DeepSeek-V2-Lite/blob/604d5664dddd88a0433dbae533b7fe9472482de0/config.json)（revision：`604d5664dddd88a0433dbae533b7fe9472482de0`）。模型配置给出了 64 个路由专家、每个 Token 选择 6 个专家以及投影维度。

各专家实际收到的 Token 数取决于输入。本例固定一次 batch 为 1、输入长度为 512 个 Token 的预填充（prefill）请求，记录第一个 MoE 层的[专家计数](./route-counts.json)，共 3072 次分配。算子复现从这份计数开始，不重新执行路由。

对单个专家，输入 A 的形状为 `[M, K]`，权重 B 的形状为 `[N, K]`，输出为 `A @ B.T`。M 为该专家接收的 Token 数，N、K 由投影类型决定。

| 投影 | N | K | 功能 |
| --- | ---: | ---: | --- |
| gate、up | 1408 | 2048 | 将隐藏状态投影到专家中间维度 |
| down | 2048 | 1408 | 将中间结果投影回隐藏维度 |

[算子测试程序](./deepseek_grouped_operator_probe.py)固定上述分组和形状，使用相同的随机种子为两个版本生成 BF16 输入和权重。复现时不需要下载模型权重或执行完整模型。

### 3.3 编译算子并采集性能数据

按《[分组 GEMM 算子编译、采集与复现说明](./README.md)》准备两份相同版本的 DeepGEMM-Ascend 源码，仅在优化版本应用第 5.1 节的补丁。分别编译后，在同一 Bash 会话中执行以下命令。`CASE` 和 `WORK` 由复现说明中的准备步骤设置，`OUT` 需指向尚不存在的目录。

```bash
export OUT="$WORK/results-01"
bash "$CASE/collect.sh"
find "$OUT" -name visualize_data.bin -print
```

[采集脚本](./collect.sh)调用 `msprof op` 进行上板采集，关键命令如下：

```bash
msprof op --output="$dest/profile" --kernel-name="$filter" \
    --aic-metrics=BasicInfo,PipeUtilization,L2Cache,Memory \
    --replay-mode=kernel --launch-count=1 "${probe[@]}"
```

测试程序按 gate、up、down 的顺序调用 `deep_gemm.m_grouped_bf16_gemm_nt_contiguous`。本例的单次回放按 **Kernel 形状** 选取分析对象。gate 和 up 使用相同的专家分组、N/K 和 Kernel 模板，按名称过滤无法区分二者。由于 `--launch-count=1` 只选取首个匹配的调用，本例用先执行的 gate 分析这一形状，另采集形状不同的 down：

- **gate**：将 `filter` 设为 `*bf16_gemm_impl*`，选取首次匹配的 gate 调用。
- **down**：将 `filter` 设为 `*bf16_gemm_impl*ELj2048ELj1408*`，根据 N、K 筛选 down 调用。

**图 1**<a id="fig-1"></a>　核对 msprof op 版本、基线 gate 采集日志和导入文件

![终端显示 msopprof 版本、采集成功信息和 visualize_data.bin 大小](./figures/gate-msprof-op-log.png)

[图 1](#fig-1) 中红色部分为 `grep` 从采集日志中匹配的内容。基线 gate 在设备 0 上采集，回放时长为 244.856995 μs。下面以这份数据为例，核对导入的算子并分析其计算和访存负载。

> [!NOTE]
>
> 本案例为实际设备上板采集，不设置仿真参数 `--soc-version`。`msprof op` 的回放时长和第 5.4 节连续调用的设备耗时分别统计。

## 4. 基线算子性能分析<a id="sec-4"></a>

### 4.1 导入算子数据并核对基础信息

打开 MindStudio Insight，在左侧数据管理区（Data Manager）单击 **Import Data**，如[图 2](#fig-2) 所示。

**图 2**<a id="fig-2"></a>　算子数据导入入口

![MindStudio Insight 左上角的 Import Data 按钮](./figures/gate-import-data.png)

根据第 3.3 节 `find` 命令的输出，选择 `$OUT/gate-tile256/profile/OPPROF_*/visualize_data.bin` 对应的实际文件，单击 **Confirm**。[图 3](#fig-3) 为便于导入，将四份同名文件按投影和版本分目录存放的副本。`gate-tile256` 表示基线 gate，`gate-l2-bypass` 表示优化后的 gate。复现时可直接导入原文件，无需复制。

**图 3**<a id="fig-3"></a>　选择基线 gate 的算子数据文件

![选中 gate-tile256 目录中的 visualize_data.bin](./figures/gate-select-bin.png)

切换到**详情（Details）**界面，查看**基础信息（Base Info）**。

**图 4**<a id="fig-4"></a>　基线 gate 的算子基础信息

![基线 gate 的 Kernel 名称、执行时长、算子类型和设备号](./figures/baseline-gate-details.png)

[图 4](#fig-4) 中，**Name** 包含 `bf16_gemm_impl` 和 `ELj1408ELj2048`，分别对应目标 Kernel 和 gate 的 N、K。**Duration** 约为 244.857 μs，与[图 1](#fig-1) 的采集日志一致。记录名称中的 `ELS2_0` 字段，后续用它核对读取提示是否改变。

### 4.2 计算工作负载分析

在**计算工作负载分析（Compute Workload Analysis）**区域，将 **Block ID** 设为 **0**，查看 **Pipe Utilization** 柱状图。

**图 5**<a id="fig-5"></a>　基线 gate 的计算单元活动占比（Block 0）

![Cube All Active 约为 24%，两个 Vector 子块的活动占比较低](./figures/baseline-gate-pipe.png)

[图 5](#fig-5) 中，Cube FP 与 Cube All Active 两个条形长度接近，活动占比约为 24%，两个 Vector 子块的活动占比均很低。该图可以看出主要计算集中在 Cube 单元，但不能把 Cube 未活动的时间都算作访存等待。接下来查看同一 Block 的数据搬运路径。

### 4.3 内存负载分析

在**内存负载分析（Memory Workload Analysis）**区域，保持 **Block ID** 为 **0**，将 **Show As** 设为 **Bandwidth(GB/s)**。沿 GM → L2 Cache → L1 → L0A/L0B 查看输入数据的搬运路径。

**图 6**<a id="fig-6"></a>　基线 gate 的数据搬运路径和 L2 Cache 统计（Block 0）

![基线 gate 的 L2 Cache 命中率、L2 到 L1 带宽和读请求统计](./figures/baseline-gate-memory.png)

[图 6](#fig-6) 中有两处命中率，分析权重读取时应注意统计范围：

- **① L2 Cache**：框内的 24.58% 是读写合计命中率，包含写请求。
- **② L2 Cache → L1**：箭头上的 57.76 GB/s 表示该路径的搬运带宽，包含不同操作数的数据。
- **③ L2 Cache Read**：只统计读请求。118643 次读请求中命中 24405 次，读命中率为 20.570114%。可放大查看[基线 Cache 表](./figures/baseline-gate-l2.png)。

### 4.4 结合专家分组分析权重复用机会

[图 6](#fig-6) 展示整个 Block 的访存情况，不能直接区分 A 和 B 的读请求。要判断是否值得调整 B 的读取策略，还需要核对权重的搬运代码和各专家的分块情况。

在 [DeepGEMM-Ascend 的 BF16 Kernel](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/deep_gemm/include/deep_gemm/bf16_gemm.hpp#L99-L118) 中，先按专家编号选出权重矩阵 B，再由 `copy_gm_to_l1` 将输入分片搬入 L1。比较两个操作数的索引，可以看出它们的复用方向不同：

- **A 分片 `a.index(m_idx, k_idx)`**：固定 M、K 分片，切换输出列块时，A 的地址不变。
- **B 分片 `b.index(n_idx, k_idx)`**：固定专家和 N、K 分片，切换 M 块时，B 的地址不变。切换专家后，即使 N、K 索引相同，读取的也是另一份权重。

因此，要判断 B 在一次调用内有多少跨 M 块复用机会，需按专家分别统计，不能把不同专家的行数先相加再分块。

每个专家的 M 块数等于该专家接收的 Token 数除以 256 后向上取整。这里的 M 块是矩阵的行分块，不能与 MindStudio Insight 中用 **Block ID** 标识的执行单元一一对应。64 个专家中有 51 个活跃，其余 13 个未分配到 Token。对活跃专家统计如下：

| 每个专家接收的 Token 数 | 专家数 | 每个专家的 M 块数 | M 块总数 |
| --- | ---: | ---: | ---: |
| 1～256 | 49 | 1 | 49 |
| 267、333 | 2 | 2 | 4 |
| 合计 | 51 | — | 53 |

53 个 M 块对应 13568 行对齐布局。**51 个活跃专家中，49 个没有第二个 M 块来复用同一片 B。** 这并不排除块内复用或多次调用之间的复用。

> [!NOTE]
>
> **块数与有效行数**：256 是计算块数时使用的上限。以 333 行为例，按本版本的[分组调度逻辑](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/deep_gemm/include/deep_gemm/scheduler.hpp#L251-L262)，调度器将 333 行按[每 16 行一个单元](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/deep_gemm/include/deep_gemm/common.hpp#L87)向上取整为 21 个单元，均衡分给两个 M 块，分别为 11 和 10 个单元。[扣除末块的 3 行填充](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/deep_gemm/include/deep_gemm/scheduler.hpp#L175-L180)，两块的有效行数分别为 176 和 157。

### 4.5 核对默认读取策略与实际分组的差异

既然多数专家只有一个 M 块，为什么[图 4](#fig-4) 中 B 的读取提示仍是 `ELS2_0`？沿 DeepGEMM-Ascend 的调用路径，可以从输入张量推导出默认配置。

[测试程序](./deepseek_grouped_operator_probe.py)为矩阵 A 预留 `64 × 512 = 32768` 行，调用时没有传入可选参数 [`expected_m_for_psum_layout`](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/csrc/apis/gemm.hpp#L652-L658)。在 `MGroupedContiguousWithPsumLayout` 路径下，Host 端从[张量形状](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/csrc/apis/gemm.hpp#L88-L90)取得 A 的行数 `m` 和组数 `g`，[默认用 `m / g` 估计每组的 M](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/csrc/apis/gemm.hpp#L156-L186)。这里用的是缓冲区容量，不是对齐后的 13568 行，也不是 3072 行有效数据。

按 [BF16 Kernel 的模板参数顺序](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/deep_gemm/include/deep_gemm/bf16_gemm.hpp#L9-L18)核对采集到的 Kernel 名称，两种形状的 `BLOCK_M` 和 `BLOCK_N` 均为 256。将这些值代入 [DeepGEMM-Ascend 的默认规则](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/csrc/jit_kernels/heuristics.hpp#L205-L210)：

| Host 端估算项 | gate、up | down |
| --- | --- | --- |
| 每组行数 `d.expected_m` | 32768 / 64 = 512 | 32768 / 64 = 512 |
| M 块数 `num_m_blocks` | ceil(512 / 256) = 2 | ceil(512 / 256) = 2 |
| N 块数 `num_n_blocks` | ceil(1408 / 256) = 6 | ceil(2048 / 256) = 8 |

对 M 分组路径，只有同时满足 `num_m_blocks <= 1` 和 `num_n_blocks > num_m_blocks`，才会为 B 选择 `NOTALLOC_KEEP`。两种形状的 N 块数都大于 M 块数，但估计的 M 块数为 2，不满足第一个条件，因此均选择 `NORMAL_FIRST_VICTIM`，对应枚举值 0。

**默认策略按每组两个 M 块做选择，实际却只有两个专家需要第二块。** 这个差异提示，按预留容量估计的 B 分片复用机会可能偏多。下面保持输入、分组布局和计算分块不变，单独检验 B 的读取策略。

## 5. 优化方案与效果验证<a id="sec-5"></a>

### 5.1 调整权重矩阵 B 的 L2 Cache 读取提示

根据《[Ascend C 9.3.0-beta.1 的 `asc_load_l2_cache_mode` 定义](https://gitcode.com/cann/asc-devkit/blob/v9.3.0-beta.1/docs/zh/api/SIMD-API/c_api/defs/enum/asc_load_l2_cache_mode.md)》，本例比较的两种策略作用于从 GM 搬入 L1 的读取操作：

| 读取策略 | 枚举值 | 对指定读取的影响 |
| --- | ---: | --- |
| `NORMAL_FIRST_VICTIM` | 0 | 使用 L2 Cache，将分配的缓存行标记为高替换优先级，即更优先被替换。 |
| `NOTALLOC_KEEP` | 4 | 直接从 GM 读取，不为该次读取分配 L2 缓存行，保持已有缓存行的状态不变。 |

**缓存分配与权重复用的取舍**

以 gate 为例，[测试程序](./deepseek_grouped_operator_probe.py)在 GM 中为 A 分配 `[32768, 2048]` 的缓冲区，B 的形状为 `[64, 1408, 2048]`，包含 64 个专家各自的权重。按本次 Kernel 的 `BLOCK_N = 256`、`BLOCK_K = 128` 分块，每个专家的 B 可划分为 `ceil(1408 / 256) × (2048 / 128) = 6 × 16` 个逻辑分片。其中 N 方向的前 5 个块各有 256 行，最后一个块有 128 行。

图的上半部分展示一个专家的 gate 投影。绿色标出 A 的一个分片，蓝色依次标出 B 中同一 K 分块列、不同 N 分块行的两个分片。由于计算的是 `A @ B.T`，B 的两个行块对应输出的两个列块。固定 M 块和 K 分片，计算这两个输出列块的部分和时，需要复用同一片 A。

图的下半部分只跟踪三个分片中各一条缓存行大小的数据：X 来自 A，B0、B1 分别来自 B 的两个行块。假设三者最初均不在 L2，两次计算都需要向 L1 加载 X；默认策略下为 B0 分配缓存行时会替换 X，其间没有其他访问干扰。

<a id="fig-l2-allocation"></a>

![两次计算依次读取 X、B0 和 X、B1。默认策略第二次需要从 GM 重读 X；优化策略保留 X，第二次从 L2 取数。](./figures/b-weight-l2-allocation.gif)

**示意图**　gate 投影的矩阵分块及两次计算中的数据搬运对比

| 计算步骤 | `NORMAL_FIRST_VICTIM` | `NOTALLOC_KEEP` |
| --- | --- | --- |
| 第一次：X、B0 | 从 GM 读取 X、B0，B0 替换 X | 从 GM 读取 X、B0，B0 不分配缓存行，X 保留在 L2 |
| 第二次：X、B1 | X 未命中，从 GM 重新读取 X，再从 GM 读取 B1 | X 命中，从 L2 读取 X，只需从 GM 读取 B1 |
| 两次合计（仅图中所选数据） | 从 GM 取数 4 次，向 L1 供数 4 次 | 从 GM 取数 3 次，向 L1 供数 4 次 |

**节省的是第二次从 GM 取回 X 的开销，不是少算一个输出块，也不是少向 L1 供数一次。** 如果这次取数的延迟没有被其他计算掩盖，减少等待就可能缩短 Kernel 执行时间。表中按所选数据的来源计数，不是硬件事务计数，不能据此推算整个 Kernel 的 GM 流量或耗时降幅。

若 B0 原本不会替换 X，示例中的这次节省就不存在。若后续还要复用 B0，默认策略反而有机会命中。因此，是否受益取决于实际的访问顺序和复用情况。

**修改 DeepGEMM-Ascend 的配置**

[实验补丁](./deepseek_grouped_l2_hint.patch)应用于 **`deepseek-ai/DeepGEMM-Ascend` 仓库**（提交 `fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7`）的 [`csrc/jit_kernels/heuristics.hpp`](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/csrc/jit_kernels/heuristics.hpp#L205-L212)，不修改 MindStudio Insight 的产品代码。在上述默认规则之后、返回配置之前加入以下判断，匹配时只覆盖 B 的读取提示 `c.l2_ctrl_b`：

```cpp
if (is_m_grouped(d.gemm_type) && dtype.elem_bits == 16 && !dtype.has_sf && d.num_groups == 64 &&
    ((d.n == 1408 && d.k == 2048) || (d.n == 2048 && d.k == 1408)))
    c.l2_ctrl_b = asc_load_l2_cache_mode::NOTALLOC_KEEP;
```

[JIT 生成代码时](https://github.com/deepseek-ai/DeepGEMM-Ascend/blob/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7/csrc/jit_kernels/bf16_gemm.hpp#L48-L60)，`config.l2_ctrl_b` 作为模板参数 `kL2CtrlB` 传给 BF16 Kernel，最终用于第 4.4 节中 B 的 `copy_gm_to_l1` 调用。读取提示也参与候选配置的成本估算，因此还需核对最终选中的分块和流水参数是否变化。

按第 4.1 节的方法导入 `gate-l2-bypass` 对应的 `visualize_data.bin`，对比两版的完整 Kernel 名称。

**图 7**<a id="fig-7"></a>　优化后 gate 的算子基础信息

![优化后 gate 的 Base Info，Name 中的 B 读取提示为 ELS2_4，Duration 约为 246.460 μs](./figures/candidate-gate-details.png)

对照[图 4](#fig-4) 和[图 7](#fig-7)，两个 **Name** 中的 `ELj1408ELj2048` 相同，表示 N、K 未变。沿名称向下找到 `asc_load_l2_cache_mode`，其后的 `0ELS2_0` 变为 `0ELS2_4`。按形状核对完整模板名，除 B 的读取提示外，其余字段一致。四份算子数据的 Block Dim 均为 28。

[图 7](#fig-7) 的 **Duration** 为 246.460 μs，高于[图 4](#fig-4) 的 244.857 μs。这里看到的是单次 Kernel 回放，调整读取提示没有缩短这次回放的时间。

> [!NOTE]
>
> 这里改变的是 `kL2CtrlB` 控制的权重读取，并未全局关闭 L2 Cache。A 的读取和结果写回策略保持不变。[图 8](#fig-8) 统计的是整个 Block，因此仍能看到 L2 命中，不能将该命中率解释为 B 的命中率。

### 5.2 对比优化前后的访存指标

**对比同一个 Block**

打开优化版本 gate 的**内存负载分析**区域，选择与[图 6](#fig-6) 相同的 Block ID 和带宽单位，按标号依次对照。

**图 8**<a id="fig-8"></a>　优化后 gate 的数据搬运路径和 L2 Cache 统计（Block 0）

![优化后 gate 的 L2 Cache 命中率、L2 到 L1 带宽和读请求统计](./figures/candidate-gate-memory.png)

| [图 6](#fig-6)、[图 8](#fig-8) 中的指标 | 优化前 | 优化后 |
| --- | ---: | ---: |
| ① L2 读写合计命中率 | 24.58% | 21.32% |
| ② L2 Cache → L1 带宽 | 57.76 GB/s | 57.38 GB/s |
| ③ 读命中数 / 总读请求数 | 24405 / 118643 | 20331 / 118643 |
| ③ 读命中率 | 20.570114% | 17.136284% |

对照[优化后的 Cache 表](./figures/candidate-gate-l2.png)可以看到，gate 的总读请求数不变，读命中数减少。对 down 重复相同操作，Block 0 的读命中率却从 11.875% 上升到 16.191%。单个 Block 的变化能否代表整个 Kernel？

**对比全部 Cube 子块**

分别选择四份采集数据中 Block ID 为 0～27 的 `cube0` 子块。对活动占比和读命中率取算术平均，对计数和数据量求和。MTE2 和 Cube 活动占比来自 `PipeUtilization.csv`，缓存统计和搬运数据量分别来自 `L2Cache.csv` 和 `Memory.csv`。最后一行是整个 Kernel 的单次回放时长。

| 指标 | gate 优化前 | gate 优化后 | down 优化前 | down 优化后 |
| --- | ---: | ---: | ---: | ---: |
| MTE2 活动占比 | 98.81% | 98.85% | 98.85% | 98.90% |
| Cube 活动占比 | 22.99% | 22.69% | 22.04% | 21.56% |
| GM → L1 数据量（KB） | 372245 | 372245 | 366101 | 366101 |
| `aic_read_close_victim` | 1208508 | 40614 | 1194260 | 26472 |
| `aic_read_hit_rate(%)` 均值 | 17.51% | 15.98% | 17.39% | 15.87% |
| 单次回放 Duration（μs） | 244.857 | 246.460 | 244.917 | 251.337 |

与 down 的 Block 0 不同，down 全部 Cube 子块的读命中率均值下降。两种形状的 GM → L1 数据量均未变化，`aic_read_close_victim` 计数明显减少，但**优化版本的单次回放均略慢**。这些汇总指标无法区分具体缓存行的替换与复用，不能据此确认第 5.1 节[示意图](#fig-l2-allocation)中的替换实际发生，也不能将 MTE2 的高活动占比等同于带宽饱和。连续调用是否受益，需结合第 5.4 节的设备计时判断。

### 5.3 精度验证

按专家取出有效行，将 A、B 转为 FP32 后计算 `A @ B.T` 作为参考。用误差的均方根除以参考值的均方根，得到相对 RMS，分母下限为 `1e-6`。对齐填充行不参与计算。

两个版本的 gate、up、down 最大相对 RMS 分别约为 0.001684、0.001673、0.001673，均低于 0.01 的阈值。

### 5.4 连续调用性能验证

第 3.3 节的 `--launch-count=1` 只选中每种形状首次匹配的调用，位于预热阶段。为判断预热后连续复用同一组操作数时的性能，另用系统 `msprof` 采集 `Task Duration(us)`。计算降幅时不使用单次回放时长或 Python 墙钟时间。

1. **剔除预热调用**：每个进程按 gate、up、down 的顺序运行，每种投影先预热 5 次，检查精度后再连续调用 40 次。从 `op_summary_*.csv` 中按时间顺序筛出 135 条目标记录，每 45 条为一组，去掉每组前 5 条。gate 和 up 同名同形，需按调用顺序区分。
2. **交换运行顺序**：以 A 表示基线版本、B 表示优化版本，分别按 ABBA 和 BAAB 启动独立进程。8 个进程共保留 960 次目标调用。
3. **计算设备耗时**：每种投影先计算单个进程保留的 40 次均值，再对同版本进程等权平均。将三个投影未舍入的均值相加，按 `(优化前合计 - 优化后合计) / 优化前合计` 计算降幅。

执行以下命令复算。[审计脚本](./audit_deepseek_grouped_operator.py)同时核对设备号、Block 数、形状和两类采集的完整 Kernel 模板。

```bash
python "$CASE/audit_deepseek_grouped_operator.py" "$OUT"
```

**图 9**<a id="fig-9"></a>　离线审计脚本复算 ABBA、BAAB 及合并结果

![终端显示由公开审计脚本复算的 ABBA、BAAB 和合并 Task Duration 结果](./figures/operator-audit.png)

[图 9](#fig-9) 用 `grep` 筛选出审计脚本输出中的三组结果。以 `combined` 为例，`baseline_us` 和 `candidate_us` 分别为两版去掉预热后的三投影均值之和，`reduction_percent` 为降幅。三者均来自系统采集的 `op_summary_*.csv`，不使用[图 4](#fig-4)、[图 7](#fig-7) 的回放时长。

| 进程顺序 | 优化前三项之和（μs） | 优化后三项之和（μs） | 耗时降幅 |
| --- | ---: | ---: | ---: |
| ABBA | 721.472 | 664.277 | 7.927% |
| BAAB | 721.743 | 665.928 | 7.733% |
| 两组合并，每版 4 个进程 | 721.607 | 665.103 | 7.830% |

两种运行顺序下设备耗时均下降。按进程分别求三项均值之和，基线 4 个进程的范围为 720.63～722.31 μs，优化版为 663.37～665.97 μs。即使是优化版中耗时最长的进程，也低于基线中耗时最短的进程。这里比较的是 8 个独立进程，960 次调用并非 960 个独立样本。

### 5.5 对照首次调用、连续调用和单次回放

为检查测量结果的差异是否仅由预热引起，保留系统采集里每种投影的首次调用，单独计算其均值。具体做法是从每个进程按时间排序的 135 条目标记录中，取第 1、46、91 条，分别对应 gate、up、down，再对同一版本的 4 个进程取平均。这三条记录不计入第 5.4 节的连续调用结果。完整审计输出中的 `combined.first_call_mean_us` 和 `combined.mean_us` 分别对应下表的首次调用和连续调用；单次回放取各算子采集结果的 `duration_us`。

| 投影 | 系统采集：首次调用（μs） | 系统采集：预热后连续调用（μs） | 算子采集：单次回放（μs） |
| --- | ---: | ---: | ---: |
| gate | 317.975 → 254.990 | 239.447 → 218.332 | 244.857 → 246.460 |
| up | 325.902 → 253.677 | 239.477 → 212.127 | 未单独采集 |
| down | 314.641 → 258.978 | 242.683 → 234.643 | 244.917 → 251.337 |

表中箭头表示优化前 → 优化后。按连续调用的未舍入均值计算，三项合计节省约 56.50 μs。其中 gate 和 up 合计节省约 48.46 μs，占总节省时间的约 86%；down 节省约 8.04 μs。

**up 未单独回放**：如第 3.3 节所述，gate 和 up 的形状与 Kernel 模板相同，本例只对其中先执行的 gate 做单次回放。两者的操作数和调用位置不同，不能把 gate 的回放时长填作 up 的结果。系统 `msprof` 则按调用顺序分别统计了 up 的首次调用和连续调用，up 的连续调用耗时已计入第 5.4 节的合计。

以 gate 为例，系统采集中首次调用和预热后调用都变快了，单次回放却略慢。因此，**仅凭回放选中了预热段的调用，不能解释结果方向不同**。不能把首次调用与单次回放视为同一次测量，也不能据此推断回放时的缓存状态。

**独立复验**：在同一张卡上复用已编译的两份算子，用本案例的 `collect.sh` 和新的输出目录、JIT 缓存重新执行两组测试。ABBA、BAAB 的降幅分别为 8.114%、8.271%，合并后三项之和从 723.402 μs 降至 664.136 μs，下降 8.193%。复验中的 gate 和 down 单次回放仍略慢。复验仅用于检查结果方向，不与第 5.4 节的原始数据合并。

## 6. 总结<a id="sec-6"></a>

本案例从 MindStudio Insight 的计算工作负载和内存负载视图出发，结合专家分块和权重搬运代码，选择 B 的 L2 Cache 读取提示进行对照。固定分组、形状及操作数后，**连续调用时，gate、up、down 各一次的平均设备耗时之和下降了 7.830%**。该结果不包含路由、激活、数据重排或模型其他部分。

分析同类问题时，应先确认统计范围。单个混合 Block 的读命中率不代表全部 Cube 子块的均值，单次回放也不能代替预热后的连续计时。本例两种测量的调用位置及采集方式不同，且未单独控制缓存初始状态，尚不能确定两者变化方向不同的原因。

补丁按分组类型、位宽、缩放因子、组数和 N/K 匹配，不检查专家计数，也未严格限定为单个 BF16 接口。本案例只验证了 BF16 的 `MGroupedContiguousWithPsumLayout` 路径。若输入变长、专家分布改变或使用其他数据类型，应重新分析权重复用情况并实测验证。

## 7. 参考信息<a id="sec-7"></a>

- 《[MindStudio Insight 算子调优概述](../../user_guide/operator_tuning/operator_tuning_overview.md)》
- 《[算子详情（Details）界面说明](../../user_guide/operator_tuning/details.md)》
- [DeepGEMM-Ascend 本案例使用的源码版本](https://github.com/deepseek-ai/DeepGEMM-Ascend/tree/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7)
- 《[分组 GEMM 算子编译、采集与复现说明](./README.md)》
