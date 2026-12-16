# 用 Insight 提高 ResNet50 离线图像分类吞吐量

[English](./NPU_Scalar_Sync_EN.md) · [复现指南](./NPU_Scalar_Sync_Reproduction.md)

## 1. 案例背景

本案例在昇腾 A2 的 910B4 上使用 ResNet50 进行离线图像分类。每次推理输入一张图像（`batch=1`），模型为 1000 个类别打分，得分最高的类别编号就是预测标签。

程序每组处理 256 张图像，全部处理完后才按输入顺序交付标签。每张图像都可以独立推理。调优目标是在保持 `batch=1` 和预测结果一致的前提下，提高整组处理的吞吐量。

### 1.1 问题代码与分析思路

主机（Host）上的 Python 主线程负责提交计算任务，昇腾 NPU 作为设备（Device）执行这些任务。NPU 执行当前任务时，主机通常可以继续提交下一项。下面是 [collect()](./npu_scalar_sync.py) 中逐次读取标签的简化代码。

```python
outputs = []
for sample in samples:
    prediction = model(sample).argmax(dim=-1)
    outputs.append(prediction.item())
```

`argmax` 选出的类别编号保存在 NPU 张量 `prediction` 中。循环最后一行调用 `.item()`，把编号读成 Python 整数。下一张图像的推理用不到这个整数，因此我们先检查这次读取是否推迟了下一次推理的提交。

1. 用包含两个线性层的小模型复现这段循环，在 Insight 时间线上检查读取标签时主机和设备的活动。
2. 保持每次推理的输入不变，对比逐次读取和集中读取在小模型及 ResNet50 上的耗时。
3. 对照 ResNet50 的两份时间线，找出反复执行的设备任务，逐项验证优化效果。

### 1.2 实验设置与判断标准

脚本用固定的随机种子生成图像形状的测试数据和初始权重（模型计算使用的参数）。输入大小为 224 × 224，包含红、绿、蓝三个通道。前向推理在真实 NPU 上执行。随机权重可以用来比较改动前后的耗时和输出，不能据此评价模型识别真实图像的准确率。

| 实验 | 设备与软件 | 计时与采集范围 |
| --- | --- | --- |
| 小模型定位逐次等待 | 910B3，CANN 8.5.2 | 计时 256 个请求，另采集 32 个 |
| ResNet50 整网对照 | 910B4，CANN 9.1.0 | 计时 256 张图像，另采集 4 张 |

CANN 是连接深度学习框架与昇腾设备的软件栈。每组配置预热 3 轮，在关闭性能采集的情况下计时 7 轮，取整组耗时的中位数。

| 指标 | 怎么测 |
| --- | --- |
| **吞吐量（主指标）** | 256 张图像除以整组耗时（秒）。 |
| 整组耗时 | 从第一张图像开始推理，到最后一个标签读回并完成设备同步。不计准备数据、加载模型和传输输入的时间。 |
| 输出正确性 | 各组复用同一份输入和初始权重。逐张核对类别标签；改变网络结构时，再逐个比较模型输出的类别分数。 |

### 1.3 准备数据并认识时间线

有 NPU 时，按[复现指南](./NPU_Scalar_Sync_Reproduction.md)第 1 至 3 节运行。只想跟图学习时，按指南第 1.1 节下载文件、设置目录，再跳到第 5 节解包即可。

将性能采集工具（Profiler）生成的执行记录（Trace）`trace_view.json` 导入 MindStudio Insight，打开 Timeline（时间线）。下表列出了分析时用到的泳道。选中泳道中的事件，可在 Slice Detail（事件详情）中查看名称、开始时间和持续时间。

| 泳道 | 观察内容 |
| --- | --- |
| Python | 主机调用的操作，例如读取标签的 `aten::item`。 |
| CANN | 主机提交计算、等待设备和拷贝结果的时间。 |
| Ascend Hardware | NPU 在各条流（Stream）上执行的任务。同一条流中的任务按顺序执行。 |
| Overlap Analysis | 有计算任务的时段（Computing）和未记录到计算任务的时段（Free）。 |

> **读图声明**　下文图 1 至图 10 来自 Insight 26.2.0。单击红框中的事件，在 **Slice Detail** 中核对 `Title` 和 `Wall Duration`。图中放大的事件详情省略了中间的时间戳。白底数据来自[分析脚本](./analyze_npu_scalar_trace.py)。这个脚本由智能体生成，用于汇总同一份 Trace 中的调用次数和时长，方便逐项核对。
>
> **核对数据**　按复现指南第 5 节生成 `reference_analysis.json`（这是分析脚本运行后的结果）。在 `traces` 下找到时间线标记，再查看对应字段。标记是脚本给整段推理循环起的名字。自行采集时，MLP 和 ResNet50 结构对照分别使用 `mlp_analysis.json` 和 `resnet_analysis.json`。
>
> 图 1、图 5 的 32 次请求和图 6、图 7、图 9 的 4 次请求分别取自 `reports/report.json` 和 `reports/resnet50_optimization_report.json` 的 `profile_requests`。采集会增加开销，吞吐量用关闭采集后的整组计时计算。

## 2. 用小模型分析标签读取开销

从相邻两次请求入手。上一轮计算结束后，NPU 过了多久才开始下一轮计算？这段时间里，主机在做什么？

### 2.1 从设备计算空隙追踪主机调用

ResNet50 的一次推理涉及很多层，直接追踪容易看丢。这里改用多层感知机（MLP），它由两个线性层和中间的激活函数组成。线性层把输入按权重组合成新特征，激活函数 ReLU 把负值置零。每次推理结束后，程序仍用同一段代码读取标签。下面的 MLP 实验在 910B3 上完成，采集 32 次请求，独立计时仍用 256 次请求。

#### 2.1.1 找出设备没有执行计算的时段

**目的**　看两次设备计算之间有没有空隙，再沿时间轴查主机当时在做什么。

<details>
<summary>操作：在 Insight 中打开 MLP 基线</summary>

1. 在 Data Manager 导入参考文件 `reference/traces/baseline/trace_view.json`，双击打开 Timeline。自行采集时，在 `mlp_run/baseline/report.json` 中查看 `captures.item.path`，路径相对于报告所在目录。
2. 展开第 1.3 节中的四组泳道。
3. 搜索 `scalar_sync_case_baseline`。这是脚本给整段请求循环加的标记。选中它，缩放到完整区间，再清除搜索。

</details>

![图 1　MLP 逐次读取标签时的请求区间和设备计算空隙](./figures/trace_01.png)

<p align="center"><strong>图 1　MLP 逐次读取标签时的请求区间和设备计算空隙</strong></p>

**读图**　单击框 1 中的 `scalar_sync_case_baseline`，左下方的 Wall Duration 显示 `16ms895us930ns`。分析结果中同一标记的 `compute.case_duration_us` 为 16895.93 μs，图中取 **16.90 ms**。框 2 中的 `Computing` 被多段 `Free` 隔开。脚本合并重叠的设备计算区间，得到 `compute.compute_union_duration_us` 为 323.18 μs。用 323.18 除以 16895.93，得到标注的 **1.91%**。仅凭这些空隙还无法确定主机在等什么。

#### 2.1.2 沿空隙两端的设备任务找到主机调用

1. **选一段空隙。** 在图 1 的 **Overlap Analysis** 中，将鼠标移到时间轴约 7.5 ms 的位置，按 `W` 放大，按 `A`、`D` 左右移动。单击横跨该位置的长条 `Free`，在 **Slice Detail** 中核对 `Start` 为 7.42468 ms，`Wall Duration` 为 **417.98 μs**。自行采集时，选择一段两端都有 `Computing` 的较长空隙。
2. **标记左端的下发位置。** 从 `Free` 左侧紧邻的 `Computing` 竖直向上看，单击 **Ascend Hardware → Stream 47** 上同一时刻的任务 `aclnnArgMax_CastAiCore_Cast`。沿粉色关联线回到 **Python → Thread 3833**，单击连线指向的 `aclnnArgMax`，按 `K` 标记。它属于上一轮选出标签的 `aten::argmax`。
3. **标记右端的下发位置。** 从同一段 `Free` 右侧紧邻的 `Computing` 向上找到矩阵乘任务 `aclnnAddmm_MatMulCommon_MatMulV2`。单击它，沿关联线回到 Python，选中 `aten::linear` 下的 `aclnnAddmm`，再按 `K`。这是下一轮第一个线性层下发的计算。按 `S` 缩小到能同时看到两组标记。

![图 2　从设备计算空隙两端回溯到 Python 的两次下发](./figures/mlp_free_host_markers.png)

<p align="center"><strong>图 2　两次下发之间的标签读取（第 16 次请求到第 17 次请求）</strong></p>

**读图**　① 中选中的是两段计算之间的长条 `Free`。② 和 ③ 分别放大了空隙的左端和右端。先看下方红框内的 Stream 47 任务，再沿粉色连线向上看。上方红框内的小块才是要按 `K` 标记的 Python 事件。名称显示不全时，在 **Slice Detail → Title** 中核对，左边是 `aclnnArgMax`，右边是 `aclnnAddmm`。④ 中，两次下发之间有一次 `aten::item`，主线程取回标签后才进入下一轮 `aten::linear`。单击这条 `aten::item`，**Wall Duration** 显示 **167.33 μs**，只与 **417.98 μs** 的设备空隙部分重叠。

#### 2.1.3 核对取标签时的等待和拷贝

**操作**　图 2 中的取值发生在第 16 次请求末尾。要看这样的取值出现了多少次，在 Timeline 搜索 `aten::item`，即 PyTorch 记录的 `.item()` 调用。接下来选择第 **1** 条匹配，图 3 和图 4 都以这次取值为例。

![图 3　32 次标签读取中的第一条记录](./figures/trace_02.png)

<p align="center"><strong>图 3　32 次标签读取中的第一条记录</strong></p>

**读图**　框 1 显示 `1 / 32`。框 2 中，第一条 `aten::item` 的总时长（Wall Duration）为 115.32 μs，扣除子调用后的时长（Self Time）为 6.88 μs。单击它下方的子调用 `aten::_local_scalar_dense`，可见其耗时 108.44 μs。大部分时间花在这个子调用里。清除搜索，保持时间位置不变，向下查看 **CANN** 中相同线程号的事件。

![图 4　同一次取值中的流同步和标签拷贝](./figures/trace_04.png)

<p align="center"><strong>图 4　同一次取值中的流同步和标签拷贝</strong></p>

**读图**　框 1 是图 3 选中的第一条 `aten::item`（115.32 μs）。在它下方的 CANN 泳道依次单击框 2 中的 `AscendCL@aclrtSynchronizeStreamWithTimeout` 和 `AscendCL@aclrtMemcpy`，分别读取 Wall Duration，得到等待 **18.23 μs**、拷贝 **37.64 μs**。两项都发生在这次取值期间。

**复核全部 32 次取值**　在 `reference_analysis.json`（自行采集时为 `mlp_analysis.json`）中展开 `traces.scalar_sync_case_baseline.readback`。`readback` 记录主线程读取标签时的等待和拷贝。

| 字段 | 统计内容 | 参考值 |
| --- | --- | ---: |
| `item_count` | 标记内主线程调用 `aten::item` 的次数 | 32 |
| `items_with_wait_then_copy` | 同一次调用内，主线程先完成流同步、再完成拷贝的次数 | 32 |

32 次取值都经历了同步和拷贝。结合图 2 可以看到，主线程在提交下一次推理之前，先等上一张图的标签传回。下一张图的计算用不到这个标签，因此可以推迟读回，再检查设备计算之间的空隙是否缩短。

### 2.2 开始优化：让多个请求共用一次读回

**做法**　先把标签暂存在 NPU 上，攒够 W 个再一起读回。这里的 W 就是窗口大小。例如有 10 个请求，W=4 时，第 4、8 个请求后各取回 4 个标签，循环结束再取回最后 2 个。模型仍然逐个处理样本，10 次前向只需 3 次读回。注意区分两个数字：`batch` 决定一次计算输入几张图，W 决定积累几个输出再传回主机。

<details>
<summary>操作：对照 collect() 中的两条分支</summary>

`window == 0` 走原来的逐次读取分支。正数窗口只暂存标签，每次写入结果列表后清空 `pending`，避免下一批重复读回旧标签，也不再由这个列表持有旧张量。

```python
outputs, pending = [], []
for sample in samples:
    prediction = model(sample).argmax(dim=-1)
    if window == 0:
        outputs.append(prediction.item())
    else:
        pending.append(prediction)
        if len(pending) == window:
            outputs.extend(torch.cat(pending).cpu().tolist())
            pending.clear()

if pending:
    outputs.extend(torch.cat(pending).cpu().tolist())
    pending.clear()
```

</details>

**验证**　导入 `reference/traces/deferred/trace_view.json`（自行采集时查看 `captures.deferred.path`），搜索标记 `scalar_sync_case_deferred`，和图 1 一样将视窗调整到约 19 ms。W=256 时，这次采集的 32 个请求没有填满窗口，最后由 `if pending` 一次收齐。

![图 5　MLP 窗口读取后的请求区间和末尾拷贝](./figures/trace_05.png)

<p align="center"><strong>图 5　MLP 窗口读取后的请求区间和末尾拷贝</strong></p>

**读图**　单击框 1 的 `scalar_sync_case_deferred`，左下方的 Wall Duration 显示 `10ms676us960ns`。`compute.case_duration_us` 为 10676.96 μs，即 **10.68 ms**，短于图 1 的 16.90 ms。单击框 2 的 `AscendCL@aclrtMemcpy`，其 Wall Duration 为 **44 μs**。对比两份分析结果的 `event_counts`，该拷贝从 32 次减至 1 次，矩阵乘 `aclnnAddmm_MatMulCommon_MatMulV2` 仍为 64 次。单次拷贝比图 4 更久，但整个循环只需拷贝一次。

| 32 个请求的 Trace 统计 | 逐次读取 | 窗口读取 |
| --- | ---: | ---: |
| 主线程流同步次数 / 总时长 | 32 / 585.31 μs | 1 / 18.16 μs |
| 主线程标签拷贝次数 / 总时长 | 32 / 1365.81 μs | 1 / 44.00 μs |
| 设备计算之间的空隙总时长 | 16.049 ms | 9.641 ms |

合并读回后，32 次请求的矩阵乘次数不变，设备计算之间的空隙合计缩短约 **6.41 ms**（16.04908 − 9.64054，详见下方统计方法）。再关闭采集，用 256 个请求比较实际吞吐量。

| 910B3 小模型，256 个请求 | 整组中位耗时（ms） | 吞吐量（请求/秒） |
| --- | ---: | ---: |
| 逐次读取 | 83.442 | 3068.01 |
| W=256 | 55.064 | **4649.10** |

**优化效果**　关闭采集后，MLP 吞吐量提高 **51.5%**，整组耗时下降 **34.0%**，标签全部一致。接下来把相同改动放回 ResNet50。

<details>
<summary>查看 MLP 七轮计时和计算间隙的统计方法</summary>

| 轮次 | 运行顺序 | baseline（ms） | deferred（ms） |
| --- | --- | ---: | ---: |
| 1 | baseline → deferred | 84.410617 | 55.064479 |
| 2 | deferred → baseline | 84.933207 | 55.906633 |
| 3 | baseline → deferred | 82.720720 | 53.892670 |
| 4 | deferred → baseline | 83.441662 | 54.736483 |
| 5 | baseline → deferred | 87.448907 | 54.542181 |
| 6 | deferred → baseline | 81.916337 | 55.311473 |
| 7 | baseline → deferred | 83.396101 | 55.162130 |

[分析脚本](./analyze_npu_scalar_trace.py)把设备计算任务限制在图 1、图 5 的标记内，合并不同执行流上重叠或相连的区间。合并后的总时长除以标记时长，得到该采集窗口内的计算忙碌占比。相邻区间之间的空白记为内部间隙，首尾单列。

| 指标（32 请求 Trace） | baseline | deferred |
| --- | ---: | ---: |
| case 时长 | 16.89593 ms | 10.67696 ms |
| 纳入统计的计算任务数 | 160 | 161 |
| 计算区间并集时长 | 323.18 μs | 340.82 μs |
| 该采集窗口内的计算忙碌占比 | 1.91% | 3.19% |
| case 内未被计算区间覆盖的时长 | 16.57275 ms | 10.33614 ms |
| 内部计算间隙数 | 159 | 160 |
| 内部计算间隙总时长 | 16.04908 ms | 9.64054 ms |
| 内部计算间隙中位数 | 85.50 μs | 73.39 μs |
| 内部最大计算间隙 | 444.30 μs | 161.88 μs |
| 首个计算任务前的间隙 | 180.68 μs | 204.56 μs |
| 最后计算任务后的间隙 | 342.99 μs | 491.04 μs |

窗口版多出的一个计算任务是拼接标签。计算忙碌占比只说明有计算任务覆盖的时间比例，不能用它推算硬件算力利用率。

</details>

## 3. ResNet50 整网分析与优化

### 3.1 在完整网络上验证窗口读取

**操作**　在 910B4 上按复现指南第 3 节运行 `resnet` 阶段，使用框架默认精度。打开 `resnet_run/resnet/report.json`，在 `variants` 中比较逐次读取（`item`）和窗口读取（`window_256`）。离线复核使用 `reference/reports/resnet50_window_report.json`。

| ResNet50，256 张图像 | 整组中位耗时（ms） | 吞吐量（张/秒） |
| --- | ---: | ---: |
| 逐次读取（原始基线） | 2101.733 | 121.80 |
| W=256 | 2064.654 | 123.99 |

**优化效果**　窗口读取使整组耗时缩短约 37 ms（**1.76%**），吞吐量提高 **1.80%**。同样是集中读取标签，为什么在 MLP 上能提高 51.5% 的吞吐量，换成 ResNet50 后收益却小得多？两组实验使用的设备和模型都不同。要判断标签读取在 ResNet50 中占了多少时间，先比较它自身优化前后的时间线。

### 3.2 对照四次推理的时间线

**分析思路**　先对比主线程等待设备的时间，再看设备上反复执行的任务。图 6 至图 10 使用 `tuning` 阶段统一精度后重新采集的数据，便于后续比较网络改动前后的输出分数。

**选择 Trace**　下表列出图 6 至图 10 对应的文件和标记。使用参考包时，在 `reference/traces/` 下打开对应目录的 `trace_view.json`。自行采集时，在 `tuning_run/tuning/report.json` 中按配置名查找 `captures` 下的 `path`，相对于报告目录打开文件。导入 Insight 后，搜索最后一列的标记。

| 图号 | 配置名 | 参考包目录名 | 时间线标记 |
| --- | --- | --- | --- |
| 6、8 | `item` | `resnet50_item` | `resnet50_case_item` |
| 7、10 | `deferred` | `resnet50_deferred` | `resnet50_case_deferred` |
| 9、10 | `conv_bn` | `resnet50_conv_bn` | `resnet50_case_conv_bn` |

<details>
<summary>操作：导入统一精度的 Trace</summary>

先打开逐次读取（`item`）和窗口读取（`deferred`）两份 Trace，把视窗调整到约 65 ms，显示完整标记。每份采集 4 张图像。

各组都用 FP32（32 位浮点数）保存输入和权重，并关闭卷积和矩阵乘的 HF32 加速选项，以免不同计算精度影响输出比较。计时前完成模型初始化和参数变换。

```python
torch.npu.conv.allow_hf32 = False
torch.npu.matmul.allow_hf32 = False
torch.npu.set_option({'ACL_PRECISION_MODE': 'must_keep_origin_dtype'})
```

</details>

![图 6　ResNet50 逐次读取标签时的四次推理](./figures/trace_06.png)

<p align="center"><strong>图 6　ResNet50 逐次读取标签时的四次推理</strong></p>

**读图**　在 `resnet50_item` 中搜索 `resnet50_case_item`，单击框 1 的标记。左下方 `Title` 与标记名一致，`Wall Duration` 显示 `52ms183us70ns`，即 4 次推理共用 **52.18 ms**。顶部的 67.1 ms 是当前视窗宽度。右下方 `compute.case_duration_us` 的 **52183.07 μs** 与界面读数一致。框 2 中有四段密集的设备任务，`device_family_table.batch_norm.count` 显示共执行 212 次批归一化（BatchNorm，简称 BN）。

![图 7　ResNet50 改为窗口读取后的四次推理](./figures/trace_07.png)

<p align="center"><strong>图 7　ResNet50 改为窗口读取后的四次推理</strong></p>

**读图**　单击框 1 的 `resnet50_case_deferred`，左下方的 Wall Duration 显示 `54ms923us10ns`。`compute.case_duration_us` 为 54923.01 μs，即 **54.92 ms**。框 2 仍有四段密集的任务。对比图 6、图 7 对应标记的 `main_thread_runtime_sync_union_us`，主线程同步时间从 83.81 μs 降至 32.58 μs。但 `device_family_table.batch_norm.count` 仍为 212。

**原因分析**　这 4 次推理中，主线程同步时间只减少了 51.23 μs，设备仍要执行全部 212 次 BN。窗口读取改变了交付标签的时机，卷积和 BN 的计算量没有随之减少。这就解释了为什么在 MLP 上能提高 51.5% 的吞吐量，换成 ResNet50 后收益却小得多。

<details>
<summary>操作：从统计表找出反复执行的任务</summary>

在 `resnet_analysis.json` 或 `reference_analysis.json` 中比较两个标记下的 `device_family_table`（设备任务）、`host.operator_families_inclusive_union_us`（主机同类调用覆盖的时间）和 `main_thread_runtime_sync_union_us`（主线程同步时间）。主机调用可能嵌套，设备也能与主机同时工作，表中时长不能相加。

| 初筛项目（四请求，单位 ms） | item | 窗口读取 | 对后续分析的意义 |
| --- | ---: | ---: | --- |
| Host 卷积族区间并集 | 12.336 | 12.872 | 窗口收集后仍有大量卷积调用 |
| Host BatchNorm 族区间并集 | 13.584 | 14.478 | 值得检查其子调用及设备任务 |
| Host 取值/拼接/转换族区间并集 | 0.430 | 0.381 | 这些调用不是这份 Trace 中最大的 Host 调用族 |
| 主线程 CANN 同步区间并集 | 0.084 | 0.033 | 同步减少，但不足以解释主要网络开销 |
| Device BatchNorm 区间并集 | 2.904 | 2.897 | 两组均为 212 次，窗口收集没有减少网络内的 BN 任务 |

</details>

### 3.3 开始优化：将推理时的批归一化合入卷积

卷积通过滤波器从图像中提取特征。紧接卷积的 BN 会对每个输出通道的数值做一次缩放和平移。推理时，BN 使用的均值和方差已经固定，因此可以提前算出每个通道的缩放系数和平移量。先在时间线上确认这一步是否单独执行。

**操作**　在图 6 的 `resnet50_item` 中搜索 `aten::batch_norm`，选择第一条记录。沿关联线找到 Ascend Hardware 泳道上的设备任务，单击该任务，打开 Slice Detail。

![图 8　从 Python 的批归一化调用找到独立设备任务](./figures/trace_08.png)

<p align="center"><strong>图 8　从 Python 的批归一化调用找到独立设备任务</strong></p>

**读图**　沿框 1 中 `aten::batch_norm` 下方的粉色关联线找到框 2 的设备任务。左下方的 `Title` 显示完整任务名 `aclnnBatchNorm_BNInfer_BNInfer`，`Wall Duration` 为 `30us700ns`，即本次 BN 执行了 **30.70 μs**。在同一份 Trace 中搜索这个任务名，右下方的 `1 / 212` 表示当前选中 212 条匹配中的第一条。

**做法**　在推理前把 BN 的缩放系数乘到卷积权重上，把平移量并入偏置。这样卷积直接输出调整后的结果。这一步称为 Conv–BN 折叠。举个简化的例子，如果卷积输出是 `3x + 1`，BN 把它乘以 2 再加 4，那么改成一次计算 `6x + 6` 就能得到相同结果。在 `reports/resnet50_optimization_report.json` 的 `variants` 中找到 `conv_bn`，其中 `folded_conv_bn_pairs` 为 53。折叠前，4 张图像对应 53 × 4 = 212 次 BN 任务，与图 6 的统计一致。

<details>
<summary>查看折叠公式和实现</summary>

[fold_conv_bn()](./npu_scalar_sync.py) 在 `eval()` 模式下调用 `fuse_conv_bn_eval()`，再把原 BN 替换为直接返回输入的 `Identity`。每个通道 c 有一组权重 W 和偏置 b（额外加上的常数）。原卷积没有偏置时取 b=0。公式中 gamma 和 beta 表示 BN 的缩放与偏移参数，running_mean 和 running_var 是保存的均值和方差，eps 是避免分母为零的小常数。带撇号的是折叠后的参数。

```text
scale[c] = gamma[c] / sqrt(running_var[c] + eps)
W'[c] = W[c] * scale[c]
b'[c] = beta[c] + (b[c] - running_mean[c]) * scale[c]
```

训练时 BN 会使用当前批次的统计量，不能照搬这组固定参数。

</details>

**验证**　按第 3.2 节的对照表选择折叠后的 `conv_bn` 配置。导入 `reference/traces/resnet50_conv_bn/trace_view.json`，在 Timeline 搜索 `resnet50_case_conv_bn`，将视窗调整到约 65 ms，与图 7 对照。

![图 9　窗口读取加 Conv–BN 折叠后的四次推理](./figures/trace_09.png)

<p align="center"><strong>图 9　窗口读取加 Conv–BN 折叠后的四次推理</strong></p>

**读图**　单击框 1 的 `resnet50_case_conv_bn`，左下方的 Wall Duration 显示 `30ms837us490ns`。`compute.case_duration_us` 为 30837.49 μs，即 **30.84 ms**，短于图 7 的 54.92 ms。框 2 中设备任务更早结束。框旁的 BN 次数来自设备任务统计，下面用图 8 的任务名交叉核对。

![图 10　在折叠后的 Trace 搜索原来的 BN 设备任务](./figures/trace_10.png)

<p align="center"><strong>图 10　在折叠后的 Trace 搜索原来的 BN 设备任务</strong></p>

**核对**　在折叠前后两份 Trace 中搜索 `aclnnBatchNorm_BNInfer_BNInfer`。框 1 显示折叠前有 212 条匹配，框 2 显示折叠后没有匹配（`The search result is empty.`）。对照图 7 和图 9 的 `device_family_table`，折叠前 `batch_norm.count` 为 212，折叠后表中没有 `batch_norm` 项。脚本只列出实际出现的任务类型，因此图中记为 0。两组的 `convolution.count` 均为 212。折叠省去了独立的 BN 任务，保留了卷积。

## 4. ResNet50 吞吐量与输出一致性验证

从统一精度实验中选取逐次读取、窗口读取和窗口读取加折叠三组结果。三组在同一台 910B4 上使用相同的输入和初始权重，每轮随机调整执行顺序。第 3.1 节使用框架默认精度，这里以本轮逐次读取的结果为基线。

| 配置 | 吞吐量（张/秒） | 整组中位耗时（ms） | 七轮最小至最大（ms） |
| --- | ---: | ---: | ---: |
| 逐次读取（统一精度基线） | 123.02 | 2080.942 | 2056.193–2107.287 |
| 窗口读取 | 125.14 | 2045.630 | 2032.814–2140.519 |
| **窗口读取 + Conv–BN 折叠** | **207.02** | **1236.587** | **1207.946–1315.591** |

![图 11　三种配置的整组耗时和设备任务数](./figures/resnet50_tuning_comparison.png)

<p align="center"><strong>图 11　三种配置的整组耗时和设备任务数</strong></p>

**读图**　框 1 中，窗口读取加折叠的整组耗时最短。在 `reports/resnet50_optimization_report.json` 的 `variants` 中依次查看 `item`、`deferred` 和 `conv_bn`。横条长度取自 `median_ms`，黑线两端取自 `timings_ms` 的最小值和最大值。按图 10 的方法核对 `device_family_table`，框 2 中独立 BN 任务降至 0，右侧卷积（Conv）仍为 212 次。

**优化效果**　用 256 除以各组中位耗时（秒），吞吐量从 **123.02 提高到 207.02 张/秒**。按原始中位耗时计算，相对统一精度基线，吞吐量提高 **68.28%**（2080.942 ÷ 1236.587 − 1），耗时下降 **40.58%**（1 − 1236.587 ÷ 2080.942）。相对仅窗口读取，耗时下降 **39.55%**（1 − 1236.587 ÷ 2045.630）。

**输出核对**　三组的 256 个标签全部一致。每张图像输出 1000 个类别分数（logits），共检查 256,000 个值。折叠组最大绝对差约为 0.0000763，折叠会改变浮点运算顺序，可能产生微小的舍入差异。因此对每个分数检查“绝对差 ≤ 0.0001 + 0.0001 × 基线分数的绝对值”，256,000 个分数全部通过。

## 5. 复现验收点

| 验收项 | 核对位置 | 参考结果 |
| --- | --- | --- |
| 主机在等标签 | 图 2 至图 4，分析结果中的 `readback` | 32 次取值都能找到先同步、再拷贝的记录 |
| 合并读回没有少算样本 | 图 1、图 5，`event_counts` | 拷贝从 32 次降到 1 次，矩阵乘保持 64 次 |
| BN 已合入卷积 | 图 8 至图 10，`device_family_table` | 独立 BN 从 212 次降至 0，卷积保持 212 次 |
| 整组推理更快且输出一致 | 第 4 节，`tuning/report.json` 中的 `variants` | `conv_bn` 比 `item` 吞吐量高，标签一致，所有分数通过容差检查 |

如果次数对不上，先检查采集的请求数和选中的实验标记。如果任务数符合预期但吞吐量不同，先核对设备型号、精度设置和计时轮数，再在同一台设备上比较两种配置。

## 6. 参考资料

- [运行脚本、准备权重与离线复核](./NPU_Scalar_Sync_Reproduction.md)
- [Timeline 常用泳道与界面操作](../Timeline_Common_Lanes_and_Interface.md)
- [Cube-Vector 融合算子性能分析](../Operator_Fusion_Analysis.md)
- [ResNet50 训练中如何定位未释放的张量](../pytorch_snapshot_memory_leak_optimization.md)
