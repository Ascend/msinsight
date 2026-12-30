# 分组 GEMM 算子编译、采集与复现说明

对应案例：《[基于 MindStudio Insight 的 DeepSeek-V2-Lite 分组 GEMM 算子调优](./DeepSeek_V2_Lite_DeepGEMM_L2_Hint_Analysis.md)》。直接使用[固定的专家计数](./route-counts.json)，不需要模型权重、分词器或完整模型脚本。从 msInsight 仓库根目录开始，在同一个 Bash 会话中执行下列命令。

## 1. 确认输入和软件环境

计数来自 `deepseek-ai/DeepSeek-V2-Lite` 的 `604d5664dddd88a0433dbae533b7fe9472482de0`，输入为 512 个 Token，Token IDs 的 JSON SHA-256 为 `ef4fa1149a9747143f3bcade3ad8c8fe54f351792ea6d27684f2830e68df10b8`。在第一个 MoE 层（索引 1）记录路由器返回的专家 ID，展平后对 64 个专家做 `bincount`。复现从这些计数开始，不重建原始 Token 序列。

[探针](./deepseek_grouped_operator_probe.py)按专家编号累积布局：当前组的结束位置为起点加实际行数，下一组起点按 256 行对齐。分配上限为 32768 行，实际对齐布局为 13568 行。每个投影使用种子 `20261211 + N + K + len(projection)`，在 CPU 生成操作数，再转为 NPU BF16。两版共用相同输入。

实测为 Linux x86_64、单卡 Ascend 950PR、CANN Toolkit 和 950-ops 9.3.0-beta.1、Python 3.10、PyTorch 2.14.0+cpu、torch_npu 2.14.0、setuptools 84.2.0。先按[上游说明](https://github.com/deepseek-ai/DeepGEMM-Ascend/tree/fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7)准备依赖，激活独立 Python 环境，加载上述 Toolkit 的 `set_env.sh`。确保 `PATH`、`PYTHONPATH`、`LD_LIBRARY_PATH` 不混入其他 CANN 版本，宿主驱动库不要替换为设备侧库或 stub。确认逻辑设备 0 可独占使用。

```bash
set -eo pipefail
cd docs/zh/best_practices/DeepSeek_V2_Lite_DeepGEMM_L2_Hint_Analysis
export CASE=$PWD
npu-smi info
npu-smi info -t board -i 0
which python msprof msopprof bisheng
grep -i version "$ASCEND_HOME_PATH/share/info/msprof/version.info"
msprof op --version
python -c 'import torch, torch_npu, acl; print(torch.__version__, torch_npu.__version__, acl.get_soc_name())'
printf '%s  route-counts.json\n' 3a40bcbef21dafb27587478dfac4f7bce378e84728cddb74b420c87d26c7b18b | sha256sum -c -
```

本例系统 msProf 的版本文件显示 26.3.0，`msprof op --version` 返回 `msopprof 26.3.0`，SoC 为 `Ascend950PR_9579`。如设备映射或工具版本不同，先检查实际输出，不用 `--soc-version` 代替上板检测。工具安装参见《[msOpProf 安装指南](https://gitcode.com/Ascend/msopprof/blob/master/docs/zh/install_guide/msopprof_install_guide.md)》和《[MindStudio Insight JupyterLab 插件安装指南](../Jupyter_Plugin_Installation_Guide.md)》。

## 2. 构建两个独立版本

选择有足够空间的工作目录。`CASE`、`WORK` 和 `OUT` 请使用仅含英文字母、数字、下划线、短横线、点和斜线的绝对路径，避免 `msprof --application` 拆分参数。

```bash
WORK=$(mktemp -d "$HOME/grouped-gemm.XXXXXX")
export WORK
dg_rev=fd5d22d85e17d6b47bab5587a53cde4a7c3c7cf7
jit_rev=18fe520b0473fc45d32d2f0e86923da707de19ab
git clone https://github.com/deepseek-ai/DeepGEMM-Ascend.git "$WORK/base"
git -C "$WORK/base" checkout --detach "$dg_rev"
git -C "$WORK/base" submodule update --init --recursive
test "$(git -C "$WORK/base" rev-parse HEAD)" = "$dg_rev"
test "$(git -C "$WORK/base/third-party/deep-jit" rev-parse HEAD)" = "$jit_rev"
git -C "$WORK/base" diff --exit-code HEAD --
export CC=gcc-13 CXX=g++-13 DG_USE_LOCAL_VERSION=0 PYTHONNOUSERSITE=1 OMP_NUM_THREADS=4
export CPATH=$(python -c 'import sysconfig; print(sysconfig.get_path("include"))')
test -f "$CPATH/Python.h"
```

本例在复制源码前对 DeepJIT 做了两项共同的 x86_64 构建适配，**不属于优化补丁**。以下命令适用于同时安装了 GCC 11 和 13 的 Debian 系 x86_64 环境。先确认 `deep-jit` 子模块版本为 `18fe520b0473fc45d32d2f0e86923da707de19ab`。Bisheng 使用仅指向 GCC 11 的工具链目录，Host 编译使用 GCC 13。

```bash
test -d /usr/include/c++/11
test -d /usr/lib/gcc/x86_64-linux-gnu/11
test -d "$ASCEND_HOME_PATH/x86_64-linux/asc/include/adv_api"
mkdir -p "$WORK/gcc11/include/c++" "$WORK/gcc11/lib/gcc/x86_64-linux-gnu"
ln -s /usr/include/c++/11 "$WORK/gcc11/include/c++/11"
ln -s /usr/lib/gcc/x86_64-linux-gnu/11 "$WORK/gcc11/lib/gcc/x86_64-linux-gnu/11"
python - <<'PY'
import os
from pathlib import Path
work = Path(os.environ['WORK'])
backend = work / 'base/third-party/deep-jit/include/deep_jit/backend/ascend'
for filename, old, new in [
    ('backend.hpp', 'aarch64-linux/asc/include/adv_api', 'x86_64-linux/asc/include/adv_api'),
    ('options.hpp', '"--cce-aicore-only",', f'"--gcc-toolchain={work}/gcc11",\n                "--cce-aicore-only",'),
]:
    path = backend / filename
    text = path.read_text()
    if text.count(old) != 1:
        raise ValueError(f'Check the pinned DeepJIT source: {path}')
    path.write_text(text.replace(old, new))
PY
cp -a "$WORK/base" "$WORK/cand"
patch -d "$WORK/cand" -p1 < "$CASE/deepseek_grouped_l2_hint.patch"
(
    cd "$WORK"
    sha256sum -c - <<'HASHES'
6b57a4a4d978a437e27196ef9f3a60cba8f0d0e6bc4512a2a2c5f014175da2e4  base/csrc/jit_kernels/heuristics.hpp
32fa0f0292a5559224b2c033c4b3dcf29b01ce5591ebe402448b5c6ca820add6  cand/csrc/jit_kernels/heuristics.hpp
HASHES
)
for src in "$WORK/base" "$WORK/cand"; do
    (cd "$src" && python setup.py build_ext --inplace)
done
```

先核对两个仓库的提交，再对两版 `heuristics.hpp` 做 SHA-256 校验。校验失败时停止，不继续编译。[补丁](./deepseek_grouped_l2_hint.patch)仅应用于改版。目录标签 `tile256` 表示原版，`l2-bypass` 表示改版。后者只调整 B 的读取策略，不会全局关闭 L2 Cache。

## 3. 采集与复核

```bash
export OUT="$WORK/results-01"
bash "$CASE/collect.sh"
```

[采集脚本](./collect.sh)要求 `OUT` 不存在。重跑请换新名称。两个版本使用各自的源码路径和 JIT 缓存；探针检查加载的 `deep_gemm.__file__` 属于预期源码树。脚本按下列次序启动独立进程：

|目录（相对于 OUT）|用途|
|---|---|
|`check-*`|先分别检查有效行数值，`run.json` 应为 PASS，各投影最大相对 RMS 不超过 0.01|
|`operator-profile-abba-01/01-*` 至 `04-*`|系统 `msprof`，顺序为原、改、改、原|
|`gate-*`、`down-*`|`msprof op` 分别采集两个版本的第一条目标 Kernel，结果位于各自的 `profile` 子目录|
|`reverse/01-*` 至 `04-*`|系统 `msprof`，顺序为改、原、原、改|

在每份算子采集的 `collect.log` 核对采集成功和非零 Duration。若有 JIT Kernel JSON 解析告警，检查目标名称及四类指标是否实际生成；仅有一个非空 bin 不能说明采集成功。按下面的命令定位文件，在 MindStudio Insight 26.2.0 中逐个点击 **Import Data → visualize_data.bin → Confirm → Details**，核对 Name、Duration、Block Dim 28，再查看计算与访存视图。不要用系统采集的 `.db` 代替这个入口。

```bash
find "$OUT" -name visualize_data.bin -print
python "$CASE/audit_deepseek_grouped_operator.py" "$OUT" | tee "$OUT/audit.json"
```

[离线审计](./audit_deepseek_grouped_operator.py)只需 Python 标准库。若只做离线复算，保留上述目录结构、各进程的 `run.json`、系统 `op_summary_*.csv` 和四份算子 `visualize_data.bin` 及其同目录的 `OpBasicInfo.csv`、`Memory.csv`、`PipeUtilization.csv`、`L2Cache.csv`。脚本检查 bin 存在并读取 CSV，不能替代在 MindStudio Insight 中导入数据进行验证。

`audit.json` 中的 `ABBA`、`BAAB` 是两组运行顺序，`combined` 在同一次采集内按版本合并，每版 4 个进程等权平均。对照正文第 5.4、5.5 节时，分别查看以下字段：

| 字段 | 统计范围 |
| --- | --- |
| `combined.first_call_mean_us` | 每个进程中 gate、up、down 的首次调用，即 135 条目标记录中的第 1、46、91 条，按版本和投影求均值。 |
| `combined.mean_us` | 每个投影去掉前 5 次预热后，保留 40 次 `Task Duration(us)` 计算均值，再按版本汇总。 |
| `combined.baseline_us`、`combined.candidate_us`、`combined.reduction_percent` | 仅用上一行的三个投影均值计算两版合计及降幅。 |
| `gate-*`、`down-*` 下的 `duration_us` | `msprof op` 单次回放时长，不参与降幅计算。 |

`run.json` 中的 `wall_ms_40_calls` 不用于计算设备耗时降幅。独立复验时换用新的 `OUT`，重复第 3 节的采集和复算，分别查看两次输出，不合并不同实验的记录。数值随运行环境波动，不以复现到特定百分比作为正确性条件。
