#!/usr/bin/env bash
# Run after activating the matching Python and CANN environments.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
: "${WORK:?Set WORK to the absolute directory containing base and cand}"
: "${OUT:?Set OUT to a new absolute output directory}"
if [[ $WORK != /* || $OUT != /* || $here$WORK$OUT =~ [^a-zA-Z0-9_./-] ]]; then
    printf 'Use simple absolute paths for msprof --application.\n' >&2
    exit 1
fi
export PYTHONNOUSERSITE=1 OMP_NUM_THREADS=4 DG_USE_LOCAL_VERSION=0

collect() (
    local mode=$1 variant=$2 dest=$OUT/$3 src filter
    case $variant in
        tile256) src=$WORK/base ;;
        l2-bypass) src=$WORK/cand ;;
        *) exit 1 ;;
    esac
    export PYTHONPATH="$src${PYTHONPATH:+:$PYTHONPATH}" DG_JIT_CACHE_DIR="$OUT/cache-$variant"
    local probe=(python "$here/deepseek_grouped_operator_probe.py" --operator-source "$src" --variant "$variant" --output "$dest/run.json")
    mkdir "$dest"
    case $mode in
        check) "${probe[@]}" ;;
        gate|down)
            filter='*bf16_gemm_impl*'
            if [[ $mode == down ]]; then filter='*bf16_gemm_impl*ELj2048ELj1408*'; fi
            msprof op --output="$dest/profile" --kernel-name="$filter" \
                --aic-metrics=BasicInfo,PipeUtilization,L2Cache,Memory \
                --replay-mode=kernel --launch-count=1 "${probe[@]}" >"$dest/collect.log" 2>&1
            ;;
        system)
            msprof --output="$dest/profile" --application="${probe[*]}" \
                --task-time=on --aicpu=off --runtime-api=off >"$dest/collect.log" 2>&1
            ;;
    esac
    test -s "$dest/run.json"
)

mkdir "$OUT"
mkdir "$OUT/operator-profile-abba-01" "$OUT/reverse"
for tag in tile256 l2-bypass; do
    collect check "$tag" "check-$tag"
done
for entry in 01-tile256 02-l2-bypass 03-l2-bypass 04-tile256; do
    collect system "${entry#*-}" "operator-profile-abba-01/$entry"
done
for shape in gate down; do
    for tag in tile256 l2-bypass; do
        collect "$shape" "$tag" "$shape-$tag"
    done
done
for entry in 01-l2-bypass 02-tile256 03-tile256 04-l2-bypass; do
    collect system "${entry#*-}" "reverse/$entry"
done
python "$here/audit_deepseek_grouped_operator.py" "$OUT"
