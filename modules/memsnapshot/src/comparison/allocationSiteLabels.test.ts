import { allocationSiteLabels } from './allocationSiteLabels';

const runtime = 'libtorch_npu.so:0 torch_npu::unwind::unwind()';
const wrapper = '/env/site-packages/torch_npu/contrib/transfer_to_npu.py:182 decorated';

it('uses source frames, then adds a caller only to ambiguous allocation titles', () => {
    const rows = [
        { key: 'optimizer', stack: ['fsdp_utils.py:227 load_fsdp_optimizer', wrapper, runtime].join('\n') },
        ...['infer_batch', 'train_batch'].map((caller, i) => ({
            key: caller, stack: [`base.py:${12 + i} ${caller}`, 'storage.py:1263 _resize_', wrapper, runtime].join('\n'),
        })),
    ];
    const labels = allocationSiteLabels(rows);
    expect(labels.get('optimizer')).toEqual({ title: 'load_fsdp_optimizer · fsdp_utils.py:227' });
    expect(labels.get('infer_batch')).toEqual({ title: '_resize_ · storage.py:1263', context: 'infer_batch · base.py:12' });
    expect(labels.get('train_batch')?.context).toBe('train_batch · base.py:13');
});

it('handles native-only frames, identical basenames, recursion and unattributed bytes', () => {
    const rows = [
        { key: 'native', stack: 'libtorch_cpu.so:0 at::ops::cat(int, long)\n' + runtime },
        { key: 'x', stack: 'C:\\x\\mem.py:2 alloc' }, { key: 'y', stack: '/y/mem.py:2 alloc' },
        { key: 'short', stack: 'app.py:3 run' }, { key: 'deep', stack: 'app.py:3 run\napp.py:3 run' },
        { key: 'empty', stack: '' },
    ];
    const labels = allocationSiteLabels(rows);
    expect(labels.get('native')?.title).toBe('at::ops::cat() · libtorch_cpu.so');
    expect(labels.get('x')?.context).toBe('C:\\x\\mem.py:2');
    expect(labels.get('y')?.context).toBe('/y/mem.py:2');
    expect(labels.get('short')?.pathNumber).toBe(1);
    expect(labels.get('deep')?.pathNumber).toBe(2);
    expect(labels.has('empty')).toBe(false);
});

it.each(['_call_impl', 'Module._wrapped_call_impl'])('keeps %s out of the allocation-source title', wrapperName => {
    const rows = [{ key: 'function', stack: 'model.py:10 Model.forward\n/env/site-packages/torch/nn/modules/module.py:100 ' + wrapperName }];
    expect(allocationSiteLabels(rows).get('function')?.title).toBe('Model.forward · model.py:10');
});

it('keeps a business function named _call_impl as the allocation source', () => {
    const rows = [{ key: 'business', stack: 'entry.py:1 run\n/app/module.py:100 _call_impl' }];
    expect(allocationSiteLabels(rows).get('business')?.title).toBe('_call_impl · module.py:100');
});

it.each(['decorated', 'decorate_context'])('keeps the business decorator %s as the allocation-source title', name => {
    const rows = [{ key: 'business', stack: `entry.py:1 run\n/app/transfer_to_npu.py:100 ${name}` }];
    expect(allocationSiteLabels(rows).get('business')?.title).toBe(`${name} · transfer_to_npu.py:100`);
});
