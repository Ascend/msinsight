# Reproduce the Ascend A2 inference tuning case

[Tuning case](./NPU_Scalar_Sync_EN.md) · [中文](./NPU_Scalar_Sync_Reproduction.md)

To inspect the reference traces, download the files and set the paths in Section 1.1, then go to Section 5. To measure on an NPU, follow Sections 1 to 3 in order.

## 1. Obtain the code, environment and models

### 1.1 Get the code and choose the environment

<details>
<summary>Get the repository and set working paths</summary>

Clone the official MindStudio Insight repository to obtain the complete case directory:

```bash
git clone --depth 1 https://gitcode.com/Ascend/msinsight.git msinsight
cd msinsight
```

Before the case is merged, check out the review version of PR #1325 in that clone:

```bash
git fetch --depth 1 origin refs/merge-requests/1325/head
git checkout --detach FETCH_HEAD
```

Set the working paths from the repository root:

```bash
export CASE_DIR="$PWD/docs/zh/best_practices/NPU_Scalar_Sync"
export WORK_DIR="$HOME/npu_sync_work"
export PYTHON=python3
mkdir -p "$WORK_DIR"
```

If the NPU instance cannot download the repository, check out the same revision on a machine that can reach the official repository. From its root, run `git -c core.autocrlf=false archive --format=tar -o pr1325-case.tar HEAD docs/zh/best_practices/NPU_Scalar_Sync`. Transfer and extract the archive on the instance, then set `CASE_DIR` from the extracted root. `core.autocrlf=false` preserves Linux line endings in the launcher.

Use one A2 device on Linux. Install the matching driver and CANN, then run `npu-smi info` to check the device. Use the 910B4 column for the full workflow. To compare with the 910B3 reference numbers, run the MLP separately in the environment in the left column.

| Component | Synchronization and performance comparison | Window, scale, network and memory measurements |
| --- | --- | --- |
| Device | Ascend 910B3, 64 GB | Ascend 910B4 |
| Driver | 25.5.0 | 25.5.2 |
| CANN | 8.5.2 | 9.1.0 |
| Python | 3.11.4 | 3.10.12 |
| PyTorch | 2.7.1+cpu | 2.7.1+cpu |
| torch_npu | 2.7.1.post4 | 2.7.1.post8 |
| TorchVision | — | 0.22.1 for ResNet50 |
| Structural comparison precision | — | Convolution/Matmul HF32 disabled; `must_keep_origin_dtype` |

</details>

### 1.2 Install Python dependencies and check the device

<details>
<summary>Install dependencies and check the device</summary>

The commands below use Python 3.10.12 on 910B4. If matching PyTorch and torch_npu packages are already installed, start at the line that installs the case requirements. See the [installation instructions](https://pypi.org/project/torch-npu/2.7.1.post8/) for CANN compatibility.

On an instance with only system Python, first create a virtual environment with pip. On Ubuntu 22.04, if `ensurepip` is missing, use the system package manager to install `python3.10-venv` for the matching interpreter before creating the environment. For an existing compatible environment, point `PYTHON` to its interpreter.

```bash
python3 -m venv "$WORK_DIR/venv"
export PYTHON="$WORK_DIR/venv/bin/python"
"$PYTHON" -m pip --version
```

```bash
# Install the framework in a fresh 910B4 Python environment.
if [ "$(uname -m)" = aarch64 ]; then
  "$PYTHON" -m pip install 'torch==2.7.1'
else
  "$PYTHON" -m pip install 'torch==2.7.1+cpu' 'torchvision==0.22.1' --index-url https://download.pytorch.org/whl/cpu
fi
"$PYTHON" -m pip install 'torch_npu==2.7.1.post8'
"$PYTHON" -m pip install -r "$CASE_DIR/npu_scalar_sync_requirements.txt"

# For a nondefault CANN installation, provide its actual set_env.sh path.
# export CANN_SET_ENV=/your/cann/path/set_env.sh
bash "$CASE_DIR/run_npu_scalar_sync.sh" check
```

The launcher loads CANN before importing the framework, including the dynamic-library paths required by `libhccl.so`. `PYTHON` may point to an existing environment's absolute interpreter path. A successful check prints framework versions, the device and `tensor_smoke_value: 1.0`. Computation uses logical `npu:0`; select a different physical device through the server's device-visibility settings first.

</details>

### 1.3 Save weights and inputs

<details>
<summary>Generate weights, inputs and the asset manifest</summary>

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" prepare --output "$WORK_DIR/assets"
```

The MLP has two Linear layers with a ReLU between them. The script uses `torchvision.models.resnet50(weights=None)` to build the network without downloading pretrained weights and initializes the models with seed 20261022. It saves the initial weights and test inputs in separate `.pt` files for reuse across variants.

| Model | Input/hidden/output dimensions | Parameters | Use |
| --- | --- | ---: | --- |
| small | 256 / 512 / 64 | 164,416 | Synchronization, performance and window selection |
| medium | 1024 / 2048 / 256 | 2,623,744 | Window and scale comparison |
| large | 4096 / 4096 / 1024 | 20,976,640 | Window and scale comparison |
| ResNet50 | Input `[1,3,224,224]`, 1000 output classes | 25,557,032 | Complete-network inference comparison |

The command saves weights and inputs for all four models:

```text
assets/
├── small_weights.pt          # CPU state_dict
├── small_inputs.pt           # [256,1,256], batch one per request
├── medium_weights.pt / medium_inputs.pt
├── large_weights.pt / large_inputs.pt
├── resnet50_weights.pt       # full ResNet50 CPU state_dict
├── resnet50_inputs.pt        # [256,1,3,224,224]
└── assets.json              # seed, shapes, weight origin and SHA-256
```

Every variant loads the same saved assets and verifies their hashes first. Modified files are rejected. Model loading, input transfer and parameter folding are outside performance timing. Models use float32, `eval()` and `inference_mode()`.

To use an existing local ResNet50 checkpoint, prepare a separate asset directory:

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" prepare \
  --resnet-checkpoint /absolute/path/resnet50_state_dict.pt \
  --output "$WORK_DIR/custom_assets"
```

Supply a standard TorchVision ResNet50 `state_dict`, a mapping from parameter and buffer names to tensors. The runner uses `weights_only=True` and strict key/shape checking. Point every subsequent `--assets` argument to this new directory and repeat the baseline.

</details>

## 2. Run the MLP baseline and window variant

<details>
<summary>Run the MLP and capture traces</summary>

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage baseline \
  --assets "$WORK_DIR/assets" --output "$WORK_DIR/mlp_run"
find "$WORK_DIR/mlp_run" -name trace_view.json
```

This compares per-request `.item()` with one collection per 256 requests. Defaults are three warmup and seven timed rounds, randomized configuration order, and complete label checks. Timing includes forward, ArgMax and final collection with synchronized boundaries. Separate CPU/NPU profiling captures 32 requests after timing.

```text
mlp_run/baseline/
├── report.json
├── baseline/.../trace_view.json    # scalar_sync_case_baseline
└── deferred/.../trace_view.json    # scalar_sync_case_deferred
```

Record the two `median_ms` values and `labels_equal` before investigating the cause below. Reports also contain environment details, asset hashes, execution order, memory records and trace paths. Use a fresh output directory for each run; existing results are never overwritten.

`capture_case()` synchronizes first, enables CPU/NPU activities at Level1, and runs one profiling warmup followed by one active capture. `record_function()` adds `scalar_sync_case_baseline` / `scalar_sync_case_deferred` around the request loop, including collection and the final synchronization. These are manually added experiment markers. Locate that scope first, then investigate waits inside it. `--profile-requests` sets the request count per trace and must be at most `--requests`. If omitted, the runner captures up to 32 MLP or four ResNet50 requests, capped by the timed workload size. Each entry in `report.json` under `captures` records the actual `requests` count.

Summarize both MLP captures to compare collection counts and compute gaps.

```bash
"$PYTHON" "$CASE_DIR/npu_scalar_sync.py" analyze "$WORK_DIR/mlp_run/baseline" \
  --output "$WORK_DIR/mlp_analysis.json"
```

Open `traces.scalar_sync_case_baseline.readback` in the output. Compare `item_count` with `items_with_wait_then_copy`. Both are 32 in the reference baseline. In the deferred capture, check that `copy_count` is 1. A null `readback` means the thread or CANN process metadata needed for matching is missing. Inspect the timeline manually in that case.

</details>

## 3. Run the ResNet50 window and structural comparisons

The `resnet` stage tests window sizes at default precision. The `tuning` stage uses fixed precision and a fresh baseline. Read `variants[].throughput_requests_per_second` for images/s in each new report. Use `captures` to locate traces. For example, the window sweep uses the key `window_256` for a trace in the `deferred` directory.

<details>
<summary>Run, capture and import into Insight</summary>

Run the window comparison and summarize the item and W=256 captures. It writes `resnet_run/resnet/report.json`.

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage resnet \
  --assets "$WORK_DIR/assets" --output "$WORK_DIR/resnet_run"
find "$WORK_DIR/resnet_run" -name trace_view.json
```

```bash
"$PYTHON" "$CASE_DIR/npu_scalar_sync.py" analyze "$WORK_DIR/resnet_run/resnet" \
  --output "$WORK_DIR/resnet_window_analysis.json"
```

Run the fixed-precision comparison. Select `item`, `deferred` and `conv_bn` from `variants` in the order shown in Figure 11.

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage tuning \
  --assets "$WORK_DIR/assets" --output "$WORK_DIR/tuning_run"
```

Open `tuning_run/tuning/report.json`. Check each variant's `labels_equal`, then `logits.logits_allclose`, `logits.values_compared` and `logits.max_absolute_difference`. Defaults compare all 256,000 logits; a label mismatch or failure at `rtol=atol=1e-4` stops the run. Compare seven-round medians only after these checks pass.

```bash
"$PYTHON" "$CASE_DIR/npu_scalar_sync.py" analyze "$WORK_DIR/tuning_run/tuning" \
  --output "$WORK_DIR/resnet_analysis.json"
```

Resolve each `path` under `captures` relative to the report directory. For example, import the file at `captures.conv_bn.path` and search for `resnet50_case_conv_bn`. Section 3.2 of the case maps the other configurations to markers. Set up Insight 26.2.0 using the [installation guide](../../../en/install_guide/mindstudio_insight_install_overview.md), then follow the figures in the [Tuning case](./NPU_Scalar_Sync_EN.md). Use an absolute path accessible to a remote backend.

</details>

## 4. Select a window size and check single-request overhead

<details>
<summary>Run window, scale and single-request comparisons</summary>

For MLP model-size and window comparisons, run the following stage. It compares item and W=1/4/16/64/256 for each model and writes `matrix_run/windows/{small,medium,large}/report.json`:

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage windows \
  --assets "$WORK_DIR/assets" --output "$WORK_DIR/matrix_run"
```

To execute all previous stages consecutively using the same implementation:

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage all \
  --assets "$WORK_DIR/assets" --output "$WORK_DIR/all_run"
```

For an installation/path smoke test, use a separate directory with `prepare --requests 8`, then `run --requests 8 --warmups 1 --repeats 1 --memory-repeats 1 --release-groups 2 --profile-requests 2`; keep the other arguments from the full command. The performance tables use the full 256-request, seven-round experiments.

Use a separate output directory for the single-request comparison.

```bash
bash "$CASE_DIR/run_npu_scalar_sync.sh" run --stage baseline --requests 1 \
  --repeats 2 --profile-requests 1 --assets "$WORK_DIR/assets" --output "$WORK_DIR/edge_run"
```

The `analyze` command finds `trace_view.json` files and keys results by case marker. It needs neither an NPU nor third-party Python packages. Inspect MLP `event_counts`, `readback` and `compute`; ResNet50 also reports `host.operator_families_inclusive_union_us`, `device_family_table` and main-thread runtime statistics. Do not combine repeated runs with duplicate markers in one input directory.

</details>

## 5. Replay reference evidence without an NPU

<details>
<summary>Unpack, analyze and run offline tests</summary>

Get the full case directory as shown in Section 1.1 and keep `figures/` beside the scripts. The unpack command joins the two archive parts beside the scripts. The tests also read the five archived ResNet50 JPEG screenshots from `figures/` to verify their hashes. These commands use the Python standard library.

```bash
python3 "$CASE_DIR/npu_scalar_sync.py" unpack --output "$WORK_DIR/reference"
python3 "$CASE_DIR/npu_scalar_sync.py" analyze "$WORK_DIR/reference/traces" \
  --output "$WORK_DIR/reference_analysis.json"
python3 -m unittest discover -s "$CASE_DIR" -p test_npu_scalar_sync.py -v
```

Import each extracted configuration's `trace_view.json` into Insight:

```text
reference/
├── traces/{baseline,deferred,resnet50_item,...}/trace_view.json
├── reports/     # original timing, windows, memory, analysis and screenshot reports
└── sources/     # source archives from the measured runs
```

`reference_analysis.json` summarizes two MLP traces and five ResNet50 traces. Compare the event counts, compute gaps and tasks with the [Tuning case](./NPU_Scalar_Sync_EN.md). Timed results are under `reports/`.

`reports/report.json` contains the 910B3 MLP run; `window_matrix_report.json` contains the MLP matrix; `resnet50_window_report.json` contains the network window experiment; `resnet50_optimization_report.json` contains the fixed-precision comparison. Gap, trace-summary and screenshot reports retain their original names. Original traces and reports are unchanged. New reports record the unified runner's own source hash. Tests verify trace/image hashes, interval accounting and the collection/timing/memory/folding helpers against measured source archives.

The command below prints marker durations, individual event durations and timing results by figure. For Figure 2, follow the two task links in Insight. The command finds the longest Free interval overlapping the 16th label read in the reference trace. Check the search result in Figure 10 against the BN count for `conv_bn` in the Figure 11 output.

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

## 6. Files and implementation entry points

All required files are in this case directory; no other project code is imported.

| File | Purpose |
| --- | --- |
| [run_npu_scalar_sync.sh](./run_npu_scalar_sync.sh) | Load CANN, select Python and forward the command |
| [npu_scalar_sync.py](./npu_scalar_sync.py) | Check, prepare assets, measure/profile stages and unpack reference evidence |
| [analyze_npu_scalar_trace.py](./analyze_npu_scalar_trace.py) | Analyze APIs, Host calls and device compute/gap intervals offline |
| [npu_scalar_sync_requirements.txt](./npu_scalar_sync_requirements.txt) | Case dependencies |
| [test_npu_scalar_sync.py](./test_npu_scalar_sync.py) | CPU-only analysis and provenance tests |
| [Evidence part 001](./npu_scalar_sync_evidence.tar.xz.001), [part 002](./npu_scalar_sync_evidence.tar.xz.002) | Original traces, reports and measured sources; automatically joined by unpack |

Use this mapping to find each change within the unified implementation:

| Stage or question | Implementation | Verification material |
| --- | --- | --- |
| Models, weights and inputs | `build_model()`, `prepare()`, `load_assets()` | `assets.json` and saved `.pt` files |
| Per-request and window collection | `collect()`; `baseline`, `windows`, `resnet` stages | Stage reports with timing, labels and memory records |
| BN folding | `fold_conv_bn()`, `check_logits()` in the `tuning` stage | Compare durations and complete logits before and after folding |
| Timing and capture boundaries | `timing_trial()`, `capture_case()` | Unprofiled timing and separate `trace_view.json` files |
| Candidate selection and verification | `analyze` invokes the trace analysis script | Host call tables, device tasks and compute interval unions |

## 7. Troubleshooting

| Observation | Check |
| --- | --- |
| `libhccl.so` or framework import fails | Run the launcher with the correct CANN_SET_ENV and PYTHON, then check framework/CANN compatibility |
| torchvision import fails | Install the documented 0.22.1 pairing; avoid an unrelated CUDA build |
| Output directory exists | Use a new directory; previous evidence is intentionally retained |
| Asset checksum differs | Prepare a fresh asset directory and repeat every variant from it |
| Target API is missing | Verify software versions and the case marker, then inspect equivalent Scalar, Copy or Stream Sync calls |
| item disappears but no final copy remains | Check window collection and trailing labels; compare complete outputs |
| Fewer synchronizations without a shorter group duration | Compare window sizes and concatenation costs; inspect device computation within the loop |
| Post-group allocated memory keeps increasing | Check that `pending` is cleared and device references do not survive windows |
| The next request needs the current label | Read the label at its point of use and retain the synchronization required by that dependency |

The [ResNet50 memory case (Chinese)](../pytorch_snapshot_memory_leak_optimization.md) saves Host scalars to release long-lived references to device tensors. This case retains labels within a window and clears device references after transfer, addressing both read frequency and reference lifetime.
