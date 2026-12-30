"""Check paired system traces and operator replays for the fixed grouped GEMM case."""

import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
from statistics import mean


BASE = "tile256"
CANDIDATE = "l2-bypass"
SHAPES = {"gate": (1408, 2048), "up": (1408, 2048), "down": (2048, 1408)}
ROUTE_HASH = "3a40bcbef21dafb27587478dfac4f7bce378e84728cddb74b420c87d26c7b18b"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def one_file(directory, pattern):
    files = list(directory.rglob(pattern))
    require(len(files) == 1 and files[0].stat().st_size > 0, f"{directory}: expected one nonempty {pattern}")
    return files[0]


def read_rows(path):
    with path.open(encoding="utf-8-sig", newline="") as source:
        return list(csv.DictReader(source))


def check_run(directory, variant, routes):
    run = json.loads((directory / "run.json").read_text())
    require(run["status"] == "PASS" and run["variant"] == variant, f"{directory}: wrong run")
    require(run["routes"] == routes, f"{directory}: routing changed")
    rows = run["projections"]
    shapes = [(row["projection"], row["n"], row["k"]) for row in rows]
    require(shapes == [(p, *nk) for p, nk in SHAPES.items()], f"{directory}: unexpected projections")
    for row in rows:
        require(0 <= row["max_relative_rms"] <= 0.01 and math.isfinite(row["max_abs"]), f"{directory}: accuracy")


def duration(row, projection, variant, templates):
    name = row["Op Name"]
    n, k = SHAPES[projection]
    hint = "asc_load_l2_cache_mode0ELS2_" + ("0" if variant == BASE else "4")
    require("bf16_gemm_impl" in name and f"ELj{n}ELj{k}E" in name and name.count(hint) == 1, f"Wrong kernel: {name}")
    normalized = name.replace(hint, "B_HINT")
    require(templates.setdefault((n, k), normalized) == normalized, f"Kernel changed: {name}")
    value = float(row["Task Duration(us)"])
    require(math.isfinite(value) and value > 0, f"Invalid duration: {value}")
    return value


def system_run(directory, variant, routes, templates):
    check_run(directory, variant, routes)
    rows = read_rows(one_file(directory, "op_summary_*.csv"))
    kernels = [row for row in rows if "bf16_gemm_impl" in row["Op Name"]]
    require(len(kernels) == 135, f"{directory}: expected 135 kernels, got {len(kernels)}")
    starts = [float(row["Task Start Time(us)"]) for row in kernels]
    require(all(a < b for a, b in zip(starts, starts[1:])), f"{directory}: check launch order")
    times = {}
    for index, projection in enumerate(SHAPES):
        block = kernels[index * 45 : (index + 1) * 45]
        require(all(r["Block Num"] == "28" and r["Device_id"] == "0" for r in block), f"{directory}: device or blocks")
        calls = [duration(row, projection, variant, templates) for row in block]
        # The first launch is diagnostic only; exclude all five warmups from the reported reduction.
        times[projection] = {"first": calls[0], "retained": mean(calls[5:])}
    return times


def summarize(runs):
    averages = {}
    first_calls = {}
    for variant in (BASE, CANDIDATE):
        selected = [times for tag, times in runs if tag == variant]
        averages[variant] = {p: mean(times[p]["retained"] for times in selected) for p in SHAPES}
        first_calls[variant] = {p: mean(times[p]["first"] for times in selected) for p in SHAPES}
    baseline = sum(averages[BASE].values())
    candidate = sum(averages[CANDIDATE].values())
    return {
        "mean_us": averages,
        "first_call_mean_us": first_calls,
        "baseline_us": baseline,
        "candidate_us": candidate,
        "reduction_percent": 100 * (baseline - candidate) / baseline,
    }


def cubes(path):
    rows = read_rows(path)
    selected = [r for r in rows if r["sub_block_id"] == "cube0"]
    require(len(rows) == 84 and sorted(int(r["block_id"]) for r in selected) == list(range(28)), f"Incomplete {path}")
    return selected


def replay(directory, variant, projection, routes, templates):
    check_run(directory, variant, routes)
    folder = one_file(directory, "visualize_data.bin").parent
    (info,) = read_rows(folder / "OpBasicInfo.csv")
    require(info["Block Dim"] == "28" and info["Device Id"] == "0", f"{directory}: device or blocks")
    pipe = cubes(folder / "PipeUtilization.csv")
    cache = cubes(folder / "L2Cache.csv")
    memory = cubes(folder / "Memory.csv")
    return {
        "duration_us": duration(info, projection, variant, templates),
        "mte2_percent": 100 * mean(float(r["aic_mte2_ratio"]) for r in pipe),
        "cube_percent": 100 * mean(float(r["aic_cube_ratio"]) for r in pipe),
        "read_hit_percent": mean(float(r["aic_read_hit_rate(%)"]) for r in cache),
        "close_victim": sum(int(r["aic_read_close_victim"]) for r in cache),
        "gm_to_l1_kb": sum(float(r["GM_to_L1_datas(KB)"]) for r in memory),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    root = parser.parse_args().root
    raw = Path(__file__).with_name("route-counts.json").read_bytes()
    require(hashlib.sha256(raw).hexdigest() == ROUTE_HASH, "Unexpected route fixture")
    routes = json.loads(raw)
    templates = {}
    runs = []
    result = {}
    for group, order in (("operator-profile-abba-01", "ABBA"), ("reverse", "BAAB")):
        for index, label in enumerate(order, start=1):
            variant = BASE if label == "A" else CANDIDATE
            directory = root / group / f"{index:02d}-{variant}"
            runs.append((variant, system_run(directory, variant, routes, templates)))
        result[order] = summarize(runs[-4:])
    result["combined"] = summarize(runs)
    for projection in ("gate", "down"):
        for variant in (BASE, CANDIDATE):
            key = f"{projection}-{variant}"
            result[key] = replay(root / key, variant, projection, routes, templates)
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
