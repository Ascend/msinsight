# A2 推理调优复现指南

[调优案例](./NPU_Scalar_Sync.md) · [English](./NPU_Scalar_Sync_Reproduction_EN.md)

只想跟着图看时间线时，完成第 1.1 节的下载与路径设置后，直接跳到第 5 节。要在 NPU 上重新计时，请按顺序执行第 1 至 3 节。

## 1. 下载代码、准备环境与模型

### 1.1 取得代码和选择环境

<details>
<summary>获取仓库与设置工作路径</summary>

从 MindStudio Insight 官方仓库获取完整案例目录：

```bash
git clone --depth 1 https://gitcode.com/Ascend/msinsight.git msinsight
cd msinsight
```

案例合入前，可在上述仓库切换到 PR #1325 的评审版本：

```bash
git fetch --depth 1 origin refs/merge-requests/1325/head
git checkout --detach FETCH_HEAD
```

从仓库根目录设置工作路径：

```bash
export CASE_DIR="$PWD/docs/zh/best_practices/NPU_Scalar_Sync"
export WORK_DIR="$HOME/npu_sync_work"
export PYTHON=python3
mkdir -p "$WORK_DIR"
```

若 NPU 实例无法下载仓库，可在能访问官方仓库的机器上按上面步骤检出同一版本，再从仓库根目录执行 `git -c core.autocrlf=false archive --format=tar -o pr1325-case.tar HEAD docs/zh/best_practices/NPU_Scalar_Sync`。把归档传到 NPU 实例并解压，从解压后的根目录设置 `CASE_DIR`。`core.autocrlf=false` 保留启动脚本的 Linux 换行格式。

本节使用 Linux A2 单卡。先安装对应驱动和 CANN，再运行 `npu-smi info` 检查设备状态。完整复现按 910B4 一列准备。若要对照文中的 910B3 MLP 数值，使用左列环境单独运行 MLP。

| 项目 | 同步定位与性能对照 | 窗口、规模、网络和内存测量 |
| --- | --- | --- |
| 设备 | Ascend 910B3，64 GB | Ascend 910B4 |
| 驱动 | 25.5.0 | 25.5.2 |
| CANN | 8.5.2 | 9.1.0 |
| Python | 3.11.4 | 3.10.12 |
| PyTorch | 2.7.1+cpu | 2.7.1+cpu |
| torch_npu | 2.7.1.post4 | 2.7.1.post8 |
| TorchVision | — | ResNet50 使用 0.22.1 |
| 网络结构对照精度 | — | 关闭卷积/Matmul HF32，`must_keep_origin_dtype` |

</details>

### 1.2 安装 Python 依赖并检查设备

<details>
<summary>安装依赖并检查设备</summary>

下面是 910B4 的安装命令，使用 Python 3.10.12。已有配套 PyTorch 和 torch_npu 时，从安装案例依赖那一行开始。CANN 与 torch_npu 的配套见[安装说明](https://pypi.org/project/torch-npu/2.7.1.post8/)。

如果实例只有系统 Python，先准备带 pip 的虚拟环境。在 Ubuntu 22.04 上，若提示缺少 `ensurepip`，先通过系统包管理器安装与解释器匹配的 `python3.10-venv`，再创建环境。已有配套环境时，将 `PYTHON` 设为其解释器路径。

```bash
python3 -m venv "$WORK_DIR/venv"
export PYTHON="$WORK_DIR/venv/bin/python"
"$PYTHON" -m pip --version
```

```bash
# 全新 910B4 Python 环境中安装框架。
if [ "$(uname -m)" = aarch64 ]; then
  "$PYTHON" -m pip install 'torch==2.7.1'
else
  "$PYTHON" -m pip install 'torch==2.7.1+cpu' 'torchvision==0.22.1' --index-url https://download.pytorch.org/whl/cpu
fi
"$PYTHON" -m pip install 'torch_npu==2.7.1.post8'
"$PYTHON" -m pip install -r "$CASE_DIR/npu_scalar_sync_requirements.txt"

# 使用非默认 CANN 安装位置时，填写实际 set_env.sh；默认路径会自动查找。
# export CANN_SET_ENV=/your/cann/path/set_env.sh
bash "$CASE_DIR/run_npu_scalar_sync.sh" check
```

启动脚本先加载 CANN，再导入框架，避免 `libhccl.so` 等动态库找不到。`PYTHON` 也可以指向已有虚拟环境的解释器绝对路径。检查成功会输出框架版本、设备型号和 `tensor_smoke_value: 1.0`。所有计算使用逻辑设备 `npu:0`；需要选择其他物理卡时，先按服务器约定设置可见设备。

</details>

### 1.3 生成并保存权重和输入

<details>
<summary>生成权重、输入和资源清单</summary>

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" prepare --output "$WORK_DIR/assets"
```

MLP 在两个线性层（Linear）之间用 ReLU 把负值置零。构建 ResNet50 时，`weights=None` 表示不下载预训练权重。模型仍有参数，`prepare` 会将它们初始化并保存。脚本用固定种子 20261022 初始化模型，将初始参数和测试输入分别保存为 `.pt` 文件，各对照组复用同一份资源。

| 模型 | 输入/隐藏/输出维度 | 参数量 | 用途 |
| --- | --- | ---: | --- |
| small | 256 / 512 / 64 | 164,416 | 同步定位、性能对照及窗口选择 |
| medium | 1024 / 2048 / 256 | 2,623,744 | 窗口与规模比较 |
| large | 4096 / 4096 / 1024 | 20,976,640 | 窗口与规模比较 |
| ResNet50 | 输入 `[1,3,224,224]`，输出 1000 类 | 25,557,032 | 完整网络推理对照 |

该命令生成四个模型各自的 `*_weights.pt`、`*_inputs.pt`，以及 `assets.json`。例如：

```text
assets/
├── small_weights.pt          # small MLP 的 CPU state_dict
├── small_inputs.pt           # [256,1,256]，每个请求 batch=1
├── medium_weights.pt / medium_inputs.pt
├── large_weights.pt / large_inputs.pt
├── resnet50_weights.pt       # 完整 ResNet50 的 CPU state_dict
├── resnet50_inputs.pt        # [256,1,3,224,224]
└── assets.json              # 种子、维度、权重来源与文件 SHA-256
```

每次运行前，脚本用 SHA-256 校验值检查权重和输入文件是否与生成时一致。如果文件被改动，脚本会停止运行。输入搬到 NPU、模型加载和参数折叠都在性能计时之外。模型用 float32（32 位浮点数）计算。`eval()` 把模型切换到推理状态，使批归一化层使用已保存的统计量。`inference_mode()` 关闭本次推理不需要的梯度记录。

如需换成本地已有的 ResNet50 权重，可以在**另一个**资源目录生成：

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" prepare \
  --resnet-checkpoint /absolute/path/resnet50_state_dict.pt \
  --output "$WORK_DIR/custom_assets"
```

该文件须为标准 TorchVision ResNet50 的 `state_dict`，即按名称保存模型参数和缓冲区张量的字典。脚本以 `weights_only=True` 加载并严格检查键名和形状。替换权重后，后续各阶段的 `--assets` 都指向 `custom_assets`，从基线重新测量。

</details>

## 2. 运行 MLP 基线和窗口版

<details>
<summary>运行 MLP 并采集 Trace</summary>

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage baseline \
  --assets "$WORK_DIR/assets" --output "$WORK_DIR/mlp_run"
find "$WORK_DIR/mlp_run" -name trace_view.json
```

脚本对比两种读法。第一种每次调用 `.item()`，第二种等 256 个请求结束后一次读回。默认 3 轮预热、7 轮计时；每轮随机排列配置顺序，并检查全部标签。性能计时包含前向、ArgMax 和最终结果收集，开始和结束均同步设备。随后单独采集 32 请求的 CPU/NPU Trace，Profiler 不进入性能计时。

```text
mlp_run/baseline/
├── report.json
├── baseline/.../trace_view.json    # scalar_sync_case_baseline
└── deferred/.../trace_view.json    # scalar_sync_case_deferred
```

先记录 `report.json` 中两组 `median_ms` 和 `labels_equal`，再进入下一节分析原因。各报告也保留运行环境、输入/权重哈希、执行顺序、内存记录和实际 Trace 路径。输出目录必须不存在；重复实验请换一个目录，避免覆盖原始结果。

采集实现在 `capture_case()`：先同步设备，使用 CPU/NPU 两类活动及 Level1 配置，运行一轮采集预热和一轮正式采集。`record_function()` 在请求循环外添加 `scalar_sync_case_baseline` / `scalar_sync_case_deferred` 标记，范围包含结果收集和末尾同步。它们是我们添加的实验范围标记；后文先用它定位循环，再检查范围内的等待。`--profile-requests` 指定每份 Trace 的请求数，最大为 `--requests`，超出时启动即报错。省略时，MLP 取 32 个请求、ResNet50 取 4 个请求，计时样本不足时取全部。新生成的 `report.json` 在 `captures` 的每项中记录实际 `requests`。

用下面的命令汇总 MLP Trace，检查两组的取值次数和计算间隙。

```bash
"$PYTHON" "$CASE_DIR/npu_scalar_sync.py" analyze "$WORK_DIR/mlp_run/baseline" \
  --output "$WORK_DIR/mlp_analysis.json"
```

在输出文件中找到 `traces.scalar_sync_case_baseline.readback`，比较 `item_count` 和 `items_with_wait_then_copy`，参考基线两项都是 32。再看 `scalar_sync_case_deferred` 的 `readback.copy_count`，参考窗口版为 1。若 `readback` 为 `null`，说明缺少匹配所需的线程或 CANN 进程信息，请回到时间线逐项检查。

</details>

## 3. 运行 ResNet50 窗口和结构对照

先运行 `resnet`，看默认精度下改变窗口大小的效果。再运行 `tuning`，用统一精度重新建立基线。新报告的 `variants` 列表中，`throughput_requests_per_second` 表示每秒处理的图像数。按 `captures` 中的路径找时间线。例如窗口实验的 `window_256` 对应 `deferred` 目录。

<details>
<summary>运行、采集并导入 Insight</summary>

先运行窗口对照，再统计 item 和 W=256 的 Trace。报告位于 `resnet_run/resnet/report.json`。

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage resnet \
  --assets "$WORK_DIR/assets" --output "$WORK_DIR/resnet_run"
find "$WORK_DIR/resnet_run" -name trace_view.json
```

```bash
"$PYTHON" "$CASE_DIR/npu_scalar_sync.py" analyze "$WORK_DIR/resnet_run/resnet" \
  --output "$WORK_DIR/resnet_window_analysis.json"
```

再运行统一精度的结构对照。按正文图 11 的顺序，从 `variants` 中选取 `item`、`deferred` 和 `conv_bn`。

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage tuning \
  --assets "$WORK_DIR/assets" --output "$WORK_DIR/tuning_run"
```

报告位于 `tuning_run/tuning/report.json`。先查看每组的 `labels_equal`，再查看 `logits.logits_allclose`、`logits.values_compared` 和 `logits.max_absolute_difference`。默认比较全部 256,000 个 logits，任何组标签不一致或超出 `rtol=atol=1e-4` 都会停止运行。正确性检查通过后，再比较七轮计时的中位数。

```bash
"$PYTHON" "$CASE_DIR/npu_scalar_sync.py" analyze "$WORK_DIR/tuning_run/tuning" \
  --output "$WORK_DIR/resnet_analysis.json"
```

`captures` 中的 `path` 相对于 `report.json` 所在目录。例如，折叠后的文件路径在 `captures.conv_bn.path`，导入后搜索 `resnet50_case_conv_bn`。其余配置对应的目录和标记见调优案例第 3.2 节。使用 [Insight 安装指南](../../../zh/install_guide/mindstudio_insight_install_overview.md)准备 Insight 26.2.0，再对照[调优案例](./NPU_Scalar_Sync.md)中的图。远端后端需要能访问所填的绝对路径。

</details>

## 4. 选择窗口大小并检查单请求开销

<details>
<summary>运行窗口、规模与单请求对照</summary>

需要比较 MLP 规模和窗口时，运行以下阶段。三个模型各比较 item 与 W=1/4/16/64/256，结果位于 `matrix_run/windows/{small,medium,large}/report.json`：

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage windows \
  --assets "$WORK_DIR/assets" --output "$WORK_DIR/matrix_run"
```

也可以将前文所有阶段连续执行。它与分阶段使用同一套实现，不需要改源码：

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage all \
  --assets "$WORK_DIR/assets" --output "$WORK_DIR/all_run"
```

仅检查安装和输出路径时，可以另建小目录，使用 `prepare --requests 8`，再运行 `run --requests 8 --warmups 1 --repeats 1 --memory-repeats 1 --release-groups 2 --profile-requests 2`；其余参数与完整命令相同。小负载只用于打通流程，正文性能表来自 256 请求七轮实验。

运行单请求对照时，使用独立的输出目录。

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage baseline --requests 1 \
  --repeats 2 --profile-requests 1 --assets "$WORK_DIR/assets" --output "$WORK_DIR/edge_run"
```

`analyze` 命令自动查找目录中的 `trace_view.json`，按 case marker 输出各版本结果，不依赖 NPU 或第三方 Python 包。MLP 查看 `event_counts`、`readback` 和 `compute`；ResNet50 还包括 `host.operator_families_inclusive_union_us`、`device_family_table` 和主线程运行时统计。不要把多个重复实验的相同 marker 混在一个分析输入目录中。

</details>

## 5. 无 NPU 时重放历史证据

<details>
<summary>解包、分析与运行离线测试</summary>

按第 1.1 节获取完整案例目录，保留 `figures/` 和脚本的相对位置。解包命令会合并脚本旁的两个归档分卷。下方测试还会读取 `figures/` 中的五张历史 ResNet50 JPG 截图来校验哈希。以下命令只需 Python 标准库。

```bash
python3 "$CASE_DIR/npu_scalar_sync.py" unpack --output "$WORK_DIR/reference"
python3 "$CASE_DIR/npu_scalar_sync.py" analyze "$WORK_DIR/reference/traces" \
  --output "$WORK_DIR/reference_analysis.json"
python3 -m unittest discover -s "$CASE_DIR" -p test_npu_scalar_sync.py -v
```

解包后的结构如下，可将每个配置目录中的 `trace_view.json` 直接导入 Insight：

```text
reference/
├── traces/{baseline,deferred,resnet50_item,...}/trace_view.json
├── reports/     # 原始性能、窗口、内存、统计和截图来源报告
└── sources/     # 历史实测时执行的源码归档
```

`reference_analysis.json` 包含两份 MLP 和五份 ResNet50 Trace 的统计。按[调优案例](./NPU_Scalar_Sync.md)对照事件次数、计算间隙和设备任务，整组实测耗时见 `reports/`。

`reports/report.json` 对应 910B3 MLP；`window_matrix_report.json` 对应三种 MLP 的窗口矩阵；`resnet50_window_report.json` 对应网络窗口对照；`resnet50_optimization_report.json` 对应统一精度的结构对照。计算间隙、Trace 汇总和截图来源报告也保留原文件名。资料包中的原始 Trace 和报告未改写；新报告使用当前脚本的输出格式。测试核对源 Trace 哈希、区间统计、截图哈希，以及收集/计时/内存/折叠等关键函数与实测源码的一致性。

以下命令按图号输出标记时长、事件详情和整组计时。图 2 的两次下发需在 Insight 中沿关联线查看。下方命令从同一份参考 Trace 中取出第 16 次读标签时与其重叠的最长 Free 区间，便于核对截图。图 10 的搜索结果可用图 11 输出中 `conv_bn` 的 BN 次数核对。

```bash
python3 - "$WORK_DIR/reference" "$WORK_DIR/reference_analysis.json" <<'PY'
import json
from decimal import Decimal
import sys
from pathlib import Path

root = Path(sys.argv[1])
traces = json.loads(Path(sys.argv[2]).read_text())["traces"]
mlp = json.loads((root / "reports/report.json").read_text())
report = json.loads((root / "reports/resnet50_optimization_report.json").read_text())
print("Profiled requests: MLP", mlp["profile_requests"], "ResNet50", report["profile_requests"])

for figure, name in [(1, "scalar_sync_case_baseline"), (5, "scalar_sync_case_deferred"),
                     (6, "resnet50_case_item"), (7, "resnet50_case_deferred"),
                     (9, "resnet50_case_conv_bn")]:
    trace = traces[name]
    compute = trace["compute"]
    us = compute["case_duration_us"]
    print(f"Fig. {figure}: {name} {us} us = {us / 1000:.2f} ms")
    if "readback" in trace:
        print("  compute:", compute["compute_union_duration_us"], "us",
              f'{compute["compute_busy_fraction"]:.2%}')
        print("  events:", trace["event_counts"], "readback:", trace["readback"])
    else:
        print("  sync:", trace["main_thread_runtime_sync_union_us"], "us")

for folder, figure, names in [
    ("baseline", "3/4", ["aten::item", "aten::_local_scalar_dense",
                         "AscendCL@aclrtSynchronizeStreamWithTimeout", "AscendCL@aclrtMemcpy"]),
    ("resnet50_item", "8", ["aclnnBatchNorm_BNInfer_BNInfer"]),
]:
    events = json.loads((root / "traces" / folder / "trace_view.json").read_text())
    if folder == "baseline":
        def start(e):
            return Decimal(str(e["ts"]))

        def end(e):
            return start(e) + Decimal(str(e["dur"]))

        slices = [e for e in events if e.get("ph") == "X"]
        items = sorted((e for e in slices if e["name"] == "aten::item"), key=start)
        item = items[15]
        gaps = [e for e in slices if e["name"] == "Free"
                and start(e) < end(item) and start(item) < end(e)]
        gap = max(gaps, key=lambda e: end(e) - start(e))
        print(f'Fig. 2: Free {gap["dur"]} us, item {item["dur"]} us')
    for name in names:
        matches = (e for e in events if e.get("ph") == "X" and e.get("name") == name)
        first = min(matches, key=lambda e: Decimal(str(e["ts"])))
        print(f'Fig. {figure}: {name} {first["dur"]} us')

for row in report["variants"]:
    variant = row["variant"]
    if variant not in ("item", "deferred", "conv_bn"):
        continue
    tasks = traces["resnet50_case_" + variant]["device_family_table"]
    bn = tasks.get("batch_norm", {}).get("count", 0)
    times = row["timings_ms"]
    rate = 1000 * report["requests"] / row["median_ms"]
    print(f'Fig. 11: {variant} {rate:.2f} images/s, median {row["median_ms"]:.3f} ms',
          f'range {min(times):.3f}-{max(times):.3f} ms, folded pairs {row["folded_conv_bn_pairs"]}',
          f'BN {bn}, Conv {tasks["convolution"]["count"]}')
PY
```

</details>

## 6. 文件和实现入口

运行只需要以下文件，全部位于当前案例目录，无需其他项目代码：

| 文件 | 用途 |
| --- | --- |
| [run_npu_scalar_sync.sh](./run_npu_scalar_sync.sh) | 加载 CANN，选择 Python，转发统一命令 |
| [npu_scalar_sync.py](./npu_scalar_sync.py) | 环境检查、保存权重和输入、分阶段计时与采集、解包参考数据 |
| [analyze_npu_scalar_trace.py](./analyze_npu_scalar_trace.py) | 离线统计 API、Host 调用、设备计算区间和间隙 |
| [npu_scalar_sync_requirements.txt](./npu_scalar_sync_requirements.txt) | Python 案例依赖 |
| [test_npu_scalar_sync.py](./test_npu_scalar_sync.py) | 无 NPU 的分析与证据校验测试 |
| [资料包分卷 001](./npu_scalar_sync_evidence.tar.xz.001)、[分卷 002](./npu_scalar_sync_evidence.tar.xz.002) | 原始 Trace、历史报告和实测源码；解包命令自动合并两卷 |

阅读实现时，可按下面的对应关系找到每项措施，无需在多份独立脚本间寻找差异：

| 阶段或问题 | 统一入口中的实现 | 验证材料 |
| --- | --- | --- |
| 模型、权重与输入 | `build_model()`、`prepare()`、`load_assets()` | `assets.json` 与保存的 `.pt` 文件 |
| 逐次读取与窗口收集 | `collect()`；`baseline`、`windows`、`resnet` 阶段 | 各阶段 `report.json` 的计时、标签与内存记录 |
| BN 折叠 | `fold_conv_bn()`、`check_logits()`，`tuning` 阶段 | 对比折叠前后的耗时与完整 logits |
| 计时与采集边界 | `timing_trial()`、`capture_case()` | 无 Profiler 计时和独立的 `trace_view.json` |
| 初筛与复核 | `analyze` 子命令调用统计脚本 | 候选调用表、设备任务表和计算区间并集 |

## 7. 常见问题

| 现象 | 检查方法 |
| --- | --- |
| `libhccl.so` 或框架导入失败 | 核对启动脚本的 CANN_SET_ENV、PYTHON 和框架配套，再执行 check |
| torchvision 导入失败 | 使用匹配的 0.22.1，检查是否误装其他 CUDA 构建 |
| 输出目录已存在 | 换一个新目录，保留此前结果 |
| 权重或输入哈希不一致 | 重新 prepare 到新目录，所有版本都使用该目录 |
| 搜不到目标 API | 核对软件版本和 case marker，再检查同类 Scalar、Copy 或 Stream Sync 调用 |
| item 消失，但没有最终拷贝 | 检查窗口读回和尾部剩余标签处理，并比较完整输出 |
| 同步次数减少，整组耗时未下降 | 比较窗口大小及拼接成本，检查设备计算在循环中的占比 |
| 组后 allocated 持续增长 | 检查 `pending` 是否清空、是否有跨窗口的设备 Tensor 引用 |
| 后续请求必须使用当前标签 | 在使用点读取该标签，保留这处依赖所需的同步 |

[ResNet50 内存调优案例](../pytorch_snapshot_memory_leak_optimization.md)通过保存 Host 标量，解除历史列表对设备 Tensor 的长期引用。本案例在窗口内暂存标签，读回后清空设备引用，兼顾读取频次与引用生命周期。
