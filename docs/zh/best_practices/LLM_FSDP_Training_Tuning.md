# 基于 MindStudio Insight 的大模型 FSDP 微调系统级调优

> **快速导航**：[1. 案例背景](#sec-1) · [2. 分析方法论](#sec-2) · [3. 复现准备](#sec-3) · [4. 基线性能瓶颈定位](#sec-4) · [5. 系统级优化方案与效果验证](#sec-5) · [6. 总结](#sec-6) · [7. 完整复现脚本](#appendix-script) · [8. 参考信息](#sec-8)

## 1. 案例背景<a id="sec-1"></a>

本案例在单张昇腾 A3 的两个 Die 上运行两个 Rank，使用 PyTorch 原生 FSDP1（Fully Sharded Data Parallel）对 **Qwen2.5-7B-Instruct** 做 BF16 全参监督微调（SFT）。训练时，参数、梯度和优化器状态会与激活值及临时缓冲区共同占用显存。这里用 `FULL_SHARD` 将模型状态分片存储，为训练过程留出显存空间。

在中文指令集 `alpaca-gpt4-data-zh` 上，动态 Padding 基线每秒处理 **1,575.4 个非 Padding 输入 Token**，稳态 5 步耗时极差为 **227.4 ms**。从哪里开始优化？下面依次检查变长输入、梯度累积期间的通信和未融合的小算子，再用分组实验验证各项修改。

> **场景说明**：本案例所有实测数据均基于单张昇腾 A3、双 Die（2×64 GiB HBM，单 Die 可用约 61.3 GiB，对应 2 Rank；下文统一简称“双 Die / 2 Rank”）实机测得，实测结论限定于该场景。

本案例以真实开源模型与数据集构建可控复现基线，通过 MindStudio Insight 的**概览、通信、算子与时间线**四视图完成逐层定位与闭环优化，核心收益如下：

- **严格同负载对照（32,768 tokens/step，G4 → G6）**：FSDP 通信优化与昇腾融合算子将单步耗时降低 **10.5%**（`6,461.8 ms → 5,786.1 ms`，非 Padding 输入吞吐 **+11.7%**），按日志保留的四位小数，8 步跨 Rank 平均 Loss 的最大绝对差为 `0.0006`。
- **端到端对照（动态 Padding 基线 G1 → 全链路优化 G6）**：每步非 Padding 输入从约 4,377 增至 32,768 个 Token，平均单步耗时从 2,779.4 ms 增至 5,786.1 ms。每秒处理的非 Padding 输入从 **1,575.4 增至 5,663.2 个 Token（3.59×）**。详见 [5.1 单步耗时与吞吐的关系](#sec-5-1)。
- **关键工程经验**：如何判断通信总耗时相差 662.7 ms 是否值得优先优化？为什么取消微步同步后单步耗时反而增加？参见 [5.2 慢卡告警分析](#sec-5-2) 和 [5.4 显存反例](#sec-5-4)。

<details>
<summary>查看详情：与本仓库现有调优案例的互补关系</summary>

- 《[基于 MindStudio Insight 定位集群快慢卡问题](./Cluster_Slow_Rank_Analysis.md)》聚焦集群节点/卡间负载不均或并行策略失衡导致的慢卡拖累问题；本案例虽然也在入口看到卡间计算/通信差异，但重点检查变长 SFT 数据流与 FSDP 梯度累积期间的通信，并演示如何联判已被计算掩盖的通信等待；
- 《[单卡 Top-Down 算子下发瓶颈分析](./Single_Card_Top_Down_Dispatch_Analysis.md)》与《[基于 Linux Kernel ftrace 的 Host Bound 问题分析](./Host_Bound_Analysis_with_Linux_Kernel_Trace.md)》聚焦 Device 空闲（Free Time）占比偏高时的 Host 侧下发与系统调度根因；
- 《[基于 MindStudio Insight 分析 Cube-Vector 融合算子性能](./Operator_Fusion_Analysis.md)》聚焦单算子微架构与片上流水调优；本案例仅在系统级视角把 `torch_npu` 融合算子作为消除整网 Vector 碎片的一项工程手段，不展开算子内部微架构；
- 本案例聚焦双 Die 上的 PyTorch FSDP 微调。从概览中发现耗时差异后，结合通信记录、时间线和算子统计定位优化机会。

</details>

## 2. 分析方法论<a id="sec-2"></a>

先用训练日志记录输入量、单步耗时和吞吐，再从[概览视图](#sec-4-1)分解迭代耗时。若设备存在大段空闲，优先对齐 CPU 下发和设备执行时间，检查数据准备与任务下发间隔。本案例采样期间设备空闲仅占 0.8%~1.0%，因此重点排查以下两个方向。

| 概览中的线索 | 排查方向与依据 | 优化验证 |
| --- | --- | --- |
| 同一步中，计算耗时较短的 Rank 未重叠通信时间更长 | [4.2 Rank 间负载差异与梯度同步](#sec-4-2) · 核对链路带宽和通信次数，再结合时间线比较同一微步的输入形状 | [5.1 固定输入形状](#sec-5-1)，再[在 5.2 节对照通信策略](#sec-5-2) |
| Rank 0 的向量核累计耗时接近 `AI_CORE` | [4.3 向量计算热点与算子融合](#sec-4-3) · 按耗时和调用次数筛选算子，回到模型代码查找可融合的连续操作 | [5.3 验证 RMSNorm 和 RoPE 融合收益](#sec-5-3) |

用 Profiling 数据定位开销，用关闭 Profiler 的分组实验衡量收益。每步输入量变化时比较非 Padding 输入吞吐，输入负载相同时比较单步耗时。复采后核对通信次数与算子执行情况，并从无 Profiler 日志检查显存分配重试和短程 Loss，详见[第 6 节](#sec-6)。

## 3. 复现准备<a id="sec-3"></a>

> **基线无插桩实测基准（Step 3~7 稳态均值）**：单步耗时 **2,779.4 ms**（极差 **227.4 ms**），非 Padding 输入吞吐 **1,575.4 tokens/s**，Padding 占比 **42.5%**，峰值已分配 / 保留显存 **35.47 / 54.05 GiB**（`num_alloc_retries = 0`；全文显存统一按 `1024^3` 换算为二进制 GiB）。

### 3.1 验证软硬件环境

基于单张昇腾 A3 双 Die（2 Rank，`Ascend910_9362`，Driver 25.5.5 / CANN 9.1.0 / PyTorch 2.10.0 / `torch_npu` 2.10.0.post4 / Transformers 5.12.1）与 MindStudio Insight 桌面版 26.0.0 实测验证。

<details>
<summary>查看详情：完整验证软硬件环境规格</summary>

以下为实测环境。更换硬件、软件版本或数据集后，请重新测量绝对耗时与优化收益。

| 项目 | 版本 / 规格 |
| --- | --- |
| 硬件平台 | 单张昇腾 A3、双 Die（2 Rank，`Ascend910_9362`，Profiler `NPU_INFO` 系列名记为 `Ascend910B`，64 GiB HBM × 2，`npu-smi` 总量 `65,536 MiB`，`mem_get_info` 单 Die 可用约 61.3 GiB，片内 SIO 互联） |
| 宿主机规格 | ARM64，40 vCPU，240 GiB 内存 |
| 驱动 / CANN | Driver 25.5.5 / CANN 9.1.0 |
| 深度学习框架 | Python 3.12.9 / PyTorch 2.10.0 / torch_npu 2.10.0.post4 / Transformers 5.12.1（实际注意力后端 `sdpa`） |
| 模型与数据集 | `Qwen/Qwen2.5-7B-Instruct`（BF16）/ `AI-ModelScope/alpaca-gpt4-data-zh`（`./data/train.csv`） |
| 分析工具 | MindStudio Insight 桌面版 26.0.0 |

</details>

### 3.2 模型与数据集准备

模型选用 `Qwen/Qwen2.5-7B-Instruct`（BF16），数据集选用中文指令微调集 `AI-ModelScope/alpaca-gpt4-data-zh`（前 2,000 条样本的分词长度，均值 151.6 tokens，范围 18~482 tokens）。

<details>
<summary>查看详情：下载命令、SHA-256 校验值与样本长度统计</summary>

从 ModelScope 获取开源模型权重与中文指令微调数据集（本案例于 2026-12-02 拉取默认 `master` 分支，读取相对路径 `./data/train.csv`；如需严格锁定跨时间复现版本，建议下载时通过 `--revision <commit_or_tag>` 固定仓库版本）：

```bash
mkdir -p qwen25_case && cd qwen25_case
modelscope download --dataset AI-ModelScope/alpaca-gpt4-data-zh --local_dir ./data
modelscope download --model Qwen/Qwen2.5-7B-Instruct --local_dir ./model
```

关键文件 SHA-256 校验值：

- `./data/train.csv`：`8383d6dacfd4f03a99b29ecf0e18a21b13fc46e46acf57a7436d1562fb144a0d`
- `./model/config.json`：`7463bb0ea78315365e6c6b74de4e73bbcc8359dfb0c5a737584e077d42c0b03c`
- `./model/tokenizer.json`：`c0382117ea329cdf097041132f6d735924b697924d6f6fc3945713e96ce87539`

对前 2,000 条真实样本抽样分词统计（训练脚本默认加载前 4,000 条样本），单条样本长度呈典型长尾变长分布：**最短 18 tokens、P25 为 62 tokens、中位数 140 tokens、均值 151.6 tokens、P90 为 277 tokens、最长 482 tokens**。

</details>

### 3.3 采集基线性能数据<a id="sec-3-3"></a>

在已配置上述依赖、两个 Rank 可用的训练环境中，将[附录脚本](#appendix-script)保存到 `qwen25_case/train_qwen25_fsdp.py`，在 `qwen25_case` 目录下分别执行 8 步无插桩基线计时与 `Level1` + `PipeUtilization` 基线 Profiling 采集（导出 `Text` + `Db`）。

<details>
<summary>查看详情：Profiling 配置与基线执行命令</summary>

基线采用标准 PyTorch FSDP（`FULL_SHARD` + `Qwen2DecoderLayer` 自动包裹 + `gradient_checkpointing`，注意力后端 `sdpa`）、动态按 Batch Padding（`micro_batch_size=4`、`grad_accum=4`，全局 Batch 为 32）与原生 `AdamW`。Profiling 使用 `Level1` + `PipeUtilization`，同时导出 `Text` 与 `Db` 格式：

```python
exp_cfg = torch_npu.profiler._ExperimentalConfig(
    profiler_level=torch_npu.profiler.ProfilerLevel.Level1,
    aic_metrics=torch_npu.profiler.AiCMetrics.PipeUtilization,
    data_simplification=True,
    export_type=[torch_npu.profiler.ExportType.Text, torch_npu.profiler.ExportType.Db],
)
profiler = torch_npu.profiler.profile(
    activities=[
        torch_npu.profiler.ProfilerActivity.CPU,
        torch_npu.profiler.ProfilerActivity.NPU,
    ],
    schedule=torch_npu.profiler.schedule(wait=2, warmup=2, active=2, repeat=1),
    on_trace_ready=torch_npu.profiler.tensorboard_trace_handler("./profiling/baseline"),
    record_shapes=True,
    experimental_config=exp_cfg,
)
```

分别执行无插桩基线计时与基线 Profiling 采集：

```bash
# 1. 无 Profiler 基线计时（8 步），清除优化组的分配器设置
unset PYTORCH_NPU_ALLOC_CONF
torchrun --nproc_per_node=2 train_qwen25_fsdp.py --num-steps 8 --result-json results/G1_baseline.json

# 2. 采集基线 Profiling（wait=2, warmup=2, active=2，共 6 步）
torchrun --nproc_per_node=2 train_qwen25_fsdp.py \
  --num-steps 6 --profile-dir ./profiling/baseline \
  --prof-wait 2 --prof-warmup 2 --prof-active 2
```

G1 计时中，Step 3~7 的平均 Padding 占比为 **42.5%**。脚本按 0 起始编号记录步骤，先计算每步的 `1 - non_pad_tokens / padded_tokens`，再对这 5 步取平均。

</details>

### 3.4 导入 MindStudio Insight

将包含双 Rank 子目录的 `./profiling/baseline` 整体导入 MindStudio Insight，解析完成后即可在顶部导航栏切换 **时间线、内存、算子、概览、通信** 五个视图。

<details>
<summary>查看详情：集群数据导入步骤与并行策略配置说明</summary>

1. 启动 MindStudio Insight，点击“导入数据”并选择包含全部 Rank 子目录的父目录 `./profiling/baseline`（注意路径中不要包含 `#` 等特殊字符，以免集群分析组件路径校验失败）。
2. 解析完成后，顶部导航栏自动呈现 **时间线**、**内存**、**算子**、**概览** 与 **通信** 五个视图。
3. 若 **概览** 视图顶部提示“原始采集的数据中未包含并行策略配置参数，请手动配置”，可按本案例实际配置填写 `DP=2、TP=1、PP=1`（对应默认通信域 `default_group:(0, 1)`）；该提示仅涉及并行策略展示，不配置亦不影响下文基于默认通信域的各项定量分析。

</details>

## 4. 基线性能瓶颈定位<a id="sec-4"></a>

G1 关闭 Profiler 时，平均每步有 42.5% 的输入位置用于填充，稳态 5 步耗时极差为 227.4 ms。输入长度会随批次变化，单看这两个数字还无法判断时间花在了哪里。下面用另一次 G1 采集的 Step 4 和 Step 5 拆解耗时。

### 4.1 基于概览视图的迭代耗时分解与瓶颈初判<a id="sec-4-1"></a>

#### 目的

将单步耗时分解为计算、未重叠通信和设备空闲三部分，比较两个 Rank 的时间分布，再结合加速核统计确定排查方向。

#### 做法

<details>
<summary>查看详情：打开概览视图核查计算/通信占比与 <code>step_trace_time.csv</code> 逐步读数</summary>

1. 切换至 **概览（Summary）** 视图，依次观察顶部的“计算/通信概览”柱状图与折线、“专家建议”告警卡片，以及底部的“计算详情（Rank 0）”各加速核耗时分布。
2. 分别打开 `./profiling/baseline/<各 Rank 采集目录>/ASCEND_PROFILER_OUTPUT/step_trace_time.csv`，读取 Step 4 和 Step 5 的记录。采集目录中的 `profiler_info_0.json` 和 `profiler_info_1.json` 分别标识 Rank 0 和 Rank 1。本机的 `Device_id` 与 Rank 一一对应。
3. 将 `Stage`、`Computing`、`Communication`、`Communication(Not Overlapped)` 和 `Free` 各列的读数（μs）除以 1,000，换算为 ms。通信掩盖率按 `Overlapped / Communication` 计算。下文引用的 `communication.json`、`communication_matrix.json` 和 `kernel_details.csv` 均与该 CSV 在同一目录。

| Rank | Step | Step 总耗时（ms） | Computing（ms / 占比） | Communication 总耗时（ms） | Comm(Not Overlapped)（ms / 占比） | 通信掩盖率 | Free（ms / 占比） |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Rank 0 | Step 4 | 2,902.8 | 2,507.4（86.4%） | 1,250.4 | 372.0（12.8%） | 70.2% | 23.4（0.8%） |
| Rank 1 | Step 4 | 2,902.9 | 2,262.7（77.9%） | 1,834.6 | 612.9（21.1%） | 66.6% | 27.4（0.9%） |
| Rank 0 | Step 5 | 2,688.4 | 2,456.3（91.4%） | 1,199.4 | 206.4（7.7%） | 82.8% | 25.6（1.0%） |
| Rank 1 | Step 5 | 2,688.4 | 2,303.6（85.7%） | 1,392.0 | 359.7（13.4%） | 74.2% | 25.0（0.9%） |

</details>

#### 结论

设备空闲仅占 0.8%~1.0%，`Preparing` 约 1.9~2.0 ms。采样窗口内没有明显的长时间空闲，优先检查图 1 中的两项开销。

1. **Rank 间计算与通信耗时差异。** 图 1 选择全部采样步（`All`）。专家建议（②）显示，两个 Rank 在 Step 4 和 Step 5 的**累计**计算耗时相差 397.48 ms，累计未重叠通信相差 394.18 ms。再看上表的 **Step 4 单步**读数，两个 Rank 均用时约 2,903 ms，但 Rank 1 比 Rank 0 少用约 245 ms 计算，未重叠通信却多约 241 ms。[4.2 节](#sec-4-2) 结合通信事件和各微步输入排查这一差异。
2. **向量计算开销。** Rank 0 两步累计 `AI_VECTOR_CORE` 为 2,603.2 ms，接近 `AI_CORE` 的 2,752.2 ms（图 1 ③）。这一比例受模型和输入形状影响。[4.3 节](#sec-4-3) 结合算子耗时、调用次数和模型代码判断哪些操作适合融合。

**图 1**  基线概览视图（① Rank 1 的 Step 4 未重叠通信读数、② 两步累计耗时差、③ Vector 与 Cube 加速核时长对比）<a id="基线概览视图"></a>
![](./figures/LLM_FSDP_Training_Tuning/01_baseline_summary.png "基线概览视图")

### 4.2 Rank 间负载差异与 FSDP 梯度同步开销分析<a id="sec-4-2"></a>

#### 目的

先检查链路带宽和通信次数能否解释两个 Rank 的耗时差异，再对照各微步的输入负载，并分析梯度累积期间哪些同步可以推迟。

#### 做法

**第一步，核对同一步中两个 Rank 的通信。** Step 4 中，Rank 1 的通信总耗时比 Rank 0 多 584.28 ms，扣除与计算重叠的部分后，差值约为 241 ms。通信总耗时之差不能直接视为可节省的步耗时。

<details>
<summary>查看详情：核查“通信矩阵”链路带宽与“通信耗时分析”算子统计</summary>

1. 切换至 **通信（Communication）** 视图，先在 **通信矩阵** 页签查看双 Die 片内 `SIO` 链路传输带宽（对应 `communication_matrix.json` 观测值）。
2. 再切至 **通信耗时分析** 页签，选择迭代 ID `4`，查看通信算子缩略图、慢卡专家建议以及 `communication.json` 中的 `allGather` / `reduceScatter` 调用频次与耗时。

基线 `communication_matrix.json`（Rank 0 → Rank 1 片内 SIO 链路）实测带宽如下：

| 集合通信类型 | 链路方向 / 传输介质 | 采样 Step 4 平均带宽 | 采样 Step 5 平均带宽 | 单次峰值带宽（233.1 MB） |
| --- | --- | ---: | ---: | ---: |
| `allGather` | Rank 0 → Rank 1（`SIO`） | 132.51 GB/s | 133.51 GB/s | 160.53 GB/s（约 1.45 ms） |
| `reduceScatter` | Rank 0 → Rank 1（`SIO`） | 150.04 GB/s | 149.80 GB/s | 160.85 GB/s（约 1.45 ms） |

在 `communication.json` 中按 Step 和 Rank 分组，分别统计 `allGather` 和 `reduceScatter` 记录。对照 `step_trace_time.csv` 的 `Communication` 与 `Communication(Not Overlapped)` 两列。

| Step 4 | 通信总耗时 | 未重叠通信 | `allGather` | `reduceScatter` | `reduceScatter` 累计耗时 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Rank 0 | 1,250.36 ms | 372.0 ms | 228 次 | 116 次 | 567.7 ms |
| Rank 1 | 1,834.64 ms | 612.9 ms | 228 次 | 116 次 | 1,117.5 ms |

平均带宽取自 `communication_matrix.json` 的 `allgather-total` 和 `reduce-total`，单次峰值取自 `top1`。

图 1~4 来自 G1，图 5~8 来自 G6。原图每步含一次日志汇总 `allReduce`（图 2 ①），不计入 344 次 FSDP 集合通信。附录脚本在采集时已跳过该操作，详见 [6.1 节](#sec-6-1)。

</details>

两步同类通信的平均带宽接近，暂未看到明显的带宽突降。缺少独立链路基准，仍不能排除链路影响。两个 Rank 每步都执行 228 次 `allGather` 和 116 次 `reduceScatter`（图 2 ②），但 Step 4 中 `reduceScatter` 的累计耗时分别为 567.7 ms 和 1,117.5 ms。调用次数无法解释这一差异。结合图 2 ③ 的慢卡提示，下一步检查两个 Rank 是否可能因计算负载不同而先后到达同步点。

**图 2**  基线通信视图（① 最右端旧版日志 `allReduce` 细线、② 344 次 FSDP 集合通信及其构成、③ 慢卡专家告警）<a id="基线通信视图"></a>
![](./figures/LLM_FSDP_Training_Tuning/02_baseline_communication.png "基线通信视图")

**第二步，对照各微步的输入形状。**<a id="sec-4-4"></a> 图 3 中，同一 Step 内的 4 个微步宽度有差异。为判断同一微步内两个 Rank 的输入规模是否一致，将时间线与同次采集的 `kernel_details.csv` 对照。

<details>
<summary>查看详情：对齐两个 Rank 的输入形状和首次梯度同步事件，核对独立计时日志</summary>

1. 在时间线展开两个 Rank 的 `Overlap Analysis`，对齐 Step 4 的边界，查看 `Ascend Hardware` 和 `Communication` 泳道。用 `step_trace_time.csv` 核对每步计算和未重叠通信的时长。
2. 在两个 Rank 的 `kernel_details.csv` 中筛选 `Step Id = 4`、`Type = GatherV2`，选取首个输入形状为 `152064,3584` 的词嵌入操作。按 `Start Time(us)` 升序，读取 `Input Shapes` 中第二个张量的形状（微批大小 × 填充后序列长度）。

| Step 4 | 微步 1 | 微步 2 | 微步 3 | 微步 4 |
| --- | ---: | ---: | ---: | ---: |
| Rank 0 | 4 × 298 | 4 × 105 | 4 × 383 | 4 × 290 |
| Rank 1 | 4 × 163 | 4 × 283 | 4 × 215 | 4 × 263 |

**通信事件配对。** 在各 Rank 的 `communication.json` 中读取 `step4.collective`。以本 Rank 相邻两次词嵌入的开始时间为微步边界，最后一个微步截至 Step 4 结束。按 `Communication Time Info` 中的 `Start Timestamp(us)` 排列各微步内的 `reduceScatter`，每个微步各有 29 次。取第一次调用，在两个 Rank 间按完整事件名配对。

下表只比较每个微步的**首次** `reduceScatter`。将两端开始时间戳（μs）相减并取绝对值，再除以 1,000，得到开始时差（ms）。结束时间（ms）按 `Start Timestamp(us) / 1000 + Elapse Time(ms)` 计算，再取两端之差的绝对值。先用原始值计算时差，再四舍五入。

| Step 4 微步 | 较早开始的一方 | 开始时差（ms） | Rank 0 耗时（ms） | Rank 1 耗时（ms） | 结束时差（ms） |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | Rank 1 | 20.08 | 2.46 | 22.53 | 0.012 |
| 2 | Rank 0 | 25.36 | 27.78 | 2.41 | 0.011 |
| 3 | Rank 1 | 26.20 | 2.44 | 28.62 | 0.012 |
| 4 | Rank 1 | 7.00 | 2.43 | 9.41 | 0.011 |

**独立计时日志。** 若要区分真实输入和填充位置，查看 [3.3 节](#sec-3-3) 关闭 Profiler 后生成的日志，读取 `non_pad_tokens`、`padded_tokens` 和 `step_ms`。以下为另一次运行，步耗时取两个 Rank 的较大值。

| G1 计时步 | 非 Padding 输入 Token | 含 Padding 的总 Token | 填充 Token | 单步耗时（ms） |
| --- | ---: | ---: | ---: | ---: |
| Step 4 | 4,397 | 8,000 | 3,603 | 2,878.92 |
| Step 5 | 4,330 | 7,360 | 3,030 | 2,651.48 |

两步非填充输入只差 67 个 Token，填充后却相差 640 个位置。这里的计时只在本表内比较，不与图 3 的采集耗时相减。

</details>

Step 4 的第一个微步中，Rank 1 的输入序列更短（163 对 298），其首次 `reduceScatter` 比 Rank 0 提前 20.08 ms 开始。第二个微步中，输入更短的一方变为 Rank 0（105 对 283），这次 Rank 0 提前 25.36 ms 开始通信。四个微步中，两端对应事件的结束时间均仅相差约 0.01 ms。

**图 3**  G1 基线时间线（① Step 4 与 Step 5 的边界，②③ 两个 Rank 的未重叠通信）<a id="基线时间线视图"></a>
![](./figures/LLM_FSDP_Training_Tuning/04_baseline_timeline.png "基线时间线视图")

**第三步，核对梯度累积期间的同步频次。** 28 层 Decoder 和根模块共 29 个 FSDP 单元，每个微步反向传播时各执行一次 `reduceScatter`。每步累积 4 个微步，正好对应每个 Rank 的 `29 × 4 = 116` 次调用。每步只更新一次参数，可以尝试延迟前三个微步的梯度同步。

#### 结论

- **输入负载差异可能引起同步等待。** Step 4 的四个微步中，输入更短的一方均更早进入首次 `reduceScatter`，且该次通信耗时更长。这支持部分通信时间包含同步等待的判断。按图 3 读数，Rank 0 的两步耗时相差 214.4 ms，未重叠通信从 372.0 ms 降至 206.4 ms。仅凭首次通信事件无法量化 Padding 对整步耗时的影响。[5.1 节](#sec-5-1) 用定长打包固定输入形状，再比较吞吐与步耗时波动。
- **两个 Rank 均有减少梯度同步的空间。** 若仅在最后一个微步同步，每个 Rank 每步预计保留 29 次 `reduceScatter`。这是两个 Rank 共有的开销，无法单独解释 Rank 间的耗时差异。[5.2 节](#sec-5-2) 在相同打包负载下检验延迟同步和前向预取的合计收益。

### 4.3 向量计算热点定位与算子融合分析<a id="sec-4-3"></a>

#### 目的

针对图 1 中 Rank 0 的向量计算开销，先从算子统计中筛选高频操作，再结合模型代码检查这些操作能否合并执行。

#### 做法

<details>
<summary>查看详情：配置算子视图 Top 15 筛选并回溯 <code>modeling_qwen2.py</code> 源码</summary>

1. 在 **算子（Operator）** 视图选择 Rank 0，按“计算算子类型”分组，筛选“前 15”，按“总耗时(μs)”降序查看两个采样步的累计耗时和调用次数。
2. 用同一 Rank 的 `kernel_details.csv` 复算图 4 的 Top 15 时，先排除 `COMMUNICATION` 和 `AI_CPU`，按 `Type` 与 `Accelerator Core` 组合汇总 `Duration(us)`，再取总耗时最高的 15 行。向量核占这 15 行总耗时的 42.94%。同一算子可占多行，例如 `MatMulV3` 同时出现在 `AI_CORE` 和 `MIX_AIC` 上。全量统计只排除 `COMMUNICATION`，向量核占全部非通信计算核累计耗时的 45.05%。按 `SUM(aic_mac_time) / SUM(aicore_time)` 计算，Cube MAC 利用率为 57.94%。
3. 两步共执行 46,186 个硬件 Kernel，其中 35,078 个在向量核上执行。按算子类型统计，`Mul` 有 9,064 次、`Add` 有 5,142 次、`Cast` 有 4,130 次，`Cast` 累计用时 189.8 ms。回到 Transformers 的 `modeling_qwen2.py`，查找这些操作连续出现的位置。
   - `Qwen2RMSNorm.forward` 包含类型转换、平方、求均值、加法、平方根倒数和乘法等操作。
   - `apply_rotary_pos_emb` 通过 `rotate_half` 切片、取反并拼接张量，再执行乘法和加法。

</details>

#### 结论

Rank 0 两步中，向量核占全部非通信计算核累计耗时的 **45.05%**。结合图 4 中高频的乘法、加法和类型转换，选取 RMSNorm 的归一化计算和 RoPE 的旋转位置编码进行融合实验。多个模块都会调用这些算子，无法从类型汇总直接算出这两处各自的开销。[5.3 节](#sec-5-3) 先核对融合算子是否执行，再用 G4b 与 G6 的同负载计时验证两项替换的合计收益。

**图 4**  G1 基线算子统计（① Top 15 中 `MatMulV3` 的 `AI_CORE` 单行占比，② 向量核占比，③ 高频算子详情）<a id="基线算子视图"></a>
![](./figures/LLM_FSDP_Training_Tuning/03_baseline_operator.png "基线算子视图")

## 5. 系统级优化方案与效果验证<a id="sec-5"></a>

根据 [4.2 节](#sec-4-2) 的排查结果，先固定输入形状（G4），再在相同负载下调整梯度同步和参数预取（G4b）。最后保持数据与通信配置不变，验证 [4.3 节](#sec-4-3) 选出的两项算子融合（G6）。各项收益取自关闭 Profiler 的分组计时，G1 和 G6 的采集结果用于核对整体变化。

### 5.1 优化一：用 Sequence Packing 固定输入形状，减少填充开销<a id="sec-5-1"></a>

#### 思路

G1 的两个 Rank 各自按微批中最长的样本补齐，平均有 42.5% 的输入位置用于填充。即使每个微批的样本数相同，填充后的序列长度也可能不同。G4 将带 EOS 的样本顺序拼接，按 2,048 个 Token 切块。虽然每个 Rank 的微批量从 4 降至 2，但每个块可容纳多条短样本。每个微步的输入形状固定为 `[2, 2048]`，每步的非填充输入量为 **2 个 Rank × 4 个微步 × 2 个块 × 2,048 个 Token = 32,768 个非 Padding 输入 Token**。

G4 同时设置 `num_workers=4`、`pin_memory=True`、`non_blocking=True` 和 `PYTORCH_NPU_ALLOC_CONF=expandable_segments:True`，暂不启用后文的通信优化与融合算子。

#### 做法

<details>
<summary>查看详情：<code>PackedSFTDataset</code> 核心代码与生产环境注意力隔离说明</summary>

```python
class PackedSFTDataset(Dataset):
    def __init__(self, samples, pack_len: int):
        self.chunks = []
        buf_ids, buf_labels = [], []
        for s in samples:
            buf_ids.extend(s["input_ids"])
            buf_labels.extend(s["labels"])
            while len(buf_ids) >= pack_len:
                chunk_labels = buf_labels[:pack_len]
                if not all(x == -100 for x in chunk_labels):
                    self.chunks.append({
                        "input_ids": buf_ids[:pack_len],
                        "labels": chunk_labels,
                    })
                buf_ids = buf_ids[pack_len:]
                buf_labels = buf_labels[pack_len:]
```

> **简化实现与生产环境提示**：上述 `PackedSFTDataset` 为聚焦系统性能调优复现的简化实现，直接将多条样本顺序拼接并传入全 `1` 的二维 `attention_mask`，未做跨样本注意力隔离与 `position_ids` 重置，硬切分也可能将单条样本截断至相邻 chunk。在真实 SFT 生产训练中，请务必配合样本边界注意力隔离（如 4D block-diagonal mask 或 FlashAttention varlen `cu_seqlens`）及 `position_ids` 按样本边界重置，避免跨样本注意力串扰影响微调效果。

</details>

#### 优化效果

G4 的 Padding 占比降至 0%，稳态 5 步耗时极差从 227.4 ms 降至 9.1 ms。按 [4.2 节](#sec-4-4) 的方法复查 G6 的 Step 5 和 Step 6，两个 Rank 在每个微步的输入形状均为 `[2, 2048]`。

**为什么单步耗时变长，吞吐却提高了？** 从 G1 到 G4，每步处理的非 Padding 输入增至原来的 **7.49 倍**，平均单步耗时从 2,779.4 ms 增至 6,461.8 ms（**2.32 倍**）。每步处理的输入量增长更快，因此每秒处理的非 Padding 输入增至原来的 **3.22 倍**。

下表统一采用关闭 Profiler 的 Step 3~7。每步吞吐用两个 Rank 的非 Padding 输入 Token 总数除以较慢 Rank 的步耗时（秒），再对 5 步吞吐取平均。每千 Token 耗时按 `1,000,000 ÷ 平均吞吐（tokens/s）` 折算，单位为 ms。

| 指标 | G1 动态 Padding 基线 | G4 数据流与分配器配置 | G6 叠加通信与算子优化 |
| --- | ---: | ---: | ---: |
| 平均每步非 Padding 输入 Token | 4,377 | 32,768 | 32,768 |
| Padding 占比 | 42.5% | 0.0% | 0.0% |
| 平均单步耗时（ms） | 2,779.4 | **6,461.8** | **5,786.1** |
| 单步耗时极差（ms） | 227.4 | 9.1 | 0.6 |
| 非 Padding 输入吞吐（tokens/s） | 1,575.4 | **5,071.1** | **5,663.2** |
| 每千个非 Padding 输入 Token 折算耗时（ms） | 634.8 | **197.2** | **176.6** |

- **比较输入处理效率（G1 → G4）**：每千个非 Padding 输入 Token 的折算耗时从 634.8 ms 降至 197.2 ms。该收益包含打包、微批量、数据加载和分配器设置的共同影响，无法单独量化 Packing 的贡献。
- **比较相同打包负载下的步耗时（G4 → G6）**：每步都处理 32,768 个 Token。增加通信优化和融合算子后，每步节省 **675.7 ms（耗时下降 10.5%，吞吐提高 11.7%）**。分项对照见 [5.2 通信优化](#sec-5-2) 和 [5.3 算子融合](#sec-5-3)。

> **适用范围**：非 Padding 输入包含提示词和回答。简化打包改变了样本边界与注意力范围，G1 → G6 的 **3.59×** 仅表示输入吞吐倍率，不能据此推算训练达到相同精度所需的时间。

#### 如何对照图 3 和图 5

**图 5 展示的是 G6 全链路优化结果，包含后续两项优化。** 图 3 与图 5 的横轴分别覆盖 7.8 s 和 15.9 s，请按 Step 边界读取时长，避免直接比较截图中的条带宽度。

| Profiling 时间线（Rank 0） | 第一个采样步 | 第二个采样步 | 两步耗时差（按图示读数） |
| --- | ---: | ---: | ---: |
| 图 3 · G1 动态 Padding 基线 | Step 4（2,902.8 ms） | Step 5（2,688.4 ms） | 214.4 ms |
| 图 5 · G6 全链路优化 | Step 5（5,808.0 ms） | Step 6（5,801.9 ms） | 6.1 ms |

G6 的单步更长，但这两个采样步的耗时更接近，步内的微步间隔也更均匀。两步时间线只用于观察执行节奏和通信重叠情况。评价优化一的收益，请对照本节“优化效果”表中的 **G1 与 G4** 两列。

**图 5**  G6 全链路优化时间线（① Rank 0 的 Step 5 和 Step 6，② 两个 Rank 的未重叠通信占比为 1.0%~1.4%）<a id="优化后时间线视图"></a>
![](./figures/LLM_FSDP_Training_Tuning/08_optimized_timeline.png "G6 全链路优化时间线视图")

### 5.2 优化二：延迟 FSDP 梯度同步并开启前向预取<a id="sec-5-2"></a>

#### 思路

[4.2 节](#sec-4-2) 发现每步的 4 个微步都会同步梯度。G4b 沿用 G4 的输入和分配器配置，减少梯度同步次数，同时尝试让参数收集与计算重叠。

1. 梯度累积的前 3 个微步用 `model.no_sync()` 包住前向与反向，最后一次反向再同步梯度。每个 Rank 由每步同步 4 轮改为同步 1 轮。
2. 开启 `--fsdp-prefetch`，让下一层参数的 `allGather` 有机会与当前层计算重叠。脚本还显式设置 `backward_prefetch=BACKWARD_PRE`，与 [PyTorch 2.10 FSDP 的默认值](https://docs.pytorch.org/docs/2.10/fsdp.html)相同，因此在本版本中实际改变的是 `forward_prefetch`。

#### 做法

<details>
<summary>查看详情：FSDP 预取配置与 <code>model.no_sync()</code> 梯度累积代码</summary>

```python
model = FSDP(
    model,
    auto_wrap_policy=auto_wrap_policy,
    sharding_strategy=ShardingStrategy.FULL_SHARD,
    backward_prefetch=BackwardPrefetch.BACKWARD_PRE,
    forward_prefetch=True,
    device_id=local_rank,
)

for micro in range(grad_accum):
    sync_ctx = model.no_sync() if micro < grad_accum - 1 else contextlib.nullcontext()
    with sync_ctx:
        loss = model(**batch).loss / grad_accum
        loss.backward()
    step_loss += float(loss.detach().item())
```

运行时沿用 G4 的 `PYTORCH_NPU_ALLOC_CONF=expandable_segments:True`。该设置在 G4、G4b、G6a 和 G6 中保持不变。

</details>

#### 优化效果

**同负载计时（无 Profiler，32,768 tokens/step）**。G4 → G4b 加入 `no_sync()` 和前向预取，每步由 6,461.8 ms 降至 6,261.4 ms，节省 **200.4 ms（3.1%）**，吞吐由 5,071.1 升至 5,233.3 tokens/s。

**前向预取单独对照**。保留 `no_sync()` 和融合算子，G6a → G6 仅改变前向预取。单步均值从 5,813.1 ms 降至 5,786.1 ms，按表中读数约少 27 ms（约 0.46%）。这是另一组对照，不能再加到 200.4 ms 上。差异较小，若据此决定是否长期启用预取，建议多轮交替复测。

**全链路采集（图 1、2 与图 6、7）**。G6 每个 Rank 每步的 `reduceScatter` 降至 29 次，与 [4.2 节](#sec-4-2) 的预计一致。`allGather` 仍为 228 次。以下对比包含数据流、通信和算子三项变化。两个 Rank 各取两步，通信掩盖率按 `Overlapped / Communication` 计算，未重叠通信占比按 `Communication(Not Overlapped) / Stage` 计算。

| 关键指标 | G1 基线采集 | G6 全链路采集 | 变化 |
| --- | ---: | ---: | ---: |
| 每 Rank 每步 `allGather` 频次 | 228 次 | 228 次 | 不变 |
| 单 Step `reduceScatter` 频次（图 2 vs 图 7） | 116 次 | **29 次** | **-75.0%** |
| Rank 0 / Rank 1 单步通信总耗时（Step 4 vs Step 5） | 1,250.36 / 1,834.64 ms | **636.94 / 1,299.64 ms** | **-49.1% / -29.2%** |
| 未重叠通信占比（两步采样范围，图 1 vs 图 6） | 7.7%~21.1%（206.4~612.9 ms） | **1.0%~1.4%（59.0~83.5 ms）** | **压缩至约 1%** |
| 通信掩盖率 / 双卡计算占比（图 1 vs 图 6） | 66.6%~82.8% / 77.9%~91.4% | **90.4%~93.8% / 98.2%~98.8%** | 图 6 概览未再提示该项失衡 |

**为什么图 6 的累计耗时更长？** 图 1 和图 6 均选择全部采样步（`All`），每根柱子表示一个 Rank 的两步累计时间。以 Rank 0 为例，G1 两步合计约 5.59 s，G6 约 11.61 s，左侧时间轴上限也从 6 s 变为 12 s。G6 每步处理的非 Padding 输入约为 G1 的 7.49 倍（按 [5.1 节](#sec-5-1) 无 Profiler 五步均值计算），计算详情中的 `AI_CORE` 累计耗时也从 2.75 s 增至 8.28 s。判断通信是否拖慢训练时，请对照上表的未重叠通信占比和计算占比。比较相同负载下的步耗时，请看 G4 与 G6。

**图 6**  G6 概览视图（① 未重叠通信占比降低、② 概览未再提示该项失衡、③ Rank 0 计算核耗时分布）<a id="优化后概览视图"></a>
![](./figures/LLM_FSDP_Training_Tuning/05_optimized_summary.png "优化后概览视图")

图 6 的概览告警与图 7 的通信慢卡提示关注不同指标。通信视图仍会列出可能的慢卡，需要核实等待对步耗时的实际影响。图 7 标注 **②** 与图 2 一样，来自旧版采集的日志汇总 `allReduce`。

**图 7**  G6 通信视图（① 4 段间隔接近的 micro-step 周期、② 旧版日志 `allReduce` 细线、③ 待核实的慢卡提示）<a id="优化后通信视图"></a>
![](./figures/LLM_FSDP_Training_Tuning/06_optimized_communication.png "优化后通信视图")

<details>
<summary>查看详情：图 7 中通信时间更长的 Rank 为什么被标为最快卡？</summary>

图 7 展示 G6 的 Step 5。工具将 Rank 1 标为“最快卡”，将 Rank 0 列入“可能的慢卡列表”。Rank 1 的通信总耗时为 **1,299.64 ms**，比 Rank 0 的 **636.94 ms** 多 **662.70 ms**。为什么通信更久的 Rank 可能更早完成计算？

结合 `communication.json` 与 `step_trace_time.csv` 交叉核验：

- Step 5 的 Computing 为 Rank 0 的 5,733.8 ms 和 Rank 1 的 5,705.4 ms，相差 28.4 ms。Rank 1 可能更早到达部分集合通信同步点，等待时间也会计入通信。
- Rank 1 的通信时间中，1,217.3 ms 与计算重叠，占其通信时间的 **93.7%**。剩余 **82.3 ms** 占整步 5,808.0 ms 的 **1.4%**。Rank 0 的未重叠通信为 59.2 ms，约占整步的 1.0%。
- 两个 Rank 在该步的总时长均约 5,808 ms。这里的 662.70 ms 是通信总耗时之差，不能直接当作可节省的步耗时。

建议在更多连续 Step 中核对同一 Rank 的计算时长、未重叠通信和同步点前后的时间线，再判断是否存在持续的负载不均。

</details>

### 5.3 优化三：替换为昇腾 NPU 融合算子减少小算子调用<a id="sec-5-3"></a>

#### 思路

针对 [4.3 节](#sec-4-3) 定位的两段连续计算，将 `Qwen2RMSNorm` 和 `apply_rotary_pos_emb` 分别替换为 `torch_npu.npu_rms_norm` 与 `torch_npu.npu_rotary_mul`。先通过算子列表确认融合算子已执行，再用同负载计时检验两项替换的合计效果。

#### 做法

<details>
<summary>查看详情：融合算子替换代码与短程 Loss 检查</summary>

```python
from transformers.models.qwen2 import modeling_qwen2

def npu_rmsnorm_forward(self, hidden_states: torch.Tensor) -> torch.Tensor:
    return torch_npu.npu_rms_norm(hidden_states, self.weight, epsilon=self.variance_epsilon)[0]

def npu_apply_rotary_pos_emb(q, k, cos, sin, unsqueeze_dim=1):
    cos = cos.unsqueeze(unsqueeze_dim)
    sin = sin.unsqueeze(unsqueeze_dim)
    return torch_npu.npu_rotary_mul(q, cos, sin), torch_npu.npu_rotary_mul(k, cos, sin)

modeling_qwen2.Qwen2RMSNorm.forward = npu_rmsnorm_forward
modeling_qwen2.apply_rotary_pos_emb = npu_apply_rotary_pos_emb
```

> **数值检查**：所有组均使用 `torch.optim.AdamW`。固定 `seed=42`，按日志中的四位小数逐步对比跨 Rank 平均 Loss。G1 与 G2 的 8 步最大绝对差为 0.0009，G4 与 G6 为 0.0006。脚本先对每个 Rank 的 4 个微步 Loss 等权平均，再对 Rank 等权平均，未按全局参与监督的 Token 数加权。这个检查只反映短程数值差异，未验证长期收敛或独立验证集精度。

</details>

#### 优化效果

- **同负载对照**：在 Pack 2048 和通信优化基础上增加两项融合（G4b → G6），每步由 6,261.4 ms 降至 5,786.1 ms，减少 **475.3 ms（7.6%）**，吞吐由 5,233.3 升至 5,663.2 tokens/s。在动态 Padding 基线上单开融合（G1 → G2），平均每步减少 114.1 ms，峰值保留显存减少 1.60 GiB。
- **全链路采集**：图 4 和图 8 展示 Rank 0 连续两步的算子构成。两组的输入量与序列长度也发生了变化，不能将下表所有差异都归于融合算子。

| Rank 0 两步汇总（图 4 与图 8） | G1 基线采集 | G6 全链路采集 | 变化 |
| --- | ---: | ---: | ---: |
| 通信核累计耗时占全部硬件 Kernel 耗时 | 29.8% | 8.9% | -20.9 pp |
| `MatMulV3` 占 Top 15（仅 `AI_CORE` 行）/ 占全量非通信计算耗时（含 `MIX_AIC`） | 31.37% / 29.25% | **66.41% / 64.67%** | **+35.04 / +35.42 pp** |
| `AI_CORE` + `MIX_AIC` 占 Top 15 / 全量非通信计算耗时 | 57.06% / 51.43% | **78.34% / 74.05%** | **+21.28 / +22.62 pp** |
| `AI_VECTOR_CORE` 占 Top 15 / 全量非通信计算耗时 | 42.94% / 45.05% | **21.08% / 23.94%** | **-21.86 / -21.11 pp** |
| Cube 单元 `SUM(aic_mac_time) / SUM(aicore_time)` | 57.94%（1,640.9 / 2,832.2 ms） | **73.95%（6,700.6 / 9,060.8 ms）** | **+16.01 pp** |
| 全部硬件 Kernel 总数 / `AI_VECTOR_CORE` 核数 | 46,186 / 35,078（75.9%） | **21,870 / 12,030（55.0%）** | **-52.6% / -65.7%** |
| `Mul` / `Add` / `ConcatD` 调用次数 | 9,064 / 5,142 / 1,136 | **920 / 1,974 / 240** | **-89.8% / -61.6% / -78.9%** |
| `Cast` 调用次数与耗时 | 4,130 次（189.8 ms） | **1,864 次（53.5 ms）** | **耗时 -71.8%** |
| 新增融合算子 `RmsNorm(+Grad)` / `RotaryPositionEmbedding(+Grad)` | 0 次 | **1,360 次（171.5 ms） / 1,344 次（79.6 ms）** | 替代原生拆碎算子 |

**为什么向量核占比下降，耗时反而增加？** Rank 0 两步的 `AI_VECTOR_CORE` 累计耗时从 2,603.2 ms 增至 3,058.9 ms，全部非通信计算核累计耗时从 5,777.9 ms 增至 12,775.3 ms。分母增长更快，向量核占比因此从 45.05% 降至 23.94%。图中 `AI_CORE` 上的 `MatMulV3` 单次均耗时也从 605.3 μs 增至 1,877.1 μs。输入形状已改变，单次算子变慢与单位时间处理更多 Token 可以同时出现。

> **统计范围**：图 4 和图 8 的 Top 15 均含两行 `MatMulV3`。表中 31.37% 和 66.41% 对应图中标注的 `AI_CORE` 单行。若将 `MIX_AIC` 行也计入分子，两行合计占各自 Top 15 耗时的 **32.45% 和 68.42%**。全量占比 29.25% 和 64.67% 均合并这两种核，分母为 `kernel_details.csv` 中 `Accelerator Core != COMMUNICATION` 的全部 `Duration(us)` 之和。
>
> 通信核占比和硬件 Kernel 数包含通信核。不同流的核可能重叠执行，累计耗时可以超过墙钟时间。pp 表示百分点。

**图 8**  G6 算子视图（① Top 15 中 `MatMulV3` 的 `AI_CORE` 单行占比，② Top 15 内的向量核占比，③ `AI_CORE` 上 `MatMulV3` 的单次均耗时）<a id="优化后算子视图"></a>
![](./figures/LLM_FSDP_Training_Tuning/07_optimized_operator.png "优化后算子视图")

### 5.4 工程反例：保留显存升高时检查分配器重试<a id="sec-5-4"></a>

本机两组实验的峰值保留显存都超过 60 GiB，同时出现分配重试与步耗时上升。`num_alloc_retries` 可以提示显存压力，但不能单独证明重试解释了全部耗时增量。60 GiB 也不是其他设备的通用阈值。

#### 详细实测与复现

<details>
<summary>查看详情：两项显存分配器重试反降陷阱的真机实测数据、分析与复现命令</summary>

下表的耗时和吞吐取 Step 3~7 均值。脚本在训练前重置显存峰值，训练结束时读取峰值已分配显存、峰值保留显存和 `num_alloc_retries`，三项分别取两个 Rank 中的最大值。重试次数为进程累计计数，不是每步均值或两 Rank 之和。

| 避坑实验 | 对比基准 | 稳态平均耗时（ms） | 非 Padding 吞吐（tokens/s） | 峰值已分配 / 保留显存（GiB） | `num_alloc_retries` | 劣化幅度 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 避坑一：动态输入下的 `SHARD_GRAD_OP` 组合 | G1 基线（2,779.4 ms） | **18,264.3** | 246.6 | 54.17 / **60.38** | **24 次** | **耗时为 6.6 倍** |
| 避坑二：G6 取消微步 `.item()` 同步 | G6 全链路（5,786.1 ms） | **18,605.1** | 1,807.2 | 45.71 / **60.44** | **12 次** | **耗时为 3.2 倍** |

1. **分片策略与其他开关同时变化**。相对 G1，该实验同时启用 `SHARD_GRAD_OP`、`no_sync()`、预取和可扩展显存段。峰值保留显存从 54.05 GiB 升到 60.38 GiB，步耗时增至 18,264.3 ms。该对照能说明这组配置在本机的表现，无法单独量化分片策略的影响。
2. **区分两类同步**。`no_sync()` 推迟跨 Rank 梯度同步，`loss.detach().item()` 则让主机等待设备返回标量。保留 G6 的 `no_sync()`，用 `--no-micro-step-sync` 改为在设备端累加 Loss，峰值已分配显存仍为 45.71 GiB，但峰值保留显存由 58.93 GiB 升至 60.44 GiB，重试计数由 0 升至 12。基于这组结果，G6 保留了微步末尾的 `.item()`。要确认具体的缓冲区回收机制，还需进一步分析内存轨迹。

复现命令（使用文末同一脚本）：

```bash
# 反例一：动态输入下同时调整分片、同步、预取和分配器
PYTORCH_NPU_ALLOC_CONF=expandable_segments:True \
torchrun --nproc_per_node=2 train_qwen25_fsdp.py \
  --num-steps 8 --sharding-strategy shard_grad_op --use-no-sync --fsdp-prefetch --result-json results/shard_combo.json

# 反例二：在 G6 基础上增加 --no-micro-step-sync，观察分配重试计数
PYTORCH_NPU_ALLOC_CONF=expandable_segments:True \
torchrun --nproc_per_node=2 train_qwen25_fsdp.py \
  --num-steps 8 --pack-seq-len 2048 --micro-batch-size 2 --grad-accum 4 \
  --num-workers 4 --pin-memory --non-blocking \
  --use-no-sync --fsdp-prefetch --use-npu-fused-ops --no-micro-step-sync --result-json results/no_micro_step_sync.json
```

</details>

## 6. 总结<a id="sec-6"></a>

### 6.1 端到端优化效果总览<a id="sec-6-1"></a>

图 9 左侧比较非 Padding 输入吞吐，右侧比较相同打包负载下的步耗时。主对照为 G4 → G4b → G6，G6a → G6 单独检验前向预取，约 27 ms 的差异不重复计入总收益。下表中计时、Loss 和显存取自无 Profiler 实验，通信和算子指标取自 G1、G6 的采集记录。G4 未单独展示 Profiling 数据，表中以“—”标出。

**图 9**  逐层优化吞吐演进与严格同负载单步耗时拆解对比图<a id="逐层优化效果对比图"></a>
![](./figures/LLM_FSDP_Training_Tuning/09_ablation_comparison.png "逐层优化效果对比图")

| 维度 / 核心指标 | Baseline（G1） | 同负载对照（G4） | 全链路优化（G6） | 核心变化 |
| --- | ---: | ---: | ---: | --- |
| 平均每步非 Padding 输入 Token（无 Profiler，Step 3~7） | 4,377 | 32,768 | **32,768** | G4 和 G6 均为 G1 的 **7.49 倍** |
| 非 Padding 输入吞吐（无 Profiler，Step 3~7） | 1,575.4 tokens/s | 5,071.1 tokens/s | **5,663.2 tokens/s** | 端到端 **3.59×**；同负载 **+11.7%** |
| 每千个非 Padding 输入 Token 折算耗时（ms） | 634.8 | 197.2 | **176.6** | 按平均吞吐折算，见 [5.1 节](#sec-5-1) |
| 稳态单步耗时 / 极差（无 Profiler，Step 3~7） | 2,779.4 / 227.4 ms | 6,461.8 / 9.1 ms | **5,786.1 / 0.6 ms** | 同负载 **-10.5%**；极差 **< 0.02%** |
| Padding 占比 | 42.5% | 0.0% | **0.0%** | 彻底消除 `<pad>` 浪费 |
| 计算占比 / 未重叠通信占比（概览两步范围） | 77.9%~91.4% / 7.7%~21.1% | — | **98.2%~98.8% / 1.0%~1.4%** | 通信掩盖率升至 **90.4%~93.8%** |
| 单 Step `reduceScatter` 频次 | 116 次 | — | **29 次** | **-75.0%** |
| Cube MAC 利用率 / 总硬件 Kernel 数 | 57.94% / 46,186 | — | **73.95% / 21,870** | **+16.01 pp** / Kernel **-52.6%** |
| 峰值已分配 / 保留显存（分配重试） | 35.47 / 54.05 GiB（0） | 38.67 / 47.00 GiB（0） | **45.71 / 58.93 GiB（0）** | 无显存分配重试 |
| 跨 Rank 平均 Loss（Step 0 → 7） | 1.6289 → 1.4173 | 1.4790 → 1.3476 | **1.4787 → 1.3477** | G4 与 G6 逐步最大绝对差 **0.0006** |

如需核对全部 8 组消融实验（G1~G6 含 G4b 与 `forward_prefetch` 单开关 G6a）的完整指标与逐行参数矩阵，可展开下表：

<details>
<summary>查看详情：完整逐层消融数据表（G1~G6）、参数矩阵与口径说明</summary>

各组关闭 Profiler 运行 8 步，耗时和吞吐统一取 **Step 3~7 的 5 个逐步值的算术平均**。脚本在计时前同步起点，步末等待 NPU 完成后停止计时，再跨 Rank 汇总耗时最大值、Loss 均值和输入 Token 总数。显存峰值和分配重试计数按 [5.4 节](#sec-5-4) 统计。表间毫秒差按展示值相减，受舍入影响，直接用原始均值作差可能相差 0.1 ms。

| 组别 | 实验配置 | 每步非 Padding 输入 Token | Padding 占比 | 稳态平均耗时（Step 3~7，ms） | 非 Padding 输入吞吐（tokens/s） | 峰值已分配 / 保留显存（GiB） | 分配重试次数 | 吞吐倍率 |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| G1 | Baseline（原生 HF + 动态 Padding + FSDP 默认） | 4,377 | 42.5% | 2,779.4 | **1,575.4** | 35.47 / 54.05 | 0 | 1.00× |
| G2 | + 昇腾融合算子（`npu_rms_norm` + `npu_rotary_mul`） | 4,377 | 42.5% | 2,665.3 | 1,643.3 | 35.47 / 52.45 | 0 | 1.04× |
| G3 | + FSDP `no_sync()` + 前向 Prefetch + `expandable_segments` | 4,377 | 42.5% | 2,404.2 | 1,820.1 | 42.45 / 57.57 | 0 | 1.16× |
| G4 | Packing 2048 + 数据加载及显存分配器配置（未开通信与融合优化） | 32,768 | 0.0% | 6,461.8 | 5,071.1 | 38.67 / 47.00 | 0 | 3.22× |
| G4b | G4 + FSDP `no_sync()` + 前向 Prefetch（未开融合算子） | 32,768 | 0.0% | 6,261.4 | 5,233.3 | 45.76 / 59.01 | 0 | 3.32× |
| G5 | 全链路优化（Pack 1024 + 通信优化 + 融合算子） | 16,384 | 0.0% | 3,380.4 | 4,846.7 | 41.82 / 57.99 | 0 | 3.08× |
| G6a | Pack 2048 + `no_sync()` + 融合算子（关前向 Prefetch 单开关对照） | 32,768 | 0.0% | 5,813.1 | 5,637.0 | 45.71 / 58.93 | 0 | 3.58× |
| **G6** | **全链路优化（Pack 2048 + 通信优化 + 融合算子）** | **32,768** | **0.0%** | **5,786.1** | **5,663.2** | **45.71 / 58.93** | **0** | **3.59×** |

各消融组对应的实测参数矩阵（共享 `--num-steps 8 --grad-accum 4 --seed 42 --lr 2e-5`；`torchrun --nproc_per_node=2 train_qwen25_fsdp.py` 启动）：

| 组别 | `micro_batch_size` | `pack_seq_len` | DataLoader（`num_workers` / `pin` / `non_blocking`） | `PYTORCH_NPU_ALLOC_CONF` | `--use-no-sync` / `--fsdp-prefetch` | `--use-npu-fused-ops` |
| --- | ---: | ---: | --- | --- | --- | --- |
| G1 | 4 | 0（动态 Padding） | `0` / 否 / 否 | 未设置 | 否 / 否 | 否 |
| G2 | 4 | 0（动态 Padding） | `0` / 否 / 否 | 未设置 | 否 / 否 | 是 |
| G3 | 4 | 0（动态 Padding） | `0` / 否 / 否 | `expandable_segments:True` | 是 / 是 | 是 |
| G4 | 2 | 2048 | `4` / 是 / 是 | `expandable_segments:True` | 否 / 否 | 否 |
| G4b | 2 | 2048 | `4` / 是 / 是 | `expandable_segments:True` | 是 / 是 | 否 |
| G5 | 2 | 1024 | `4` / 是 / 是 | `expandable_segments:True` | 是 / 是 | 是 |
| G6a | 2 | 2048 | `4` / 是 / 是 | `expandable_segments:True` | 是 / 否 | 是 |
| G6 | 2 | 2048 | `4` / 是 / 是 | `expandable_segments:True` | 是 / 是 | 是 |

**如何理解 G5 的结果？** G5 与 G6 的通信和融合开关一致，打包长度分别为 1,024 和 2,048。G5 每步只处理 G6 一半的输入，步耗时较短（3,380.4 ms），但吞吐较低（4,846.7 tokens/s）。序列长度会影响矩阵规模以及每个 Token 分摊的固定开销，仅凭这两组计时无法拆分各因素的贡献。

</details>

<details>
<summary>查看详情：用 Bash 复现 G1、G4、G4b、G6 和其他对照组</summary>

在 [3.3 节](#sec-3-3) 的工作目录中执行。每次启动两个 Rank，按组保存 JSON。为避免混用参数，建议在新的 Bash 会话中运行。

```bash
(
    set -e
    unset PYTORCH_NPU_ALLOC_CONF
    run_case() {
        local group="$1"
        shift
        torchrun --nproc_per_node=2 train_qwen25_fsdp.py --num-steps 8 --grad-accum 4 \
            --seed 42 --lr 2e-5 --result-json "results/${group}.json" "$@"
    }
    data_args=(--micro-batch-size 2 --num-workers 4 --pin-memory --non-blocking)
    pack_args=("${data_args[@]}" --pack-seq-len 2048)
    comm_args=(--use-no-sync --fsdp-prefetch)

    run_case G1
    run_case G2 --use-npu-fused-ops
    export PYTORCH_NPU_ALLOC_CONF=expandable_segments:True
    run_case G3 "${comm_args[@]}" --use-npu-fused-ops
    run_case G4 "${pack_args[@]}"
    run_case G4b "${pack_args[@]}" "${comm_args[@]}"
    run_case G5 "${data_args[@]}" --pack-seq-len 1024 "${comm_args[@]}" --use-npu-fused-ops
    run_case G6a "${pack_args[@]}" --use-no-sync --use-npu-fused-ops
    run_case G6 "${pack_args[@]}" "${comm_args[@]}" --use-npu-fused-ops
)
```

在 `results/G1.json` 等文件中，选取 `step` 为 3~7 的记录，分别计算 `step_ms` 和 `non_pad_tps` 的均值。逐步对比 `results/G4.json` 与 `results/G6.json` 时，先检查每步 `non_pad_tokens` 都是 32,768，再核对 8 步 `loss` 的最大绝对差。

</details>

如需复采优化后全链路 Profiling 数据并对照文中截图口径，可展开查看复测命令：

<details>
<summary>查看详情：优化后 Profiling 采集复测命令与图文口径说明</summary>

**为什么两组时间线的 Step 编号不同？** 步号从 0 开始，首个采样步由 `wait + warmup` 决定。G1 先等待 2 步、预热 2 步，采集 Step 4~5。G6 多等待 1 步，预热同样为 2 步，采集 Step 5~6。两组均连续采集 2 步，用于观察各自的执行节奏和通信重叠情况，不按步号配对计算加速比。表中耗时和吞吐统一取关闭 Profiler 后的 Step 3~7 均值。

复采 G6 时使用与基线相同的 `Level1` 和 `PipeUtilization` 配置，执行以下命令后，将 `./profiling/optimized` 导入 MindStudio Insight。

```bash
PYTORCH_NPU_ALLOC_CONF=expandable_segments:True \
torchrun --nproc_per_node=2 train_qwen25_fsdp.py \
  --num-steps 7 --prof-wait 3 --prof-warmup 2 --prof-active 2 \
  --profile-dir ./profiling/optimized \
  --use-no-sync --fsdp-prefetch --use-npu-fused-ops \
  --pack-seq-len 2048 --micro-batch-size 2 --grad-accum 4 \
  --num-workers 4 --pin-memory --non-blocking
```

> **图文口径说明**：本文 8 张 MindStudio Insight 视图截图与逐视图表格读数均来自同一组基线/优化后 Profiling 数据以保持图文数值严格一致。文末最终版脚本进一步在 Profiling 模式下屏蔽了日志跨卡汇总 `all_reduce`，已于同机复跑验证：基线与优化后单步日志 `allReduce` 均降为 **0 次**，且全部核心指标与文中截图高度一致（基线/优化后 `SUM(aic_mac_time)/SUM(aicore_time)` 为 `57.39% → 73.80%`，未重叠通信为 `7.5%~21.6% → 1.0%~1.6%`，总 Kernel 数为 `46,182 → 21,866`）。

</details>

### 6.2 调优经验与适用边界

1. **概览与通信**。先区分通信总时长和未重叠通信，再看同步点与各 Rank 的步耗时，评估慢卡提示的优先级。
2. **算子与计时**。Top 15 便于查找高频算子，全量数据用于核对占比。融合的实际收益优先看相同输入下的计时对照。
3. **数据流与显存**。同时报告每步输入量、耗时和吞吐。调整分片或异步执行方式后，核对峰值保留显存和分配重试计数。
4. **适用边界**。本案例在单张 A3 双 Die 上做短程测量，未评估长期收敛、重复运行的统计显著性或多机扩展性。迁移到其他拓扑时，请重新检查链路与负载，并复测各开关。

## 7. 附录：完整复现脚本<a id="appendix-script"></a>

将以下脚本保存为 `train_qwen25_fsdp.py`。按 [3.3 节](#sec-3-3) 采集基线，按 [6.1 节](#sec-6-1) 执行分组计时和优化后采集，按 [5.4 节](#sec-5-4) 复现显存反例。截图与最终脚本在日志归约上的差异见 6.1 节。

<details>
<summary>查看详情：完整复现脚本 <code>train_qwen25_fsdp.py</code></summary>

```python
#!/usr/bin/env python3
"""Qwen2.5-7B-Instruct dual-Die FSDP SFT tuning benchmark on Ascend NPU."""

import argparse
import contextlib
import csv
import functools
import json
import os
import random
import time
from pathlib import Path
from typing import Dict, List

import torch
import torch.distributed as dist
import torch_npu
from torch.distributed.fsdp import (
    BackwardPrefetch,
    FullyShardedDataParallel as FSDP,
    ShardingStrategy,
)
from torch.distributed.fsdp.wrap import transformer_auto_wrap_policy
from torch.utils.data import DataLoader, Dataset, DistributedSampler
from transformers import AutoModelForCausalLM, AutoTokenizer
from transformers.models.qwen2.modeling_qwen2 import Qwen2DecoderLayer


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(description="Qwen2.5-7B FSDP SFT on Ascend NPU")
    p.add_argument("--model-dir", type=str, default="./model")
    p.add_argument("--data-csv", type=str, default="./data/train.csv")
    p.add_argument("--max-samples", type=int, default=4000)
    p.add_argument("--max-seq-len", type=int, default=1024)
    p.add_argument("--micro-batch-size", type=int, default=4)
    p.add_argument("--grad-accum", type=int, default=4)
    p.add_argument("--num-steps", type=int, default=8)
    p.add_argument("--lr", type=float, default=2e-5)
    p.add_argument("--seed", type=int, default=42)
    p.add_argument("--num-workers", type=int, default=0)
    p.add_argument("--pin-memory", action="store_true")
    p.add_argument("--non-blocking", action="store_true")
    p.add_argument("--sharding-strategy", type=str, default="full_shard", choices=["full_shard", "shard_grad_op"])
    p.add_argument("--use-no-sync", action="store_true")
    p.add_argument("--fsdp-prefetch", action="store_true")
    p.add_argument("--pack-seq-len", type=int, default=0)
    p.add_argument("--use-npu-fused-ops", action="store_true")
    p.add_argument("--no-micro-step-sync", action="store_true")
    p.add_argument("--profile-dir", type=str, default="")
    p.add_argument("--prof-wait", type=int, default=2)
    p.add_argument("--prof-warmup", type=int, default=2)
    p.add_argument("--prof-active", type=int, default=2)
    p.add_argument("--result-json", type=str, default="")
    return p.parse_args()


def set_seed(seed: int) -> None:
    random.seed(seed)
    torch.manual_seed(seed)
    torch.npu.manual_seed_all(seed)


def load_alpaca_samples(csv_path: str, tokenizer, max_samples: int, max_seq_len: int) -> List[Dict[str, List[int]]]:
    samples: List[Dict[str, List[int]]] = []
    eos_id = tokenizer.eos_token_id
    with open(csv_path, encoding="utf-8") as f:
        for row in csv.DictReader(f):
            if len(samples) >= max_samples:
                break
            inst = (row.get("instruction") or "").strip()
            inp = (row.get("input") or "").strip()
            out = (row.get("output") or "").strip()
            if not inst or not out:
                continue
            prompt = (
                f"### 指令:\n{inst}\n\n### 输入:\n{inp}\n\n### 回答:\n"
                if inp
                else f"### 指令:\n{inst}\n\n### 回答:\n"
            )
            prompt_ids = tokenizer.encode(prompt, add_special_tokens=True)
            answer_ids = tokenizer.encode(out, add_special_tokens=False) + [eos_id]
            input_ids = (prompt_ids + answer_ids)[:max_seq_len]
            labels = ([-100] * len(prompt_ids) + answer_ids)[:max_seq_len]
            if not all(x == -100 for x in labels):
                samples.append({"input_ids": input_ids, "labels": labels})
    return samples


class DynamicPadSFTDataset(Dataset):
    def __init__(self, samples: List[Dict[str, List[int]]]):
        self.samples = samples

    def __len__(self) -> int:
        return len(self.samples)

    def __getitem__(self, idx: int) -> Dict[str, List[int]]:
        return self.samples[idx]


class PackedSFTDataset(Dataset):
    """Simplified fixed-length packing for performance reproduction.

    Production SFT should pair packing with block-diagonal/varlen attention isolation and position_ids reset.
    """

    def __init__(self, samples: List[Dict[str, List[int]]], pack_len: int):
        self.chunks: List[Dict[str, List[int]]] = []
        buf_ids: List[int] = []
        buf_labels: List[int] = []
        for s in samples:
            buf_ids.extend(s["input_ids"])
            buf_labels.extend(s["labels"])
            while len(buf_ids) >= pack_len:
                chunk_labels = buf_labels[:pack_len]
                if not all(x == -100 for x in chunk_labels):
                    self.chunks.append({"input_ids": buf_ids[:pack_len], "labels": chunk_labels})
                buf_ids = buf_ids[pack_len:]
                buf_labels = buf_labels[pack_len:]

    def __len__(self) -> int:
        return len(self.chunks)

    def __getitem__(self, idx: int) -> Dict[str, List[int]]:
        return self.chunks[idx]


def make_collate_fn(pad_id: int):
    def collate(batch: List[Dict[str, List[int]]]) -> Dict[str, torch.Tensor]:
        max_len = max(len(x["input_ids"]) for x in batch)
        bsz = len(batch)
        input_ids = torch.full((bsz, max_len), pad_id, dtype=torch.long)
        attention_mask = torch.zeros((bsz, max_len), dtype=torch.long)
        labels = torch.full((bsz, max_len), -100, dtype=torch.long)
        real_tokens = 0
        for i, item in enumerate(batch):
            seq_len = len(item["input_ids"])
            real_tokens += seq_len
            input_ids[i, :seq_len] = torch.tensor(item["input_ids"], dtype=torch.long)
            attention_mask[i, :seq_len] = 1
            labels[i, :seq_len] = torch.tensor(item["labels"], dtype=torch.long)
        return {
            "input_ids": input_ids,
            "attention_mask": attention_mask,
            "labels": labels,
            "real_tokens": torch.tensor(real_tokens, dtype=torch.long),
            "padded_tokens": torch.tensor(bsz * max_len, dtype=torch.long),
        }

    return collate


def patch_qwen2_npu_fused_ops() -> None:
    from transformers.models.qwen2 import modeling_qwen2

    def npu_rmsnorm_forward(self, hidden_states: torch.Tensor) -> torch.Tensor:
        return torch_npu.npu_rms_norm(hidden_states, self.weight, epsilon=self.variance_epsilon)[0]

    def npu_apply_rotary_pos_emb(q, k, cos, sin, unsqueeze_dim=1):
        cos = cos.unsqueeze(unsqueeze_dim)
        sin = sin.unsqueeze(unsqueeze_dim)
        return torch_npu.npu_rotary_mul(q, cos, sin), torch_npu.npu_rotary_mul(k, cos, sin)

    modeling_qwen2.Qwen2RMSNorm.forward = npu_rmsnorm_forward
    modeling_qwen2.apply_rotary_pos_emb = npu_apply_rotary_pos_emb


def main() -> None:
    args = parse_args()
    local_rank = int(os.environ.get("LOCAL_RANK", "0"))
    rank = int(os.environ.get("RANK", "0"))
    world_size = int(os.environ.get("WORLD_SIZE", "1"))

    torch.npu.set_device(local_rank)
    dist.init_process_group(backend="hccl")
    set_seed(args.seed)

    if args.use_npu_fused_ops:
        patch_qwen2_npu_fused_ops()

    tokenizer = AutoTokenizer.from_pretrained(args.model_dir)
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token_id = tokenizer.eos_token_id

    samples = load_alpaca_samples(args.data_csv, tokenizer, args.max_samples, args.max_seq_len)
    dataset: Dataset = (
        PackedSFTDataset(samples, args.pack_seq_len) if args.pack_seq_len > 0 else DynamicPadSFTDataset(samples)
    )
    sampler = DistributedSampler(dataset, num_replicas=world_size, rank=rank, shuffle=True, seed=args.seed)
    loader = DataLoader(
        dataset,
        batch_size=args.micro_batch_size,
        sampler=sampler,
        num_workers=args.num_workers,
        pin_memory=args.pin_memory,
        collate_fn=make_collate_fn(tokenizer.pad_token_id),
        drop_last=True,
    )

    # Transformers 4.x users should replace `dtype=` with `torch_dtype=`
    model = AutoModelForCausalLM.from_pretrained(args.model_dir, dtype=torch.bfloat16)
    attn_impl = getattr(model.config, "_attn_implementation", "unknown")
    model.config.use_cache = False
    model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})

    auto_wrap_policy = functools.partial(transformer_auto_wrap_policy, transformer_layer_cls={Qwen2DecoderLayer})
    strategy = (
        ShardingStrategy.SHARD_GRAD_OP if args.sharding_strategy == "shard_grad_op" else ShardingStrategy.FULL_SHARD
    )
    fsdp_kwargs = {"auto_wrap_policy": auto_wrap_policy, "sharding_strategy": strategy, "device_id": local_rank}
    if args.fsdp_prefetch:
        fsdp_kwargs["backward_prefetch"] = BackwardPrefetch.BACKWARD_PRE
        fsdp_kwargs["forward_prefetch"] = True
    model = FSDP(model, **fsdp_kwargs)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr)

    prof_ctx = contextlib.nullcontext()
    profiler = None
    if args.profile_dir:
        Path(args.profile_dir).mkdir(parents=True, exist_ok=True)
        exp_cfg = torch_npu.profiler._ExperimentalConfig(
            profiler_level=torch_npu.profiler.ProfilerLevel.Level1,
            aic_metrics=torch_npu.profiler.AiCMetrics.PipeUtilization,
            data_simplification=True,
            export_type=[torch_npu.profiler.ExportType.Text, torch_npu.profiler.ExportType.Db],
        )
        profiler = torch_npu.profiler.profile(
            activities=[torch_npu.profiler.ProfilerActivity.CPU, torch_npu.profiler.ProfilerActivity.NPU],
            schedule=torch_npu.profiler.schedule(
                wait=args.prof_wait, warmup=args.prof_warmup, active=args.prof_active, repeat=1
            ),
            on_trace_ready=torch_npu.profiler.tensorboard_trace_handler(args.profile_dir),
            record_shapes=True,
            experimental_config=exp_cfg,
        )
        prof_ctx = profiler

    model.train()
    torch.npu.reset_peak_memory_stats(local_rank)
    data_iter, epoch = iter(loader), 0

    def next_batch():
        nonlocal data_iter, epoch
        try:
            return next(data_iter)
        except StopIteration:
            epoch += 1
            sampler.set_epoch(epoch)
            data_iter = iter(loader)
            return next(data_iter)

    step_records = []
    with prof_ctx:
        for step in range(args.num_steps):
            if profiler is None:
                dist.barrier()
            torch.npu.synchronize()
            t0 = time.perf_counter()
            optimizer.zero_grad(set_to_none=True)
            step_loss = 0.0
            step_loss_t = torch.zeros((), dtype=torch.float32, device=f"npu:{local_rank}")
            step_real, step_padded = 0, 0

            for micro in range(args.grad_accum):
                batch = next_batch()
                step_real += int(batch["real_tokens"].item())
                step_padded += int(batch["padded_tokens"].item())
                input_ids = batch["input_ids"].to(f"npu:{local_rank}", non_blocking=args.non_blocking)
                attention_mask = batch["attention_mask"].to(f"npu:{local_rank}", non_blocking=args.non_blocking)
                labels = batch["labels"].to(f"npu:{local_rank}", non_blocking=args.non_blocking)
                sync_ctx = (
                    model.no_sync()
                    if (args.use_no_sync and micro < args.grad_accum - 1)
                    else contextlib.nullcontext()
                )
                with sync_ctx:
                    loss = model(input_ids=input_ids, attention_mask=attention_mask, labels=labels).loss / args.grad_accum
                    loss.backward()
                if args.no_micro_step_sync:
                    step_loss_t += loss.detach().float()
                else:
                    step_loss += float(loss.detach().item())

            optimizer.step()
            torch.npu.synchronize()
            local_step_ms = (time.perf_counter() - t0) * 1000.0

            if profiler is not None:
                profiler.step()
                # Skip cross-rank logging all_reduce during Profiling so no extra HCCL ops enter active steps
                step_records.append({"step": step, "local_step_ms": round(local_step_ms, 2)})
                continue

            # Aggregate slowest-rank step time, cross-rank mean loss, and global non-pad tokens
            time_t = torch.tensor([local_step_ms], dtype=torch.float32, device=f"npu:{local_rank}")
            dist.all_reduce(time_t, op=dist.ReduceOp.MAX)
            step_ms = float(time_t.item())

            loss_t = step_loss_t if args.no_micro_step_sync else torch.tensor([step_loss], dtype=torch.float32, device=f"npu:{local_rank}")
            dist.all_reduce(loss_t, op=dist.ReduceOp.AVG)
            mean_loss = float(loss_t.item())

            tok_t = torch.tensor([step_real, step_padded], dtype=torch.float32, device=f"npu:{local_rank}")
            dist.all_reduce(tok_t)
            g_real, g_pad = int(tok_t[0].item()), int(tok_t[1].item())
            eff_tps = g_real / (step_ms / 1000.0)
            pad_ratio = 1.0 - g_real / max(g_pad, 1)
            step_records.append({
                "step": step,
                "step_ms": round(step_ms, 2),
                "loss": round(mean_loss, 4),
                "non_pad_tokens": g_real,
                "padded_tokens": g_pad,
                "non_pad_tps": round(eff_tps, 1),
                "pad_ratio": round(pad_ratio, 4),
            })
            if rank == 0:
                print(
                    f"[Step {step:02d}] time={step_ms:7.1f} ms | loss={mean_loss:.4f} | "
                    f"non_pad_tok={g_real:5d} (pad={pad_ratio*100:4.1f}%) | tps={eff_tps:7.1f} tok/s"
                )

    alloc_gib = torch.npu.max_memory_allocated(local_rank) / (1024 ** 3)
    resv_gib = torch.npu.max_memory_reserved(local_rank) / (1024 ** 3)
    retries = int(torch.npu.memory_stats(local_rank).get("num_alloc_retries", 0))
    mem_t = torch.tensor([alloc_gib, resv_gib, float(retries)], device=f"npu:{local_rank}")
    dist.all_reduce(mem_t, op=dist.ReduceOp.MAX)
    if rank == 0 and args.result_json:
        Path(args.result_json).parent.mkdir(parents=True, exist_ok=True)
        with open(args.result_json, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "attn_implementation": attn_impl,
                    "max_peak_allocated_gib": round(float(mem_t[0].item()), 2),
                    "max_peak_reserved_gib": round(float(mem_t[1].item()), 2),
                    "max_alloc_retries": int(mem_t[2].item()),
                    "steps": step_records,
                },
                f,
                ensure_ascii=False,
                indent=2,
            )
    dist.destroy_process_group()


if __name__ == "__main__":
    main()
```

</details>

## 8. 参考信息<a id="sec-8"></a>

- [MindStudio Insight 系统调优概述](../user_guide/system_tuning/system_tuning_overview.md)
- [概览（Summary）视图使用说明](../user_guide/system_tuning/summary.md)
- [通信（Communication）视图使用说明](../user_guide/system_tuning/communication.md)
- [算子（Operator）视图使用说明](../user_guide/system_tuning/operator.md)
- [时间线（Timeline）视图使用说明](../user_guide/system_tuning/timeline.md)
- [基于 MindStudio Insight 定位集群快慢卡问题](./Cluster_Slow_Rank_Analysis.md)
- [单卡 Top-Down 算子下发瓶颈分析](./Single_Card_Top_Down_Dispatch_Analysis.md)
- [基于 MindStudio Insight 分析 Cube-Vector 融合算子性能](./Operator_Fusion_Analysis.md)
