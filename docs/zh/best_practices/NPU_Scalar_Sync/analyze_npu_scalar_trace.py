"""Analyze case traces without NPU dependencies; preserve exact timestamp arithmetic."""

import argparse
import collections
import hashlib
import json
import statistics
import zipfile
from bisect import bisect_left
from decimal import Decimal
from pathlib import Path

COMPUTE_TASK_TYPES = {'AI_CORE', 'AI_VECTOR_CORE', 'MIX_AIC', 'MIX_AIV'}


def union_intervals(intervals):
    """Merge touching and overlapping intervals without counting overlap twice."""
    merged = []
    for start, end in sorted(intervals):
        if end <= start:
            continue
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return merged


def interval_statistics(intervals, duration):
    """Calculate busy coverage and its complement on a relative case timeline."""
    if duration <= 0:
        raise ValueError('case duration must be positive')
    clipped = [(max(Decimal(0), a), min(duration, b)) for a, b in intervals]
    merged = union_intervals(clipped)
    gaps = []
    cursor = Decimal(0)
    for start, end in merged:
        if start > cursor:
            gaps.append((cursor, start))
        cursor = end
    if cursor < duration:
        gaps.append((cursor, duration))
    internal = [(a, b) for a, b in gaps if a > 0 and b < duration]
    busy = sum((b - a for a, b in merged), Decimal(0))
    internal_lengths = [b - a for a, b in internal]
    return {
        'case_duration_us': float(duration),
        'compute_union_duration_us': float(busy),
        'compute_busy_fraction': float(busy / duration),
        'non_compute_duration_us': float(duration - busy),
        'compute_union_interval_count': len(merged),
        'internal_gap_count': len(internal),
        'internal_gap_total_us': float(sum(internal_lengths, Decimal(0))),
        'internal_gap_median_us': float(statistics.median(internal_lengths)) if internal else None,
        'internal_gap_max_us': float(max(internal_lengths)) if internal else None,
        'leading_gap_us': float(merged[0][0]) if merged else float(duration),
        'trailing_gap_us': float(duration - merged[-1][1]) if merged else 0.0,
        'compute_union_intervals_us': [[float(a), float(b)] for a, b in merged],
        'non_compute_intervals_us': [[float(a), float(b)] for a, b in gaps],
    }


def analyze_events(events, marker_prefix='scalar_sync_case_'):
    """Select hardware compute tasks, clip to the marker and use exact timestamps."""
    markers = [e for e in events if e.get('ph') == 'X' and e.get('name', '').startswith(marker_prefix)]
    if len(markers) != 1:
        raise ValueError('expected exactly one case marker')
    marker = markers[0]
    start = Decimal(str(marker['ts']))
    duration = Decimal(str(marker['dur']))
    hardware_pids = {
        e['pid']
        for e in events
        if e.get('ph') == 'M' and e.get('name') == 'process_name' and e.get('args', {}).get('name') == 'Ascend Hardware'
    }
    if not hardware_pids:
        raise ValueError('Ascend Hardware metadata is required')
    intervals = []
    counts = collections.Counter()
    for event in events:
        if event.get('ph') != 'X' or event.get('pid') not in hardware_pids:
            continue
        if event.get('args', {}).get('Task Type') not in COMPUTE_TASK_TYPES:
            continue
        left = Decimal(str(event['ts'])) - start
        right = left + Decimal(str(event['dur']))
        if right > 0 and left < duration and right > left:
            intervals.append((left, right))
            counts[event['name']] += 1
    if not intervals:
        raise ValueError('no hardware compute tasks intersect the case marker')
    result = interval_statistics(intervals, duration)
    result.update(
        {
            'case_marker': marker['name'],
            'included_task_count': sum(counts.values()),
            'included_task_names': dict(sorted(counts.items())),
        }
    )
    return result


def load_trace(path):
    """Read a raw trace or archive with exact timestamp parsing."""
    if path.suffix == '.zip':
        with zipfile.ZipFile(path) as archive:
            payload = archive.read('trace_view.json')
    else:
        payload = path.read_bytes()
    data = json.loads(payload, parse_float=Decimal)
    return payload, data if isinstance(data, list) else data['traceEvents']


def analyze(path, marker_prefix='scalar_sync_case_'):
    """Read an unmodified trace or its archive, retaining its SHA-256."""
    payload, events = load_trace(path)
    result = analyze_events(events, marker_prefix)
    result['trace_sha256'] = hashlib.sha256(payload).hexdigest()
    return result


def total_duration(intervals):
    """Return interval-union duration in microseconds."""
    return sum((end - start for start, end in union_intervals(intervals)), Decimal(0))


def clipped_interval(event, start, duration):
    """Clip a complete event using relative Decimal timestamps."""
    left = Decimal(str(event['ts'])) - start
    right = left + Decimal(str(event['dur']))
    return max(Decimal(0), left), min(duration, right)


def host_operators(events, marker):
    """Assign main-thread CPU operator exclusive time using nested intervals."""
    start, duration = Decimal(str(marker['ts'])), Decimal(str(marker['dur']))
    rows = []
    for event in events:
        if (
            event.get('ph') != 'X'
            or event.get('cat') != 'cpu_op'
            or event.get('pid') != marker['pid']
            or event.get('tid') != marker['tid']
            or event.get('name', '').startswith(('resnet50_case_', 'ProfilerStep#'))
        ):
            continue
        left, right = clipped_interval(event, start, duration)
        if right > left:
            rows.append({'name': event['name'], 'start': left, 'end': right, 'children': []})
    rows.sort(key=lambda row: (row['start'], -row['end']))
    stack = []
    for index, row in enumerate(rows):
        while stack and row['end'] > rows[stack[-1]]['end']:
            stack.pop()
        if stack:
            rows[stack[-1]]['children'].append((row['start'], row['end']))
        stack.append(index)
    grouped = collections.defaultdict(lambda: {'count': 0, 'inclusive': [], 'exclusive_us': Decimal(0)})
    for row in rows:
        group = grouped[row['name']]
        group['count'] += 1
        group['inclusive'].append((row['start'], row['end']))
        group['exclusive_us'] += row['end'] - row['start'] - total_duration(row['children'])
    table = [
        {
            'name': name,
            'count': group['count'],
            'host_inclusive_union_us': float(total_duration(group['inclusive'])),
            'host_exclusive_us': float(group['exclusive_us']),
        }
        for name, group in grouped.items()
    ]
    table.sort(key=lambda row: row['host_exclusive_us'], reverse=True)
    union = total_duration([(row['start'], row['end']) for row in rows])
    exclusive = sum((group['exclusive_us'] for group in grouped.values()), Decimal(0))
    if abs(exclusive - union) > Decimal('0.001'):
        raise ValueError('main-thread CPU intervals cross; exclusive accounting is ambiguous')
    families = {}
    for family, names in {
        'convolution': {'aten::conv2d', 'aten::convolution', 'aten::_convolution'},
        'batch_norm': {'aten::batch_norm', 'aten::_batch_norm_impl_index', 'aten::native_batch_norm'},
        'relu': {'aten::relu', 'aten::relu_'},
        'residual_add': {'aten::add', 'aten::add_'},
        'scalar_collection': {'aten::item', 'aten::_local_scalar_dense', 'aten::cat', 'aten::to', 'aten::_to_copy'},
    }.items():
        intervals = [(row['start'], row['end']) for row in rows if row['name'] in names]
        families[family] = float(total_duration(intervals))
    return {
        'main_thread_operator_union_us': float(union),
        'main_thread_outside_operators_us': float(duration - union),
        'operator_families_inclusive_union_us': families,
        'operators': table,
    }


def readback_summary(events, marker):
    """Match ordered CANN waits and copies inside main-thread item calls."""
    cann = {
        e['pid']
        for e in events
        if e.get('ph') == 'M' and e.get('name') == 'process_name' and e.get('args', {}).get('name') == 'CANN'
    }
    if not cann or 'tid' not in marker or 'pid' not in marker:
        return None
    start = Decimal(str(marker['ts']))
    end = start + Decimal(str(marker['dur']))
    items, waits, copies = [], [], []
    runtime = {
        'AscendCL@aclrtSynchronizeStreamWithTimeout': waits,
        'AscendCL@aclrtSynchronizeStream': waits,
        'AscendCL@aclrtMemcpy': copies,
    }
    for event in events:
        if event.get('ph') != 'X' or event.get('tid') != marker['tid']:
            continue
        if event.get('pid') == marker['pid'] and event.get('name') == 'aten::item':
            target = items
        elif event.get('pid') in cann and event.get('name') in runtime:
            target = runtime[event['name']]
        else:
            continue
        left = Decimal(str(event['ts']))
        right = left + Decimal(str(event['dur']))
        if start <= left < right <= end:
            target.append((left, right))

    # The request loop issues non-overlapping item calls on one thread.
    waits.sort()
    copies.sort()
    matched = 0
    for left, right in items:
        w = bisect_left(waits, (left,))
        if w == len(waits) or waits[w][1] > right:
            continue
        c = bisect_left(copies, (waits[w][1],))
        if c < len(copies) and copies[c][1] <= right:
            matched += 1
    return {
        'item_count': len(items),
        'items_with_wait_then_copy': matched,
        'item_union_us': float(total_duration(items)),
        'stream_wait_count': len(waits),
        'stream_wait_union_us': float(total_duration(waits)),
        'copy_count': len(copies),
        'copy_union_us': float(total_duration(copies)),
    }


def summarize_resnet(path):
    """Read one raw export and retain full per-name runtime and kernel tables."""
    payload, events = load_trace(path)
    marker = next(e for e in events if e.get('ph') == 'X' and e.get('name', '').startswith('resnet50_case_'))
    start, duration = Decimal(str(marker['ts'])), Decimal(str(marker['dur']))
    processes = {
        e['pid']: e.get('args', {}).get('name')
        for e in events
        if e.get('ph') == 'M' and e.get('name') == 'process_name'
    }
    kernels = collections.defaultdict(list)
    runtime = collections.defaultdict(list)
    kernel_counts = collections.Counter()
    runtime_counts = collections.Counter()
    for event in events:
        if event.get('ph') != 'X':
            continue
        interval = clipped_interval(event, start, duration)
        if interval[1] <= interval[0]:
            continue
        if processes.get(event.get('pid')) == 'Ascend Hardware':
            if event.get('args', {}).get('Task Type') in COMPUTE_TASK_TYPES:
                kernels[event['name']].append(interval)
                kernel_counts[event['name']] += 1
        if processes.get(event.get('pid')) == 'CANN' and event.get('tid') == marker['tid']:
            runtime[event['name']].append(interval)
            runtime_counts[event['name']] += 1
    kernel_table = [
        {'name': name, 'count': kernel_counts[name], 'device_union_us': float(total_duration(intervals))}
        for name, intervals in kernels.items()
    ]
    kernel_table.sort(key=lambda row: row['device_union_us'], reverse=True)
    families = collections.defaultdict(list)
    family_counts = collections.Counter()
    for name, intervals in kernels.items():
        normalized = name.lower().replace('_', '')
        if 'transdata' in normalized:
            family = 'format_conversion'
        elif 'batchnorm' in normalized:
            family = 'batch_norm'
        elif 'conv2d' in normalized:
            family = 'convolution'
        else:
            family = 'other'
        families[family].extend(intervals)
        family_counts[family] += kernel_counts[name]
    family_table = {
        name: {'count': family_counts[name], 'device_union_us': float(total_duration(intervals))}
        for name, intervals in families.items()
    }
    runtime_table = [
        {'name': name, 'count': runtime_counts[name], 'host_union_us': float(total_duration(intervals))}
        for name, intervals in runtime.items()
    ]
    runtime_table.sort(key=lambda row: row['host_union_us'], reverse=True)
    sync = [interval for name, intervals in runtime.items() if 'Synchronize' in name for interval in intervals]
    copies = [interval for name, intervals in runtime.items() if 'Memcpy' in name for interval in intervals]
    return {
        'trace_sha256': hashlib.sha256(payload).hexdigest(),
        'compute': {
            key: value
            for key, value in analyze_events(events, 'resnet50_case_').items()
            if not key.endswith('_intervals_us')
        },
        'host': host_operators(events, marker),
        'main_thread_runtime_sync_union_us': float(total_duration(sync)),
        'main_thread_runtime_copy_union_us': float(total_duration(copies)),
        'device_kernel_table': kernel_table,
        'device_family_table': family_table,
        'main_thread_runtime_table': runtime_table,
    }


def summarize_mlp(path):
    """Count API events without summing nested Host and Device durations."""
    if path.suffix == '.zip':
        with zipfile.ZipFile(path) as archive:
            payload = archive.read('trace_view.json')
    else:
        payload = path.read_bytes()
    data = json.loads(payload)
    events = data if isinstance(data, list) else data['traceEvents']
    complete = [event for event in events if event.get('ph') == 'X']
    counts = collections.Counter(event.get('name', '') for event in complete)
    names = (
        'aten::item',
        'aten::_local_scalar_dense',
        'AscendCL@aclrtMemcpy',
        'AscendCL@aclrtSynchronizeStreamWithTimeout',
        'AscendCL@aclrtSynchronizeStream',
        'AscendCL@aclrtSynchronizeDeviceWithTimeout',
        'aclnnAddmm_MatMulCommon_MatMulV2',
    )
    markers = [event for event in complete if event.get('name', '').startswith('scalar_sync_case_')]
    if len(markers) != 1:
        raise ValueError('expected exactly one case marker in the captured profile')
    return {
        'trace_sha256': hashlib.sha256(payload).hexdigest(),
        'complete_event_count': len(complete),
        'event_counts': {name: counts[name] for name in names},
        'case_marker': markers[0]['name'],
        'profile_case_duration_ms': float(markers[0]['dur']) / 1000,
        'scope': 'Counts cover the full captured profile; profiled duration is not benchmark latency.',
    }


def main(argv=None):
    """Analyze raw traces or run directories with one command."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('inputs', nargs='+', type=Path)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args(argv)
    paths = []
    for path in args.inputs:
        paths.extend(sorted(path.rglob('trace_view.json')) if path.is_dir() else [path])
    if not paths:
        parser.error('no trace_view.json files found')
    report = {'traces': {}}
    for path in paths:
        _, events = load_trace(path)
        markers = [
            e
            for e in events
            if e.get('ph') == 'X' and e.get('name', '').startswith(('scalar_sync_case_', 'resnet50_case_'))
        ]
        if len(markers) != 1:
            raise ValueError(f'{path}: expected exactly one case marker')
        name = markers[0]['name']
        if name in report['traces']:
            raise ValueError(f'duplicate case {name}; analyze runs separately')
        if name.startswith('resnet50_case_'):
            result = summarize_resnet(path)
        else:
            result = summarize_mlp(path)
            result['compute'] = analyze_events(events)
            result['readback'] = readback_summary(events, markers[0])
        report['traces'][name] = result
        compute = result['compute']
        print(
            name,
            json.dumps(
                {k: compute[k] for k in ['case_duration_us', 'compute_union_duration_us', 'internal_gap_total_us']}
            ),
        )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
