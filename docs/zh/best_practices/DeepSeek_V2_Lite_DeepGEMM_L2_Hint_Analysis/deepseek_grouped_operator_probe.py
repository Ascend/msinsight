"""Compare DeepGEMM grouped kernels using a pinned DeepSeek layer's routing."""

import argparse
import hashlib
import json
import math
from pathlib import Path
import time

import torch
import torch_npu  # noqa: F401  Import registers the torch.npu backend.


PROMPT_HASH = "ef4fa1149a9747143f3bcade3ad8c8fe54f351792ea6d27684f2830e68df10b8"
ROUTE_HASH = "3a40bcbef21dafb27587478dfac4f7bce378e84728cddb74b420c87d26c7b18b"
EXPERTS = 64
TOKENS = 512
TOP_K = 6
ALIGNMENT = 256
MAX_ROWS = EXPERTS * TOKENS
PROJECTIONS = (("gate", 1408, 2048), ("up", 1408, 2048), ("down", 2048, 1408))


def require(condition, message):
    if not condition:
        raise ValueError(message)


def benchmark(routes_path, destination, variant, expected_source):
    import deep_gemm

    raw = routes_path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == ROUTE_HASH, "Unexpected fixture; use the original route-counts.json")
    routes = json.loads(raw)
    counts = routes["expert_counts"]
    require(routes["input_ids_sha256"] == PROMPT_HASH, "Input token hash does not match the pinned request")
    require(len(counts) == EXPERTS and sum(counts) == TOKENS * TOP_K, "Saved route counts are invalid")
    ends = []
    start = 0
    for count in counts:
        ends.append(start + count)
        start += (count + ALIGNMENT - 1) // ALIGNMENT * ALIGNMENT
    require(start == routes["aligned_rows"] and start <= MAX_ROWS, "Aligned route layout is invalid")
    layout = torch.tensor(ends, dtype=torch.int32, device="npu")
    source = Path(deep_gemm.__file__).resolve()
    expected_source = expected_source.resolve()
    if source != expected_source and expected_source not in source.parents:
        raise ValueError(f"Wrong operator source for {variant}: expected {expected_source}, got {source}")

    rows = []
    with torch.inference_mode():
        for projection, n, k in PROJECTIONS:
            # The shape and routing are from the real model. Fixed synthetic BF16
            # operands isolate GEMM from checkpoint data and model dispatch.
            torch.manual_seed(20261211 + n + k + len(projection))
            a = torch.zeros((MAX_ROWS, k), dtype=torch.bfloat16, device="npu")
            b = (torch.randn((EXPERTS, n, k), dtype=torch.float32, device="cpu") * 0.02).to("npu", dtype=torch.bfloat16)
            for expert, count in enumerate(counts):
                if count:
                    begin = ends[expert] - count
                    a[begin : begin + count].copy_(
                        (torch.randn((count, k), dtype=torch.float32, device="cpu") * 0.02).to(
                            "npu", dtype=torch.bfloat16
                        )
                    )
            d = torch.empty((MAX_ROWS, n), dtype=torch.bfloat16, device="npu")
            for _ in range(5):
                deep_gemm.m_grouped_bf16_gemm_nt_contiguous(a, b, d, layout)
            torch.npu.synchronize()
            relative = []
            maximum = []
            for expert, count in enumerate(counts):
                if count:
                    begin = ends[expert] - count
                    ref = a[begin : begin + count].float() @ b[expert].float().T
                    actual = d[begin : begin + count].float()
                    diff = ref - actual
                    relative.append((diff.square().mean().sqrt() / ref.square().mean().sqrt().clamp_min(1e-6)).item())
                    maximum.append(diff.abs().max().item())
            require(all(math.isfinite(v) for v in relative + maximum), f"{projection}: non-finite error")
            if max(relative) > 0.01:
                raise ValueError(f"{projection} relative RMS exceeded 0.01: {max(relative)}")
            # A separate op-summary audit discards these warmups and checks 40 retained calls.
            start_ns = time.perf_counter_ns()
            for _ in range(40):
                deep_gemm.m_grouped_bf16_gemm_nt_contiguous(a, b, d, layout)
            torch.npu.synchronize()
            wall_ms = (time.perf_counter_ns() - start_ns) / 1e6
            rows.append(
                {
                    "projection": projection,
                    "n": n,
                    "k": k,
                    "max_relative_rms": max(relative),
                    "max_abs": max(maximum),
                    "wall_ms_40_calls": wall_ms,
                }
            )
            print("PROJECTION_PASS", variant, json.dumps(rows[-1]), flush=True)
    result = {
        "status": "PASS",
        "variant": variant,
        "operator_source": deep_gemm.__file__,
        "routes": routes,
        "projections": rows,
    }
    destination.write_text(json.dumps(result, indent=2) + "\n")
    print("OPERATOR_PROBE_PASS", variant, flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--operator-source", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--variant", choices=("tile256", "l2-bypass"), required=True)
    args = parser.parse_args()
    if args.output.exists():
        raise FileExistsError(args.output)
    torch.npu.set_device(0)
    benchmark(Path(__file__).with_name("route-counts.json"), args.output, args.variant, args.operator_source)


if __name__ == "__main__":
    main()
