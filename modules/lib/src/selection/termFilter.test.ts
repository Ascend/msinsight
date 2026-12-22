/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *          http://license.coscl.org.cn/MulanPSL2
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FITNESS FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import { isTerm } from './termFilter';

test.each([
    '2D', '3D', '16-bit', 'L1', 'L2 Cache', 'L3', 'HBM2e', 'FP16', 'BF16', 'INT8', 'Ascend Hardware', 'NPU Metrics',
    '总时间(us)', '时长 (μs)', '大小(KB)', '带宽(GB/s)', '峰值(%)', '事件占比(%)', '区间未释放总量(KBytes)',
    'Stall Sampling(All Samples)', 'aten::clone', 'aten::empty_strided', 'ApplyAdamWV2', 'AI_VECTOR_CORE', 'RVECLD', 'SIMT_LDG',
    'SDMA', 'verl', 'GRPO', 'ActorRollout', 'Kernel Name', 'Megatron-LM (tp-cp-ep-dp-pp)', 'FlashAttentionScore',
    'L0A', 'MatMulV2', 'Stage 1', 'Duration(us)', 'AICore Utilization', 'A'.repeat(200), '多行\n术语\n定义',
    '带宽\n(%)', '总时间\n(us)', 'Ascend 910B\n带宽', '带宽\r\n  \r\n(%)',
    'Ascend 910B', '昇腾910B', 'DeepSeek-R1-Distill-Qwen-7B', 'Llama-70B',
    'deadbeef', 'L2Bandwidth', 'HBM2 bandwidth', 'core utilization', 'step time',
    'Ascend 910B 芯片', 'Yi-34B', 'Qwen2.5-7B-Instruct', '计算/通信/同步', 'Zero2/Zero1', 'GB/s',
    'API Key 配置说明', 'Token latency: 5 ms', '[WARN] 等待时间超过 5ms', 'Access Token 的作用是什么', 'API Key：用于身份认证',
    'FP16 / BF16', '最快卡ID：10，最快卡耗时：25.021020ms', 'A/B', '/lgtm', '/tmpfs', '/homework',
    'A'.repeat(201), 'A'.repeat(500), 'a\nb\nc\nd', 'a\nb\nc\nd\ne', '\n\r\n a\r\nb\r\n\r\nd\r\ne \r\n\n',
])('allows %s', text => expect(isTerm(text)).toBe(true));

test.each([
    '', '   ', 'A'.repeat(501), ' ' + 'A'.repeat(500), 'a\nb\nc\nd\ne\nf', 'a\r\nb\r\n\r\nd\r\ne\r\nf', '123', '-3.14', '32.5%', '1.2e-3', '209.088 ms',
    '209.088 µs', '209.088 μs', '1.2e-3 ms', '64 MiB/s', '120 FPS', '0x1134e2d8',
    '2024-06-19 14:04:40', '14:04:40.123', '2024-06-19T14:04:40.123Z', '10-20',
    '1x3x224x224', '[16, 1024]', '3/10', 'rank 0', 'Device 0', 'Stream 12', 'Card 1',
    'Thread 1024', 'Step 3', 'NaN', 'Infinity', 'N/A', 'null', '--', '—',
    ...'ns us ms s min h B KB MB GB TB KiB MiB GiB FLOPS GOPS TOPS Hz MHz GHz'.split(' ').map(unit => '1 ' + unit),
])('rejects %s', text => expect(isTerm(text)).toBe(false));

test.each([
    '指标\n714，4294967295', '指标\n1.0 / 2.0', '耗时\n1e+3、2E-2',
    '显存峰值\n10282.75MB', '分析结果\n计算\n通信\n25.021020ms。\n建议',
    '714\nconnectionId\n4294967295', 'taskId\n714', 'address\n0x1134e2d8', 'startTime\n2026-12-21 10:00:00',
    'id\n123e4567-e89b-12d3-a456-426614174000', 'op\n暂无数据', 'Ascend 910B\n714', 'taskId\r\n 714 \r\nconnectionId',
])('rejects multiline selections containing a noise line: %s', text => expect(isTerm(text)).toBe(false));

test.each([
    '991us710ns', '691ms246us430ns', '171us460ns', '2501hour 59min 59s 254ms 740μs 991ns',
    '5hour 33min 20s', '-33s -300ms', '3s 723ms 004us 005ns', '2hours30min', '1hr2s', '1h10µs',
    '128 MB', '128B', '25.021020ms。', '3ms / 6ms', '8MB, 25.90%', '10毫秒', '512字节',
    '1小时 5分钟 20秒', '15微秒、20纳秒', '32字节/秒', '（25%）',
    'Δ 128.000 KB', 'Δ-5us', '(+12.3%)', '(-5%)', '2.5x', '100 cycles', '1 cycle', '1 byte', '128 bytes',
    '1 GB/秒', '20 MB/秒', '500 KB/秒', '2 GB / s', '5 MB / 秒', '1e3 / 2ms', '2E-3，1e+8',
])('rejects compound times, differences and quantities: %s', text => expect(isTerm(text)).toBe(false));

test.each([
    '峰值 128B', 'Ascend 910B 5 ms', 'Llama-70B 20%',
    '在当前通信域内，存在较明显快慢卡问题。请关注与快卡通信时长差异较大的卡与通信算子，其差值可能存在一定优化空间。最快卡ID：0，最快卡耗时：25.021020ms',
    'Noticeable fast-slow communication imbalance exists in the current domain. Pay attention to ranks and operators with large communication ' +
        'time gaps versus fast rank, as these may offer optimization opportunities. Fastest rank ID：0, Fastest rank elapsed time：25.021020ms',
    '如果通信算子的[开始时间, 结束时间]和某个matmul算子的[开始时间, 结束时间]有重叠，且它的SDMA带宽小于14.4GB/s，则认为该通信算子带宽抢占。',
    '频率最大降频超过25%，可能会导致计算时间变长，具体请查看AI Core Freq泳道',
    '专家建议\n快慢卡存在差异\n最快卡耗时：25.021020ms\n请关注通信时长',
    '分析结果\n计算耗时 8ms\n\n通信耗时 5ms\n建议优化通信',
    '显存峰值：10282.75MB', '带宽 0.0706GB/秒', '事件占比 95.50 %', '耗时2365258.380000us',
    'Kernel duration: 12.5 ms (slow)', '建议将通信带宽提升至 2.50 GB/s，以减少等待时间',
])('allows meaningful advice and metric summaries: %s', text => expect(isTerm(text)).toBe(true));

test.each([
    'worker-node-01 Rank 0', 'Socket 0', 'Socket 1', 'ie_0', 'rank_0', 'card_0', 'pid_123', 'tid 0',
    'device-1', 'stream #9', 'thread_32', 'step-4', 'core3', 'node-01', 'Process 3430895',
    'localhost.localdomain2152938157304401006_0', '(0, 1, 2, 3, 4, 5, 6, 7):unknown_1', '(0):group-1',
    'core0.veccore0', 'npu.aicore3.cubecore2',
])('rejects instance labels: %s', text => expect(isTerm(text)).toBe(false));

test.each([
    'C:\\Users\\demo\\trace\\full_db', '\\\\server\\share\\full_db', '/test/vec_add1_simt.cpp:50',
    '文件路径：/home/demo/profiler', '文件路径：C:\\Users\\demo\\profiling', '路径（/home/demo/profiler）', '日志，/var/log/trace',
    '/tmp', '/home', '路径：/tmp', '位置（/etc）', 'dir=/var，', '目录 /usr 已存在', '/opt/', '/root', '/proc', '/sys', '/dev', '/bin', '/sbin', '/mnt',
    '/data/profiling/full_db', 'cluster_analysis.db', 'test.py:10', 'foo.cpp:50', 'at foo.py:10:2',
    'File "...", line 10', 'File "test.py", line 10, in main', 'Traceback: File "worker", line 10', '堆栈：File \'worker\', line 7',
    'root=/opt/demo/run', 'path:C:\\demo\\trace', 'log,/var/tmp/demo', 'dir;../demo', '读取 ./trace', '路径：~/demo', 'dir=..\\demo',
    '见 http://example.org', '详情：https://example.org/demo', '请查看https://example.org', 'ftp://example.org', 'file:///tmp/demo',
    '调用：worker.mjs，失败', 'worker.cjs:2:3, error', '使用（App.tsx）渲染', 'file=App.jsx;', '见 weights.pkl。', '加载“model.pickle”失败',
])('rejects paths and stack lines: %s', text => expect(isTerm(text)).toBe(false));

test.each([
    '耗时 5ms；password=EXAMPLE', '训练耗时 5ms，apiKey=EXAMPLE', '配置：password=EXAMPLE', 'API Key=EXAMPLE',
    '参数（Access Token: EXAMPLE）', '配置【Secret Key=EXAMPLE】', '(passwd=EXAMPLE)', '[api_key=EXAMPLE]', '配置。“authorization: EXAMPLE”',
    'Authorization: EXAMPLE', 'password=demo', 'passwd: demo', 'config,api_key=EXAMPLE', '{"access-token":"demo"}',
    'config; \'secret_key\': \'EXAMPLE\'', '结果\nAPIKey: demo\n说明',
])('rejects credential assignments: %s', text => expect(isTerm(text)).toBe(false));

test.each([
    '第 3 页', '共 200 条', '20 条/页', '跳至', '页', '请选择', '暂无数据', '未采集到数据',
    'No data', 'none', '查看更多', '点击此处查看详情', '请点击刷新', 'Ctrl + 滚轮',
])('rejects pagination and UI hints: %s', text => expect(isTerm(text)).toBe(false));

test.each([
    '123e4567-e89b-12d3-a456-426614174000', 'a3f5c9d1', 'F00D1234ABCD', '2026-12-18 11:30:38 UTC',
    '2026-12-18 11:30:38 GMT+08:00', '2026年12月18日',
])('rejects hashes, UUIDs and dates: %s', text => expect(isTerm(text)).toBe(false));

function allowed(html: string): boolean {
    const root = document.createElement('div');
    root.innerHTML = html;
    const range = document.createRange();
    range.selectNodeContents(root);
    return isTerm(range.toString(), range);
}

test.each([
    '<input>', '<textarea></textarea>', '<select></select>', '<canvas></canvas>',
    '<button>MatMul</button>', '<a>MatMul</a>', '<span role="button">MatMul</span>', '<span class="ant-btn">MatMul</span>',
    '<div class="ant-pagination">Next</div>', '<div class="ant-empty">Empty</div>', '<span class="ant-select-selection-placeholder">Select</span>',
    '<b contenteditable></b>', '<b role="menu"></b>', '<b data-no-selection></b>',
    '<div data-stack>forward</div>', '<span data-path>demo</span>', '<pre data-no-selection>return result</pre>',
    '<b class="insight-selection-popup"></b>', '<b class="call-stack"></b>', '<div data-testid="callStackLine">MatMul</div>', '<b data-file-path></b>',
])('excludes an intervening %s even when both endpoints are safe', element => {
    expect(allowed('operator' + element + 'name')).toBe(false);
});

test.each(['data-stack', 'data-path', 'data-no-selection'])('only the marked %s value blocks a nested selection', attribute => {
    const root = document.createElement('div');
    root.innerHTML = `<span>Call stack</span><div ${attribute}><b>forward</b></div>`;
    const range = document.createRange();
    range.selectNodeContents(root.querySelector('b')?.firstChild as Text);
    expect(isTerm(range.toString(), range)).toBe(false);
    range.selectNodeContents(root.querySelector('span') as HTMLElement);
    expect(isTerm(range.toString(), range)).toBe(true);
});

test('checks cell structure even when Range.toString contains no tabs', () => {
    expect(allowed('<table><tr><td>MatMul</td><td>64</td></tr></table>')).toBe(false);
    expect(allowed('<b role="gridcell">Op</b><b role="gridcell">42</b>')).toBe(false);
    expect(allowed('<table><tr><th>64 KB</th></tr></table>')).toBe(false);
    expect(allowed('<table><tr><th>大小(KB)</th><th>FP16</th></tr></table>')).toBe(true);
});
