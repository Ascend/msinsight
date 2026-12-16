# Improving ResNet50 offline image classification throughput with Insight

[中文](./NPU_Scalar_Sync.md) · [Reproduction guide](./NPU_Scalar_Sync_Reproduction_EN.md)

## 1. Case background

This case uses ResNet50 on an Ascend A2 910B4 for offline image classification. Each forward pass takes one image (`batch=1`) and produces 1,000 class scores. The class with the highest score supplies the predicted label.

The application returns labels in input order after processing all 256 images. Each prediction is independent. The goal is to increase throughput while keeping `batch=1` and preserving the predictions.

### 1.1 Investigating the original loop

The host runs the Python request loop on its main thread. The neural processing unit (NPU) performs model computations. The host can normally submit more work while the NPU runs earlier tasks. Here is a simplified version of the baseline branch of [collect()](./npu_scalar_sync.py).

```python
outputs = []
for sample in samples:
    prediction = model(sample).argmax(dim=-1)
    outputs.append(prediction.item())
```

`argmax` stores the class ID in the NPU tensor `prediction`. The last line calls `.item()` to read it as a Python integer. Since the next prediction does not depend on this value, we first check whether reading it delays submission of the next forward pass.

1. Run the same loop with a small model containing two linear layers. Inspect host and device activity during each read in Insight.
2. Keep each input unchanged and compare per-request and grouped reads on both models.
3. Compare the two ResNet50 timelines to identify recurring device tasks and test each optimization separately.

### 1.2 Experimental setup and success criteria

The script uses a fixed random seed to generate test inputs and initial weights, the parameters used by the model. Each input has 224 × 224 pixels and three color channels. The forward passes run on a real NPU. Random weights support comparisons of performance and output agreement, but cannot measure classification accuracy on real images.

| Experiment | Device and software | Timed and profiled inputs |
| --- | --- | --- |
| Locate waits in the small model | 910B3, CANN 8.5.2 | Time 256 requests and profile 32 separately |
| Compare ResNet50 configurations | 910B4, CANN 9.1.0 | Time 256 images and profile four separately |

CANN connects the framework to the Ascend device. For each configuration, run three warmup rounds and report the median group duration over seven timed rounds with profiling disabled.

| Metric | Measurement |
| --- | --- |
| **Throughput (primary)** | 256 images divided by group duration in seconds. |
| Group duration | Time from the first forward pass through final label collection and device synchronization. Exclude input preparation, model loading and input transfer. |
| Output agreement | Reuse the same inputs and initial weights. Check every label. After a structural change, also compare every class score. |

### 1.3 Prepare the data and read the timeline

With an NPU, follow Sections 1 to 3 of the [reproduction guide](./NPU_Scalar_Sync_Reproduction_EN.md). To follow the figures offline, set the paths in Section 1.1 of the guide and unpack the reference files in Section 5.

Import the profiler trace `trace_view.json` into MindStudio Insight and open Timeline. Select an event in one of the lanes below to view its name, start time and duration in Slice Detail.

| Lane group | Activity |
| --- | --- |
| Python | Host operations such as `aten::item` for label reads. |
| CANN | Time spent submitting work, waiting for the device and copying results. |
| Ascend Hardware | NPU tasks grouped by stream. Tasks in a stream execute in order. |
| Overlap Analysis | Intervals with computation (Computing) or no recorded computation (Free). |

> **Reading the figures**　Figures 1–10 use Insight 26.2.0. Click a highlighted event and check `Title` and `Wall Duration` in **Slice Detail**. Enlarged details omit the intervening timestamps. The [analysis script](./analyze_npu_scalar_trace.py) summarizes the same traces in the white panels so you can check counts and durations across requests.
>
> **Checking the data**　Generate `reference_analysis.json` using Section 5 of the reproduction guide. Under `traces`, select the marker that names the inference loop. For new captures, use `mlp_analysis.json` for the MLP and `resnet_analysis.json` for the ResNet50 structural comparison.
>
> The request counts in Figures 1 and 5 (32) and Figures 6, 7 and 9 (4) come from `profile_requests` in `reports/report.json` and `reports/resnet50_optimization_report.json`, respectively. Profiling adds overhead, so throughput uses separate unprofiled runs.

## 2. Analyzing label reads with a small model

Compare two consecutive requests. How long does the device go without a compute task between them, and what does the host do during that time?

### 2.1 Trace a device compute gap back to the host

ResNet50 has many layers. A smaller multilayer perceptron (MLP) makes the same read easier to follow. Its two linear layers combine input features using weights. Between them, a ReLU activation sets negative values to zero. The MLP experiment on a 910B3 profiles 32 requests and times 256 requests separately.

#### 2.1.1 Locate gaps in device computation

**Goal.** Find gaps between device computations, then check what the host does at those times.

<details>
<summary>Steps to open the MLP baseline in Insight</summary>

1. Import `reference/traces/baseline/trace_view.json` in Data Manager and double-click it to open Timeline. For new captures, resolve `captures.item.path` in `mlp_run/baseline/report.json` relative to the report directory.
2. Expand the four lane groups in Section 1.3.
3. Search for `scalar_sync_case_baseline`, the marker around the request loop. Select it, zoom to its duration and clear the search.

</details>

![Figure 1 — Device compute gaps with per-request reads in the MLP](./figures/trace_01.png)

<p align="center"><strong>Figure 1 — Device compute gaps with per-request reads in the MLP</strong></p>

**Reading the trace.** Click `scalar_sync_case_baseline` in box 1 and read `16ms895us930ns` under Wall Duration. The same marker has `compute.case_duration_us` of 16895.93 μs, shown as **16.90 ms**. In box 2, `Free` intervals separate short `Computing` events. The analyzer merges overlapping compute intervals. Dividing their total (`compute.compute_union_duration_us`, 323.18 μs) by 16895.93 μs gives **1.91%**. The gaps alone do not identify the cause.

#### 2.1.2 Identify the host calls on either side of a gap

1. **Select a gap.** In **Overlap Analysis**, move the pointer to about 7.5 ms. Press `W` to zoom in and `A` or `D` to pan. Select the long `Free` interval at that point. In **Slice Detail**, check that `Start` is 7.42468 ms and `Wall Duration` is **417.98 μs**. For a new capture, choose a long gap with a `Computing` event on each side.
2. **Mark the earlier call.** Look directly above the `Computing` event just before the gap. On **Ascend Hardware → Stream 47**, click `aclnnArgMax_CastAiCore_Cast`. Follow the pink line back to **Python → Thread 3833**. Select `aclnnArgMax` under `aten::argmax` and press `K` to mark it.
3. **Mark the next call.** Starting at the first `Computing` event after the gap, click `aclnnAddmm_MatMulCommon_MatMulV2` on Stream 47. Follow the line to `aclnnAddmm` under `aten::linear` and press `K` again. Press `S` to zoom out until both markers are visible.

![Figure 2 — Device tasks and corresponding host calls across a compute gap](./figures/mlp_free_host_markers.png)

<p align="center"><strong>Figure 2 — Reading the label between requests 16 and 17</strong></p>

**Reading the trace.** Panel 1 shows the selected gap. Panels 2 and 3 show its left and right boundaries. Follow each pink line from the lower box on Stream 47 to the upper box in Python. If a name is truncated, check **Slice Detail → Title** for `aclnnArgMax` on the left and `aclnnAddmm` on the right. In panel 4 the host reads the label before starting the next linear layer. Select `aten::item` and check **Wall Duration**. The **167.33 μs** call overlaps only part of the **417.98 μs** gap.

#### 2.1.3 Check for synchronization and copying during label reads

**Steps.** Figure 2 shows request 16. Search Timeline for `aten::item`, the event PyTorch records for `.item()`. Select the **first** match for Figures 3 and 4.

![Figure 3 — The first of 32 label reads](./figures/trace_02.png)

<p align="center"><strong>Figure 3 — The first of 32 label reads</strong></p>

**Reading the trace.** Box 1 shows `1 / 32`. In box 2, the first `aten::item` has a Wall Duration of 115.32 μs and a Self Time of 6.88 μs. Click the child call `aten::_local_scalar_dense` below it. This call accounts for the remaining 108.44 μs. Clear the search and inspect the same time range on the CANN lane with the same thread ID.

![Figure 4 — Stream synchronization and copy within a single label read](./figures/trace_04.png)

<p align="center"><strong>Figure 4 — Stream synchronization and copy within a single label read</strong></p>

**Reading the trace.** Box 1 shows the first `aten::item` from Figure 3 (115.32 μs). In the CANN lane beneath it, select `AscendCL@aclrtSynchronizeStreamWithTimeout` and `AscendCL@aclrtMemcpy` in box 2 in turn. Their Wall Durations give **18.23 μs** waiting and **37.64 μs** copying. Both fall within this read.

**Checking all 32 reads**　Open `traces.scalar_sync_case_baseline.readback` in `reference_analysis.json` or, for new captures, `mlp_analysis.json`. This section tracks waits and copies during label reads on the main thread.

| Field | What it counts | Reference value |
| --- | --- | ---: |
| `item_count` | Main-thread `aten::item` calls inside the marker | 32 |
| `items_with_wait_then_copy` | Calls containing a completed stream wait followed by a completed copy on that thread | 32 |

The matching counts show that every read includes the sequence in Figure 4. Since the next prediction does not depend on the current label, we can group the reads.

### 2.2 Start optimizing: Collect several labels at once

**Change.** The window size W is the number of labels to accumulate before reading them back. For 10 requests and W=4, collect four labels after request 4, four after request 8 and the remaining two after the loop. Ten individual forward passes now need just three transfers. Batch size controls inputs per forward pass. W controls labels per transfer.

<details>
<summary>Compare the two branches of collect()</summary>

With `window == 0`, Python reads each label immediately. A positive window retains only labels. Clearing `pending` after each transfer prevents duplicate reads and releases the list's references to previous tensors.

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

**Check.** Import `reference/traces/deferred/trace_view.json` (or use `captures.deferred.path` for new captures). Search for `scalar_sync_case_deferred` and zoom to about 19 ms as in Figure 1. The 32 profiled requests do not fill the 256-label window. The final `if pending` collects all 32 labels once.

![Figure 5 — MLP request interval and final copy with windowed reads](./figures/trace_05.png)

<p align="center"><strong>Figure 5 — MLP request interval and final copy with windowed reads</strong></p>

**Reading the trace.** Select `scalar_sync_case_deferred` in box 1 and read `10ms676us960ns` under Wall Duration. Its `compute.case_duration_us` is 10676.96 μs, or **10.68 ms**, down from 16.90 ms in Figure 1. Click `AscendCL@aclrtMemcpy` in box 2 to read its **44 μs** Wall Duration. Compare `event_counts` across both traces. Copies fall from 32 to one while `aclnnAddmm_MatMulCommon_MatMulV2` stays at 64. The single copy takes longer than in Figure 4 but runs only once.

| Trace with 32 requests | Per-request reads | Windowed reads |
| --- | ---: | ---: |
| Main-thread stream waits / duration | 32 / 585.31 μs | 1 / 18.16 μs |
| Main-thread label copies / duration | 32 / 1365.81 μs | 1 / 44.00 μs |
| Total gaps between device computations | 16.049 ms | 9.641 ms |

The matrix multiplication count stayed the same. The gaps between compute tasks shortened by **6.41 ms** in total. Next, compare throughput over 256 requests with profiling off.

| Small MLP on 910B3, 256 requests | Median group duration (ms) | Throughput (requests/s) |
| --- | ---: | ---: |
| Per-request reads | 83.442 | 3068.01 |
| W=256 | 55.064 | **4649.10** |

**Optimization results.** Without profiling, MLP throughput rises **51.5%** and group duration falls **34.0%**. All labels match. Now apply the same change to ResNet50.

<details>
<summary>Inspect the seven MLP timing rounds and compute gaps</summary>

| Round | Execution order | Baseline (ms) | Deferred (ms) |
| --- | --- | ---: | ---: |
| 1 | baseline → deferred | 84.410617 | 55.064479 |
| 2 | deferred → baseline | 84.933207 | 55.906633 |
| 3 | baseline → deferred | 82.720720 | 53.892670 |
| 4 | deferred → baseline | 83.441662 | 54.736483 |
| 5 | baseline → deferred | 87.448907 | 54.542181 |
| 6 | deferred → baseline | 81.916337 | 55.311473 |
| 7 | baseline → deferred | 83.396101 | 55.162130 |

The [analyzer](./analyze_npu_scalar_trace.py) clips device compute tasks to the markers in Figures 1 and 5 and merges overlapping or touching intervals across streams. Dividing their combined duration by the marker duration gives the compute busy fraction in this capture. Gaps between merged intervals exclude leading and trailing gaps.

| Metric, 32-request trace | Baseline | Deferred |
| --- | ---: | ---: |
| Case duration | 16.89593 ms | 10.67696 ms |
| Included compute tasks | 160 | 161 |
| Compute union duration | 323.18 μs | 340.82 μs |
| Compute busy fraction within this capture window | 1.91% | 3.19% |
| Case time outside compute intervals | 16.57275 ms | 10.33614 ms |
| Internal gap count | 159 | 160 |
| Total internal gap duration | 16.04908 ms | 9.64054 ms |
| Median internal gap | 85.50 μs | 73.39 μs |
| Maximum internal gap | 444.30 μs | 161.88 μs |
| Leading gap | 180.68 μs | 204.56 μs |
| Trailing gap | 342.99 μs | 491.04 μs |

The extra device task concatenates labels. The busy fraction measures time covered by compute tasks, not hardware compute utilization.

</details>

## 3. Profiling and optimizing ResNet50

### 3.1 Test windowed reads on the full network

**Steps.** Run the `resnet` stage on a 910B4 at default precision as described in Section 3 of the reproduction guide. Compare `item` and `window_256` in `variants` in `resnet_run/resnet/report.json`. For offline review, use `reference/reports/resnet50_window_report.json`.

| ResNet50, 256 images | Median group duration (ms) | Throughput (images/s) |
| --- | ---: | ---: |
| Per-request reads (original baseline) | 2101.733 | 121.80 |
| W=256 | 2064.654 | 123.99 |

**Optimization results.** Windowed reads saved about 37 ms per group (**1.76%**) and raised throughput by **1.80%**. Why was the gain so much smaller than the 51.5% seen on the MLP? Both the model and device differ between experiments. Compare the two ResNet50 traces to examine the cost of label reads within the network.

### 3.2 Compare four forward passes

**Approach.** Compare main-thread waits first, then look for recurring device tasks. Figures 6–10 use the `tuning` stage with fixed precision so we can compare class scores after changing the network.

**Selecting a trace.** Open `trace_view.json` in the listed directory under `reference/traces/`. For new captures, find the configuration under `captures` in `tuning_run/tuning/report.json` and resolve its `path` relative to the report directory. Import the file into Insight and search for the marker in the last column.

| Figures | Configuration | Reference directory | Timeline marker |
| --- | --- | --- | --- |
| 6, 8 | `item` | `resnet50_item` | `resnet50_case_item` |
| 7, 10 | `deferred` | `resnet50_deferred` | `resnet50_case_deferred` |
| 9, 10 | `conv_bn` | `resnet50_conv_bn` | `resnet50_case_conv_bn` |

<details>
<summary>Open the traces recorded with the same precision settings</summary>

Open the per-request (`item`) and windowed (`deferred`) traces first. Zoom to about 65 ms to show the full marker. Each capture covers four images.

All configurations store weights and inputs in 32-bit floating point (FP32) and disable the HF32 acceleration options for convolution and matrix multiplication to keep arithmetic precision consistent. Initialization and parameter changes take place before timing.

```python
torch.npu.conv.allow_hf32 = False
torch.npu.matmul.allow_hf32 = False
torch.npu.set_option({'ACL_PRECISION_MODE': 'must_keep_origin_dtype'})
```

</details>

![Figure 6 — Four ResNet50 forward passes with per-request reads](./figures/trace_06.png)

<p align="center"><strong>Figure 6 — Four ResNet50 forward passes with per-request reads</strong></p>

**Reading the trace.** Search `resnet50_item` for `resnet50_case_item` and click the marker in box 1. At bottom left, `Title` matches the marker and `Wall Duration` reads `52ms183us70ns`, or **52.18 ms** for four passes. The 67.1 ms at the top is the visible time range. At bottom right, `compute.case_duration_us` confirms **52183.07 μs**. Box 2 shows four groups of tasks. The `device_family_table.batch_norm.count` field records 212 batch normalization (BN) tasks.

![Figure 7 — Four ResNet50 forward passes with windowed reads](./figures/trace_07.png)

<p align="center"><strong>Figure 7 — Four ResNet50 forward passes with windowed reads</strong></p>

**Reading the trace.** Click `resnet50_case_deferred` in box 1 and read `54ms923us10ns` under Wall Duration. Its `compute.case_duration_us` is 54923.01 μs, or **54.92 ms**. Four dense groups remain in box 2. Compare `main_thread_runtime_sync_union_us` for Figures 6 and 7. Main-thread synchronization falls from 83.81 to 32.58 μs. Yet `device_family_table.batch_norm.count` stays at 212.

**Interpretation.** Across four passes, windowed reads save 51.23 μs of main-thread synchronization but leave the convolutions and all 212 BN tasks unchanged. This helps explain the smaller throughput gain on ResNet50. The MLP and ResNet50 runs used different devices, so compare each model against its own baseline.

<details>
<summary>Identify recurring work in the analysis output</summary>

In `resnet_analysis.json` or `reference_analysis.json`, compare `device_family_table` for device tasks, `host.operator_families_inclusive_union_us` for host calls and `main_thread_runtime_sync_union_us` for synchronization. Host calls can nest and the device can run concurrently with the host. Adding these rows would double-count time.

| Initial check (four requests, ms) | item | Window collection | Implication |
| --- | ---: | ---: | --- |
| Host convolution-family union | 12.336 | 12.872 | Convolution calls remain after collection changes |
| Host BatchNorm-family union | 13.584 | 14.478 | Inspect its children and device tasks |
| Host scalar/concat/transfer-family union | 0.430 | 0.381 | These calls are not the largest Host family in this trace |
| Main-thread CANN synchronization union | 0.084 | 0.033 | Synchronization falls but does not explain the main network overhead |
| Device BatchNorm union | 2.904 | 2.897 | Both contain 212 tasks; windows do not remove network BN tasks |

</details>

### 3.3 Start optimizing: Fold batch normalization into convolution for inference

Convolution uses filters to extract features. The BN layer that follows scales and shifts each output channel. Inference uses fixed means and variances, so we can calculate the scale and offset in advance. First check whether BN runs as a separate device task.

**Steps.** In `resnet50_item` from Figure 6, select the first `aten::batch_norm` match. Follow the link to the Ascend Hardware lane and click the device task to open Slice Detail.

![Figure 8 — A Python batch normalization call and its device task](./figures/trace_08.png)

<p align="center"><strong>Figure 8 — A Python batch normalization call and its device task</strong></p>

**Reading the trace.** Follow the pink link below `aten::batch_norm` in box 1 to the device task in box 2. At bottom left, `Title` shows `aclnnBatchNorm_BNInfer_BNInfer`. Its `Wall Duration` is `30us700ns` (**30.70 μs**) for this execution. Search the same trace for the full task name. The `1 / 212` counter at bottom right identifies the first of 212 matches.

**Change.** Before inference, multiply each channel's convolution weights by the BN scale and incorporate the shift into the bias. Convolution now produces the adjusted output directly. This transformation is called Conv–BN folding. For example, if a convolution returns 3x + 1 and BN doubles it and adds 4, a single convolution can return 6x + 6 directly. In `reports/resnet50_optimization_report.json`, the `conv_bn` entry in `variants` records 53 pairs in `folded_conv_bn_pairs`. Before folding, four images account for 53 × 4 = 212 BN tasks, matching Figure 6.

<details>
<summary>Folding formula and implementation</summary>

[fold_conv_bn()](./npu_scalar_sync.py) calls `fuse_conv_bn_eval()` in `eval()` mode and replaces BN with `Identity`, which returns its input unchanged. Each output channel c has weights W and a bias b, an added constant. Use b=0 when absent. Gamma and beta are the BN scale and offset. The stored mean and variance are running_mean and running_var. A small constant eps prevents division by zero. Primes indicate folded parameters.

```text
scale[c] = gamma[c] / sqrt(running_var[c] + eps)
W'[c] = W[c] * scale[c]
b'[c] = beta[c] + (b[c] - running_mean[c]) * scale[c]
```

Training uses batch statistics, so these fixed coefficients do not apply.

</details>

**Check.** Select the folded `conv_bn` configuration in the table in Section 3.2. Import `reference/traces/resnet50_conv_bn/trace_view.json`, search Timeline for `resnet50_case_conv_bn` and zoom to about 65 ms for comparison with Figure 7.

![Figure 9 — Four forward passes with windowed reads and Conv–BN folding](./figures/trace_09.png)

<p align="center"><strong>Figure 9 — Four forward passes with windowed reads and Conv–BN folding</strong></p>

**Reading the trace.** Click `resnet50_case_conv_bn` in box 1 and read `30ms837us490ns` under Wall Duration. Its `compute.case_duration_us` is 30837.49 μs, or **30.84 ms**, down from 54.92 ms in Figure 7. Device activity in box 2 ends earlier. Check the annotated BN count against the task name from Figure 8.

![Figure 10 — Search for the original BN device task after folding](./figures/trace_10.png)

<p align="center"><strong>Figure 10 — Search for the original BN device task after folding</strong></p>

**Verification.** Search for `aclnnBatchNorm_BNInfer_BNInfer` in both traces. Box 1 shows `1 / 212` before folding. Box 2 shows `The search result is empty.` after folding. Compare `device_family_table` for Figures 7 and 9. Before folding, `batch_norm.count` is 212. The folded table omits `batch_norm` because it lists only observed task families, so the figure shows zero. Both tables retain `convolution.count` of 212. Folding removes the separate BN tasks while preserving convolutions.

## 4. ResNet50 throughput and output validation

We compare three configurations from the fixed-precision experiment. All three use the same inputs and initial weights on the same 910B4. Execution order varies randomly each round. Use this run’s per-request baseline because Section 3.1 used the framework’s default precision.

| Configuration | Images/s | Median group duration (ms) | Min to max over seven rounds (ms) |
| --- | ---: | ---: | ---: |
| Per-request reads (fixed precision baseline) | 123.02 | 2080.942 | 2056.193–2107.287 |
| Windowed reads | 125.14 | 2045.630 | 2032.814–2140.519 |
| **Windowed reads + Conv–BN folding** | **207.02** | **1236.587** | **1207.946–1315.591** |

![Figure 11 — Group duration and device task counts for three configurations](./figures/resnet50_tuning_comparison.png)

<p align="center"><strong>Figure 11 — Group duration and device task counts for three configurations</strong></p>

**Reading the chart.** Box 1 shows the shortest duration for windowed reads with folding. In `reports/resnet50_optimization_report.json`, find `item`, `deferred` and `conv_bn` under `variants`. Bars show `median_ms` and whiskers span the minimum and maximum of `timings_ms`. Check `device_family_table` as in Figure 10. Separate BN tasks drop to zero in box 2 while the convolution count (Conv) stays at 212.

**Optimization results.** Dividing 256 by each median in seconds gives **123.02 and 207.02 images/s**. Relative to the fixed-precision baseline, throughput rises **68.28%** (2080.942 / 1236.587 − 1) and duration falls **40.58%** (1 − 1236.587 / 2080.942). Relative to windowed reads alone, duration falls **39.55%** (1 − 1236.587 / 2045.630).

**Output check.** All three configurations agree on all 256 labels. Each image has 1,000 class scores (logits), for 256,000 comparisons. The largest absolute difference after folding is about 0.0000763. Folding changes arithmetic order and can introduce small rounding differences. All 256,000 scores satisfy the bound: absolute difference ≤ 0.0001 + 0.0001 × absolute baseline score.

## 5. Reproduction checks

| Check | Evidence | Reference result |
| --- | --- | --- |
| Host waits during label reads | Figures 2 to 4 and `readback` | Each of 32 reads contains a wait followed by a copy |
| Forward pass count | Figures 1 and 5 and `event_counts` | Copies fall from 32 to one while matrix multiplications remain at 64 |
| Separate BN tasks after folding | Figures 8 to 10 and `device_family_table` | BN falls from 212 to zero while convolutions remain at 212 |
| Group throughput and output consistency | Section 4 and `variants` in `tuning/report.json` | `conv_bn` has higher throughput than `item`, identical labels and scores within tolerance |

If counts differ, check the number of profiled requests and selected marker. If throughput differs, check the device, precision settings and number of rounds. Compare both variants on the same device.

## 6. References

- [Running the case, preparing weights and checking archived traces](./NPU_Scalar_Sync_Reproduction_EN.md)
- [Timeline lanes and controls](../../../en/best_practices/Timeline_Common_Lanes_and_Interface.md)
- [Cube-Vector fusion operator analysis](../../../en/best_practices/Operator_Fusion_Analysis.md)
- [Tracking retained tensors during ResNet50 training](../../../en/best_practices/pytorch_snapshot_memory_leak_optimization.md)
