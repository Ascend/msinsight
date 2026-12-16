"""Reproduce NPU scalar collection and ResNet50 Conv-BN tuning from saved assets."""

import argparse
import copy
import gc
import hashlib
import io
import json
import platform
import random
import statistics
import tarfile
import time
from pathlib import Path

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import torch
    import torch_npu
    import torchvision

SCALES = {'small': (256, 512, 64), 'medium': (1024, 2048, 256), 'large': (4096, 4096, 1024)}
TUNING = [
    ('item', False, False, 0),
    ('deferred', False, False, 256),
    ('internal_format', True, False, 256),
    ('conv_bn', False, True, 256),
    ('combined', True, True, 256),
]


def positive(value):
    result = int(value)
    if result <= 0:
        raise argparse.ArgumentTypeError('must be positive')
    return result


def collect(model, samples, window, record_first=False):
    """window=0 uses item; positive windows collect bounded device label lists."""
    outputs, pending = [], []
    first_ms = None
    start = time.perf_counter_ns() if record_first else 0
    for sample in samples:
        prediction = model(sample).argmax(dim=-1)
        if window == 0:
            outputs.append(prediction.item())
            if record_first and first_ms is None:
                first_ms = (time.perf_counter_ns() - start) / 1e6
        else:
            pending.append(prediction)
            if len(pending) == window:
                outputs.extend(torch.cat(pending).cpu().tolist())
                pending.clear()
                if record_first and first_ms is None:
                    first_ms = (time.perf_counter_ns() - start) / 1e6
    if pending:
        outputs.extend(torch.cat(pending).cpu().tolist())
        pending.clear()
        if record_first and first_ms is None:
            first_ms = (time.perf_counter_ns() - start) / 1e6
    return outputs, first_ms


def timing_trial(model, samples, window):
    torch.npu.synchronize()
    start = time.perf_counter_ns()
    outputs, _ = collect(model, samples, window)
    torch.npu.synchronize()
    return (time.perf_counter_ns() - start) / 1e6, outputs


def memory_trial(model, samples, window, reference):
    gc.collect()
    torch.npu.synchronize()
    torch.npu.empty_cache()
    torch.npu.reset_peak_memory_stats()
    before = torch.npu.memory_allocated()
    reserved_before = torch.npu.memory_reserved()
    outputs, _ = collect(model, samples, window)
    torch.npu.synchronize()
    if outputs != reference:
        raise RuntimeError('memory-pass output mismatch')
    peak = torch.npu.max_memory_allocated()
    reserved_peak = torch.npu.max_memory_reserved()
    gc.collect()
    return {
        'allocated_before_bytes': before,
        'allocated_peak_bytes': peak,
        'allocated_peak_increment_bytes': peak - before,
        'allocated_after_bytes': torch.npu.memory_allocated(),
        'reserved_before_bytes': reserved_before,
        'reserved_peak_bytes': reserved_peak,
    }


def fold_conv_bn(model):
    """Fold adjacent evaluation Conv2d/BatchNorm2d pairs, including downsample."""
    count = 0
    for parent in list(model.modules()):
        children = list(parent.named_children())
        for (conv_name, conv), (bn_name, bn) in zip(children, children[1:]):
            if isinstance(conv, torch.nn.Conv2d) and isinstance(bn, torch.nn.BatchNorm2d):
                setattr(parent, conv_name, torch.nn.utils.fuse_conv_bn_eval(conv, bn))
                setattr(parent, bn_name, torch.nn.Identity())
                count += 1
    return count


def set_format(enabled):
    """Set and read back the installed torch_npu format option."""
    torch.npu.config.allow_internal_format = enabled
    actual = torch_npu._C._npu_getOption('ALLOW_INTERNAL_FORMAT')
    if actual != (b'enable' if enabled else b'disable'):
        raise RuntimeError(f'internal format request {enabled} was not applied: {actual}')


def check_logits(model, samples, reference):
    """Compare every output value outside timing, then check exact label order."""
    actual = torch.cat([model(sample).cpu() for sample in samples])
    difference = (actual - reference).abs()
    labels = actual.argmax(dim=-1).tolist()
    result = {
        'rtol': 1e-4,
        'atol': 1e-4,
        'max_absolute_difference': difference.max().item(),
        'mean_absolute_difference': difference.mean().item(),
        'logits_allclose': torch.allclose(actual, reference, rtol=1e-4, atol=1e-4),
        'labels_equal': labels == reference.argmax(dim=-1).tolist(),
        'values_compared': actual.numel(),
    }
    if not result['logits_allclose'] or not result['labels_equal']:
        raise RuntimeError('output comparison failed: ' + json.dumps(result))
    return result


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')


def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def environment():
    return {
        'python': platform.python_version(),
        'torch': torch.__version__,
        'torch_npu': torch_npu.__version__,
        'torchvision': torchvision.__version__,
        'device': torch.npu.get_device_name(0),
        'runner_sha256': checksum(Path(__file__)),
    }


def build_model(name):
    if name == 'resnet50':
        return torchvision.models.resnet50(weights=None).eval()
    inputs, hidden, outputs = SCALES[name]
    return torch.nn.Sequential(
        torch.nn.Linear(inputs, hidden), torch.nn.ReLU(), torch.nn.Linear(hidden, outputs)
    ).eval()


def prepare(args):
    """Export deterministic CPU state_dicts and inputs; no checkpoint download."""
    args.output.mkdir(parents=True, exist_ok=False)
    manifest = {
        'seed': args.seed,
        'requests': args.requests,
        'dtype': 'float32',
        'torch': torch.__version__,
        'torchvision': torchvision.__version__,
        'models': {},
    }
    for name in [*SCALES, 'resnet50']:
        torch.manual_seed(args.seed)
        model = build_model(name)
        origin = 'seeded random initialization; no downloaded weights'
        if name == 'resnet50' and args.resnet_checkpoint:
            model.load_state_dict(
                torch.load(args.resnet_checkpoint, map_location='cpu', weights_only=True), strict=True
            )
            origin = 'local state_dict: ' + str(args.resnet_checkpoint)
        shape = (1, 3, 224, 224) if name == 'resnet50' else (1, SCALES[name][0])
        inputs = torch.randn(args.requests, *shape)
        weights_path = args.output / (name + '_weights.pt')
        inputs_path = args.output / (name + '_inputs.pt')
        torch.save(model.state_dict(), weights_path)
        torch.save(inputs, inputs_path)
        manifest['models'][name] = {
            'weights': weights_path.name,
            'inputs': inputs_path.name,
            'weights_sha256': checksum(weights_path),
            'inputs_sha256': checksum(inputs_path),
            'input_shape': list(shape),
            'weight_origin': origin,
        }
        print('saved', name, weights_path, inputs_path, flush=True)
    write_json(args.output / 'assets.json', manifest)


def capture_case(model, samples, window, name, output, model_name):
    """Include completion in the marker; capture outside performance timing."""
    marker = ('resnet50_case_' if model_name == 'resnet50' else 'scalar_sync_case_') + name
    torch.npu.synchronize()
    with torch_npu.profiler.profile(
        activities=[torch_npu.profiler.ProfilerActivity.CPU, torch_npu.profiler.ProfilerActivity.NPU],
        schedule=torch_npu.profiler.schedule(wait=0, warmup=1, active=1, repeat=1),
        on_trace_ready=torch_npu.profiler.tensorboard_trace_handler(str(output / name)),
        record_shapes=True,
        experimental_config=torch_npu.profiler._ExperimentalConfig(
            profiler_level=torch_npu.profiler.ProfilerLevel.Level1
        ),
    ) as profiler:
        for _ in range(2):
            with torch.autograd.profiler.record_function(marker):
                labels, _ = collect(model, samples, window)
                torch.npu.synchronize()
            profiler.step()
    return labels


def load_assets(args, name):
    manifest = json.loads((args.assets / 'assets.json').read_text(encoding='utf-8'))
    if args.requests > manifest['requests']:
        raise ValueError('requested count exceeds saved inputs; rerun prepare with --requests')
    record = manifest['models'][name]
    weights_path = args.assets / record['weights']
    inputs_path = args.assets / record['inputs']
    if checksum(weights_path) != record['weights_sha256'] or checksum(inputs_path) != record['inputs_sha256']:
        raise ValueError('saved weights/inputs were modified; prepare a new assets directory')
    model = build_model(name)
    model.load_state_dict(torch.load(weights_path, map_location='cpu', weights_only=True), strict=True)
    inputs = torch.load(inputs_path, map_location='cpu', weights_only=True)[: args.requests].to('npu:0')
    return model, list(inputs.unbind(0)), record


def benchmark_case(args, name, variants, output, structural=False, capture=True):
    """Compare identical assets; precision is shared by all structural variants."""
    output.mkdir(parents=True, exist_ok=False)
    set_format(False)
    if structural:
        torch.npu.conv.allow_hf32 = False
        torch.npu.matmul.allow_hf32 = False
        torch.npu.set_option({'ACL_PRECISION_MODE': 'must_keep_origin_dtype'})
    base, samples, record = load_assets(args, name)
    models, folded = {}, {}
    if not structural:
        model = base.to('npu:0')
        models = {variant: model for variant, _, _, _ in variants}
        folded = {variant: 0 for variant, _, _, _ in variants}
    else:
        for variant, internal, folding, _ in variants:
            set_format(internal)
            model = copy.deepcopy(base)
            folded[variant] = fold_conv_bn(model) if folding else 0
            models[variant] = model.to('npu:0')
    set_format(False)
    reference, _ = collect(models['item'], samples, 0)
    logits = torch.cat([models['item'](sample).cpu() for sample in samples]) if structural else None
    checks = {}
    for variant, internal, _, window in variants:
        set_format(internal)
        if structural:
            checks[variant] = check_logits(models[variant], samples, logits)
        for _ in range(args.warmups):
            labels, _ = collect(models[variant], samples, window)
            if labels != reference:
                raise RuntimeError(variant + ': warmup labels differ')
    timings = {variant: [] for variant, _, _, _ in variants}
    orders = []
    rng = random.Random(20261118)  # nosec B311: reproducible timing order, not security.
    for _ in range(args.repeats):
        order = list(variants)
        rng.shuffle(order)
        orders.append([variant for variant, _, _, _ in order])
        for variant, internal, _, window in order:
            set_format(internal)
            elapsed, labels = timing_trial(models[variant], samples, window)
            if labels != reference:
                raise RuntimeError(variant + ': timed labels differ')
            timings[variant].append(elapsed)
    rows = []
    for variant, internal, _, window in variants:
        set_format(internal)
        memory = [memory_trial(models[variant], samples, window, reference) for _ in range(args.memory_repeats)]
        first = []
        for _ in range(args.repeats):
            torch.npu.synchronize()
            labels, first_ms = collect(models[variant], samples, window, record_first=True)
            if labels != reference:
                raise RuntimeError(variant + ': first-label labels differ')
            first.append(first_ms)
        median = statistics.median(timings[variant])
        rows.append(
            {
                'variant': variant,
                'window': window,
                'allow_internal_format': internal,
                'folded_pairs': folded[variant],
                'timings_ms': timings[variant],
                'median_ms': median,
                'throughput_requests_per_second': len(samples) * 1000 / median,
                'throughput_ratio_vs_item': statistics.median(timings['item']) / median,
                'labels_equal': True,
                'logits': checks.get(variant),
                'memory_trials': memory,
                'first_host_label_ms': first,
            }
        )
    release = []
    selected, internal, _, window = variants[-1]
    set_format(internal)
    for _ in range(args.release_groups):
        labels, _ = collect(models[selected], samples, window)
        if labels != reference:
            raise RuntimeError('release labels differ')
        gc.collect()
        torch.npu.synchronize()
        release.append(torch.npu.memory_allocated())
    traces = {}
    if capture:
        count = args.profile_requests or (4 if name == 'resnet50' else 32)
        selected_samples = samples[:count]
        for variant, internal, _, window in variants:
            if capture == 'pair' and variant != 'item' and window != 256:
                continue
            set_format(internal)
            capture_name = 'baseline' if name != 'resnet50' and variant == 'item' else variant
            if capture == 'pair' and window == 256:
                capture_name = 'deferred'
            labels = capture_case(models[variant], selected_samples, window, capture_name, output, name)
            if labels != reference[: len(selected_samples)]:
                raise RuntimeError(variant + ': profile labels differ')
            paths = list((output / capture_name).rglob('trace_view.json'))
            if len(paths) != 1:
                raise RuntimeError(variant + ': expected exactly one trace')
            traces[variant] = {
                'path': str(paths[0].relative_to(output)),
                'sha256': checksum(paths[0]),
                'requests': len(selected_samples),
            }
    report = {
        'environment': environment(),
        'model': name,
        'assets': record,
        'requests': args.requests,
        'batch_size': 1,
        'warmups': args.warmups,
        'repeats': args.repeats,
        'precision': {
            'conv_hf32': torch.npu.conv.allow_hf32,
            'matmul_hf32': torch.npu.matmul.allow_hf32,
            'acl_precision_mode': 'must_keep_origin_dtype' if structural else 'framework default',
        },
        'execution_orders': orders,
        'variants': rows,
        'captures': traces,
        'release_check': {'variant': selected, 'allocated_after_each_group_bytes': release},
        'memory_baseline': (
            'five candidate models and shared inputs are resident'
            if structural
            else 'one shared model and inputs are resident'
        ),
    }
    write_json(output / 'report.json', report)
    print(name, json.dumps({row['variant']: row['median_ms'] for row in rows}), flush=True)
    del samples, models, base, model
    gc.collect()
    torch.npu.synchronize()
    torch.npu.empty_cache()


def run(args):
    """Run one guided stage or all stages from the same saved input assets."""
    if not torch.npu.is_available():
        raise RuntimeError('No NPU available; load the matching CANN set_env.sh and check npu-smi info')
    torch.set_num_threads(1)
    torch.npu.set_device(0)
    args.output.mkdir(parents=True, exist_ok=False)
    windows = [('item', False, False, 0)] + [(f'window_{w}', False, False, w) for w in [1, 4, 16, 64, 256]]
    stages = ['baseline', 'windows', 'resnet', 'tuning'] if args.stage == 'all' else [args.stage]
    with torch.inference_mode():
        try:
            for stage in stages:
                if stage == 'baseline':
                    benchmark_case(args, 'small', [TUNING[0], TUNING[1]], args.output / stage)
                elif stage == 'windows':
                    for name in SCALES:
                        benchmark_case(args, name, windows, args.output / stage / name, capture=False)
                elif stage == 'resnet':
                    benchmark_case(args, 'resnet50', windows, args.output / stage, capture='pair')
                else:
                    benchmark_case(args, 'resnet50', TUNING, args.output / stage, structural=True)
        finally:
            set_format(False)


def unpack(args):
    """Reassemble the two repository-size-limited parts and extract safe files."""
    case = Path(__file__).parent
    parts = [case / f'npu_scalar_sync_evidence.tar.xz.{i:03d}' for i in [1, 2]]
    if not all(path.is_file() for path in parts):
        raise FileNotFoundError('Both evidence .001 and .002 parts are required; download the complete case')
    payload = b''.join(path.read_bytes() for path in parts)
    args.output.mkdir(parents=True, exist_ok=False)
    with tarfile.open(fileobj=io.BytesIO(payload), mode='r:xz') as archive:
        for entry in archive.getmembers():
            target = (args.output / entry.name).resolve()
            if not entry.isfile() or not target.is_relative_to(args.output.resolve()):
                raise ValueError('unexpected archive member: ' + entry.name)
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.extractfile(entry) as source:
                target.write_bytes(source.read())
    print('Reference traces: ', args.output / 'traces')
    print('Measured reports: ', args.output / 'reports')
    print('Executed sources:', args.output / 'sources')


def main():
    """Keep unpack/analyze/help usable with the Python standard library alone."""
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('check', help='check loaded framework and NPU')
    prepare_parser = commands.add_parser('prepare', help='save model weights and input tensors')
    prepare_parser.add_argument('--output', type=Path, required=True)
    prepare_parser.add_argument('--requests', type=positive, default=256)
    prepare_parser.add_argument('--seed', type=int, default=20261022)
    prepare_parser.add_argument('--resnet-checkpoint', type=Path)
    run_parser = commands.add_parser('run', help='measure and profile saved assets')
    run_parser.add_argument('--assets', type=Path, required=True)
    run_parser.add_argument('--output', type=Path, required=True)
    run_parser.add_argument('--stage', choices=['baseline', 'windows', 'resnet', 'tuning', 'all'], required=True)
    for name, default in [
        ('requests', 256),
        ('warmups', 3),
        ('repeats', 7),
        ('memory-repeats', 3),
        ('release-groups', 20),
    ]:
        run_parser.add_argument('--' + name, type=positive, default=default)
    run_parser.add_argument('--profile-requests', type=positive, help='requests per capture, at most --requests')
    unpack_parser = commands.add_parser('unpack', help='extract historical evidence without NPU')
    unpack_parser.add_argument('--output', type=Path, required=True)
    commands.add_parser('analyze', help='analyze trace files/run directories without NPU', add_help=False)
    import sys

    if len(sys.argv) > 1 and sys.argv[1] == 'analyze':
        from analyze_npu_scalar_trace import main as analyze_main

        analyze_main(sys.argv[2:])
        return
    args = parser.parse_args()
    if args.command == 'run' and args.profile_requests is not None and args.profile_requests > args.requests:
        run_parser.error('--profile-requests cannot exceed --requests')
    if args.command == 'unpack':
        unpack(args)
        return
    # Import the framework only for commands that execute/prepare the model.
    global torch, torch_npu, torchvision
    try:
        import torch
        import torch_npu
        import torchvision
    except (ImportError, RuntimeError) as error:
        raise RuntimeError(
            'Framework import failed. Use run_npu_scalar_sync.sh to load CANN; '
            'install the documented matching torch/torch_npu/torchvision versions.'
        ) from error
    if args.command == 'check':
        if not torch.npu.is_available():
            raise RuntimeError('No usable NPU; check npu-smi info and CANN setup')
        torch.npu.set_device(0)
        value = torch.ones(1, device='npu:0').cpu().item()
        print(json.dumps({**environment(), 'tensor_smoke_value': value}, indent=2))
    elif args.command == 'prepare':
        prepare(args)
    else:
        run(args)


if __name__ == '__main__':
    main()
