"""CPU-only tests for the unified runner and original trace evidence."""

import argparse
import ast
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from decimal import Decimal
from pathlib import Path

from analyze_npu_scalar_trace import (
    analyze,
    analyze_events,
    host_operators,
    interval_statistics,
    readback_summary,
    summarize_mlp as summarize,
    union_intervals,
)
from npu_scalar_sync import unpack

TEMPORARY = tempfile.TemporaryDirectory()  # pylint: disable=consider-using-with
unittest.addModuleCleanup(TEMPORARY.cleanup)
REFERENCE = Path(TEMPORARY.name) / 'reference'
unpack(argparse.Namespace(output=REFERENCE))
for reference_report in (REFERENCE / 'reports').iterdir():
    (REFERENCE / reference_report.name).write_bytes(reference_report.read_bytes())
for reference_source in (REFERENCE / 'sources').iterdir():
    (REFERENCE / reference_source.name).write_bytes(reference_source.read_bytes())
for reference_trace in (REFERENCE / 'traces').iterdir():
    with zipfile.ZipFile(REFERENCE / (reference_trace.name + '.zip'), 'w') as reference_archive:
        reference_archive.write(reference_trace / 'trace_view.json', 'trace_view.json')


class TraceSummaryTest(unittest.TestCase):
    """Guard against interpreting metadata or malformed captures as measured work."""

    def test_raw_and_archived_trace_have_identical_summary(self):
        events = [
            {'ph': 'X', 'name': 'scalar_sync_case_baseline', 'dur': 2000},
            {'ph': 'X', 'name': 'aten::item', 'dur': 100},
            {'ph': 'M', 'name': 'aten::item'},
        ]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            raw = root / 'trace_view.json'
            raw.write_text(json.dumps(events), encoding='utf-8')
            archive_path = root / 'trace.zip'
            with zipfile.ZipFile(archive_path, 'w') as archive:
                archive.write(raw, 'trace_view.json')
            result = summarize(raw)
            self.assertEqual(result, summarize(archive_path))
            self.assertEqual(result['event_counts']['aten::item'], 1)
            self.assertEqual(result['profile_case_duration_ms'], 2)

    def test_readback_requires_same_thread_and_order_inside_item(self):
        marker = {'pid': 1, 'tid': 2, 'ts': '100', 'dur': 20}
        process = {'ph': 'M', 'pid': 3, 'name': 'process_name', 'args': {'name': 'CANN'}}
        item = dict(marker, ph='X', name='aten::item', ts='102', dur=10)
        wait = dict(item, pid=3, ts='105', dur=2, name='AscendCL@aclrtSynchronizeStream')
        copy = dict(wait, ts='108', name='AscendCL@aclrtMemcpy')
        self.assertIsNone(readback_summary([item, wait, copy], marker))
        for changes, expected, copies in [
            ({}, 1, 1),
            ({'tid': 9}, 0, 0),
            ({'pid': 4}, 0, 0),
            ({'ts': '102'}, 0, 1),
            ({'ts': '106'}, 0, 1),
            ({'ts': '111'}, 0, 1),
            ({'ts': '120'}, 0, 0),
        ]:
            with self.subTest(changes=changes):
                result = readback_summary([dict(copy, **changes), process, item, wait], marker)
                self.assertEqual(result['items_with_wait_then_copy'], expected)
                self.assertEqual(result['copy_count'], copies)

    def test_rejects_missing_or_ambiguous_case_marker(self):
        marker = {'ph': 'X', 'name': 'scalar_sync_case_baseline', 'dur': 1}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'trace.json'
            for events in ([], [marker, marker]):
                path.write_text(json.dumps({'traceEvents': events}), encoding='utf-8')
                with self.assertRaises(ValueError):
                    summarize(path)

    def test_published_artifacts_match_recorded_checksums_and_counts(self):
        root = REFERENCE
        recorded = json.loads((root / 'trace_summary.json').read_text(encoding='utf-8'))
        for mode in ('baseline', 'deferred'):
            self.assertEqual(summarize(root / (mode + '.zip')), recorded[mode])
        before = recorded['baseline']['event_counts']
        after = recorded['deferred']['event_counts']
        self.assertEqual(before['aten::item'], 32)
        self.assertEqual(after['aten::item'], 0)
        self.assertEqual(before['AscendCL@aclrtMemcpy'], 32)
        self.assertEqual(after['AscendCL@aclrtMemcpy'], 1)
        self.assertEqual(before['aclnnAddmm_MatMulCommon_MatMulV2'], after['aclnnAddmm_MatMulCommon_MatMulV2'])


class ComputeGapTest(unittest.TestCase):
    """Exercise cases where summing raw event durations gives the wrong result."""

    def test_overlap_and_touching_intervals_are_merged(self):
        self.assertEqual(union_intervals([(4, 9), (1, 5), (9, 12), (20, 20)]), [(1, 12)])

    def test_clipping_and_boundary_gaps(self):
        result = interval_statistics([(Decimal(-2), Decimal(3)), (Decimal(7), Decimal(12))], Decimal(10))
        self.assertEqual(result['compute_union_duration_us'], 6)
        self.assertEqual(result['compute_busy_fraction'], 0.6)
        self.assertEqual(result['internal_gap_count'], 1)
        self.assertEqual(result['internal_gap_max_us'], 4)
        self.assertEqual(result['leading_gap_us'], 0)
        self.assertEqual(result['trailing_gap_us'], 0)

    def test_boundary_and_internal_gap_accounting(self):
        result = interval_statistics([(Decimal(2), Decimal(4)), (Decimal(6), Decimal(8))], Decimal(10))
        self.assertEqual(result['leading_gap_us'], 2)
        self.assertEqual(result['trailing_gap_us'], 2)
        self.assertEqual(result['internal_gap_total_us'], 2)
        self.assertEqual(result['non_compute_duration_us'], 6)

    def test_epoch_precision_and_compute_task_selection(self):
        start = Decimal('1792667720808553.180')
        events = [
            {'ph': 'M', 'name': 'process_name', 'pid': 7, 'args': {'name': 'Ascend Hardware'}},
            {'ph': 'X', 'name': 'scalar_sync_case_test', 'ts': str(start), 'dur': '1.000'},
            {
                'ph': 'X',
                'name': 'kernel',
                'pid': 7,
                'ts': str(start + Decimal('0.010')),
                'dur': '0.020',
                'args': {'Task Type': 'AI_CORE'},
            },
            {
                'ph': 'X',
                'name': 'vector',
                'pid': 7,
                'ts': str(start + Decimal('0.020')),
                'dur': '0.020',
                'args': {'Task Type': 'AI_VECTOR_CORE'},
            },
            {'ph': 'X', 'name': 'copy', 'pid': 7, 'ts': str(start), 'dur': '1.000', 'args': {'Task Type': 'MEMCPY'}},
            {'ph': 'X', 'name': 'host', 'pid': 8, 'ts': str(start), 'dur': '1.000', 'args': {'Task Type': 'AI_CORE'}},
        ]
        result = analyze_events(events)
        self.assertEqual(result['compute_union_duration_us'], 0.03)
        self.assertEqual(result['included_task_count'], 2)
        self.assertEqual(result['compute_union_intervals_us'], [[0.01, 0.04]])

    def test_missing_or_ambiguous_markers_are_rejected(self):
        with self.assertRaises(ValueError):
            analyze_events([])
        marker = {'ph': 'X', 'name': 'scalar_sync_case_test', 'ts': '0', 'dur': '10'}
        with self.assertRaises(ValueError):
            analyze_events([marker, marker])
        with self.assertRaises(ValueError):
            analyze_events([marker])

    def test_archived_coverage_and_gap_totals(self):
        folder = REFERENCE
        for name, tasks, busy, max_gap in [('baseline', 160, 323.18, 444.30), ('deferred', 161, 340.82, 161.88)]:
            with self.subTest(name=name):
                result = analyze(folder / (name + '.zip'))
                self.assertEqual(result['included_task_count'], tasks)
                self.assertEqual(result['compute_union_duration_us'], busy)
                self.assertEqual(result['internal_gap_max_us'], max_gap)
                self.assertAlmostEqual(
                    result['compute_union_duration_us'] + result['non_compute_duration_us'], result['case_duration_us']
                )
                self.assertAlmostEqual(
                    result['leading_gap_us'] + result['internal_gap_total_us'] + result['trailing_gap_us'],
                    result['non_compute_duration_us'],
                )

    def test_archive_union_matches_overlap_analysis_computing_lane(self):
        folder = REFERENCE
        for name in ['baseline', 'deferred']:
            with self.subTest(name=name):
                with zipfile.ZipFile(folder / (name + '.zip')) as archive:
                    data = json.loads(archive.read('trace_view.json'), parse_float=Decimal)
                events = data if isinstance(data, list) else data['traceEvents']
                marker = next(e for e in events if e.get('name') == 'scalar_sync_case_' + name)
                start = Decimal(str(marker['ts']))
                overlap_pids = {
                    e['pid']
                    for e in events
                    if e.get('ph') == 'M'
                    and e.get('name') == 'process_name'
                    and e.get('args', {}).get('name') == 'Overlap Analysis'
                }
                intervals = []
                for event in events:
                    if event.get('ph') == 'X' and event.get('pid') in overlap_pids and event.get('name') == 'Computing':
                        left = Decimal(str(event['ts'])) - start
                        intervals.append((left, left + Decimal(str(event['dur']))))
                oracle = interval_statistics(intervals, Decimal(str(marker['dur'])))
                actual = analyze(folder / (name + '.zip'))
                self.assertEqual(oracle['compute_union_intervals_us'], actual['compute_union_intervals_us'])


class ResNetTraceTest(unittest.TestCase):
    """Validate nesting and ensure profiler markers are not treated as operators."""

    @staticmethod
    def event(name, start, duration):
        return {'ph': 'X', 'cat': 'cpu_op', 'pid': 1, 'tid': 2, 'name': name, 'ts': str(start), 'dur': str(duration)}

    def test_exclusive_duration_and_profiler_step_exclusion(self):
        marker = self.event('resnet50_case_item', 0, 20)
        events = [
            marker,
            self.event('ProfilerStep#1', 0, 20),
            self.event('aten::conv2d', 2, 10),
            self.event('aten::_convolution', 4, 6),
            self.event('aten::batch_norm', 14, 4),
        ]
        result = host_operators(events, marker)
        rows = {row['name']: row for row in result['operators']}
        self.assertNotIn('ProfilerStep#1', rows)
        self.assertEqual(result['main_thread_operator_union_us'], 14)
        self.assertEqual(result['main_thread_outside_operators_us'], 6)
        self.assertEqual(rows['aten::conv2d']['host_exclusive_us'], 4)
        self.assertEqual(rows['aten::_convolution']['host_exclusive_us'], 6)
        self.assertEqual(result['operator_families_inclusive_union_us']['convolution'], 10)

    def test_other_threads_do_not_enter_main_thread_totals(self):
        marker = self.event('resnet50_case_item', 0, 20)
        other = self.event('aten::worker', 0, 20)
        other['tid'] = 3
        result = host_operators([marker, other, self.event('aten::item', 5, 2)], marker)
        self.assertEqual(result['main_thread_operator_union_us'], 2)

    def test_crossing_intervals_are_rejected(self):
        marker = self.event('resnet50_case_item', 0, 20)
        with self.assertRaises(ValueError):
            host_operators([marker, self.event('aten::a', 0, 8), self.event('aten::b', 4, 8)], marker)

    def test_compute_analysis_accepts_resnet_marker_prefix(self):
        events = [
            self.event('resnet50_case_item', 0, 20),
            {'ph': 'M', 'name': 'process_name', 'pid': 3, 'args': {'name': 'Ascend Hardware'}},
            {'ph': 'X', 'name': 'kernel', 'pid': 3, 'ts': '2', 'dur': '4', 'args': {'Task Type': 'AI_CORE'}},
        ]
        self.assertEqual(analyze_events(events, 'resnet50_case_')['compute_union_duration_us'], 4)

    def test_mixed_core_mean_kernel_is_included(self):
        events = [
            self.event('resnet50_case_item', 0, 20),
            {'ph': 'M', 'name': 'process_name', 'pid': 3, 'args': {'name': 'Ascend Hardware'}},
            {'ph': 'X', 'name': 'mean', 'pid': 3, 'ts': '2', 'dur': '4', 'args': {'Task Type': 'MIX_AIV'}},
        ]
        self.assertEqual(analyze_events(events, 'resnet50_case_')['included_task_count'], 1)

    def test_archives_match_hashes_and_independent_computing_lane(self):
        data = REFERENCE
        report = json.loads((data / 'resnet50_optimization_report.json').read_text())
        summary = json.loads((data / 'resnet50_trace_summary.json').read_text())['traces']
        for name, capture in report['captures'].items():
            with self.subTest(name=name):
                with zipfile.ZipFile(data / ('resnet50_' + name + '.zip')) as archive:
                    payload = archive.read('trace_view.json')
                self.assertEqual(hashlib.sha256(payload).hexdigest(), capture['sha256'])
                trace = json.loads(payload, parse_float=Decimal)
                events = trace if isinstance(trace, list) else trace['traceEvents']
                marker = next((e for e in events if e.get('name') == 'resnet50_case_' + name))
                start = Decimal(str(marker['ts']))
                pids = {
                    e['pid']
                    for e in events
                    if e.get('ph') == 'M'
                    and e.get('name') == 'process_name'
                    and (e.get('args', {}).get('name') == 'Overlap Analysis')
                }
                intervals = []
                for event in events:
                    if event.get('ph') == 'X' and event.get('pid') in pids and (event.get('name') == 'Computing'):
                        left = Decimal(str(event['ts'])) - start
                        intervals.append((left, left + Decimal(str(event['dur']))))
                oracle = interval_statistics(intervals, Decimal(str(marker['dur'])))
                self.assertEqual(
                    oracle['compute_union_duration_us'],
                    summary['resnet50_' + name]['compute']['compute_union_duration_us'],
                )


class RunnerTest(unittest.TestCase):
    """Check CLI portability and immutable workload helpers."""

    def test_offline_help_needs_no_framework(self):
        path = Path(__file__).with_name('npu_scalar_sync.py')
        result = subprocess.run([sys.executable, str(path), '--help'], capture_output=True, check=True, text=True)
        self.assertIn('prepare', result.stdout)
        self.assertIn('unpack', result.stdout)

    def test_offline_analysis_command_writes_both_cases(self):
        runner = Path(__file__).with_name('npu_scalar_sync.py')
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'analysis.json'
            subprocess.run(
                [
                    sys.executable,
                    str(runner),
                    'analyze',
                    str(REFERENCE / 'traces/baseline'),
                    str(REFERENCE / 'traces/deferred'),
                    '--output',
                    str(output),
                ],
                check=True,
                capture_output=True,
                text=True,
            )
            results = json.loads(output.read_text(encoding='utf-8'))['traces']
            self.assertEqual(set(results), {'scalar_sync_case_baseline', 'scalar_sync_case_deferred'})
            self.assertEqual(results['scalar_sync_case_baseline']['event_counts']['aten::item'], 32)
            self.assertEqual(results['scalar_sync_case_deferred']['event_counts']['aten::item'], 0)
            before = results['scalar_sync_case_baseline']['readback']
            after = results['scalar_sync_case_deferred']['readback']
            self.assertEqual((before['item_count'], before['items_with_wait_then_copy']), (32, 32))
            self.assertEqual((before['item_union_us'], before['stream_wait_union_us']), (3410, 585.31))
            self.assertEqual((before['copy_count'], before['copy_union_us']), (32, 1365.81))
            self.assertEqual((after['item_count'], after['items_with_wait_then_copy']), (0, 0))
            self.assertEqual((after['stream_wait_count'], after['stream_wait_union_us']), (1, 18.16))
            self.assertEqual((after['copy_count'], after['copy_union_us']), (1, 44))

    def test_invalid_request_count_is_rejected_before_importing_framework(self):
        runner = Path(__file__).with_name('npu_scalar_sync.py')
        result = subprocess.run(
            [sys.executable, str(runner), 'prepare', '--output', 'unused', '--requests', '0'],
            check=False,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 2)
        self.assertIn('must be positive', result.stderr)

    def test_explicit_capture_count_above_timed_count_is_rejected(self):
        runner = Path(__file__).with_name('npu_scalar_sync.py')
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'run'
            result = subprocess.run(
                [
                    sys.executable,
                    str(runner),
                    'run',
                    '--stage',
                    'baseline',
                    '--assets',
                    directory,
                    '--output',
                    str(output),
                    '--requests',
                    '8',
                    '--profile-requests',
                    '32',
                ],
                check=False,
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 2)
            self.assertIn('--profile-requests cannot exceed --requests', result.stderr)
            self.assertFalse(output.exists())

    def test_measured_sources_and_collection_helpers(self):
        report = json.loads((REFERENCE / 'resnet50_optimization_report.json').read_text())
        current = ast.parse(Path(__file__).with_name('npu_scalar_sync.py').read_bytes())
        with zipfile.ZipFile(REFERENCE / 'resnet50_tuning_run_source.zip') as archive:
            for name, checksum in report['source_sha256'].items():
                self.assertEqual(hashlib.sha256(archive.read(name)).hexdigest(), checksum)
            for filename, functions in [
                ('validate_scalar_windows.py', ['collect', 'timing_trial', 'memory_trial']),
                ('optimize_resnet50_inference.py', ['fold_conv_bn', 'set_format', 'check_logits']),
            ]:
                old = ast.parse(archive.read(filename))
                for name in functions:
                    before = next(n for n in old.body if isinstance(n, ast.FunctionDef) and n.name == name)
                    after = next(n for n in current.body if isinstance(n, ast.FunctionDef) and n.name == name)
                    self.assertEqual(ast.dump(before), ast.dump(after))

    def test_screenshot_provenance_and_reference_reports(self):
        case = Path(__file__).parent
        manifest = json.loads((REFERENCE / 'resnet50_screenshot_manifest.json').read_text())
        for row in manifest['screenshots']:
            self.assertEqual(hashlib.sha256((case / 'figures' / row['file']).read_bytes()).hexdigest(), row['sha256'])
        report = json.loads((REFERENCE / 'resnet50_optimization_report.json').read_text())
        for name, row in report['captures'].items():
            path = REFERENCE / 'traces' / ('resnet50_' + name) / 'trace_view.json'
            self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), row['sha256'])


if __name__ == '__main__':
    unittest.main()
