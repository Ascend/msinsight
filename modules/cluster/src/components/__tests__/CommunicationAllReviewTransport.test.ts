/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import type { TFunction } from 'i18next';
import { getTransportTypeSerie } from '../communication/CommunicationMatrix/transportType';
import { type HeatmapData } from '../communication/CommunicationMatrix';
import { MatrixType } from '../communication/CommunicationMatrix/Filter';

const t = ((key: string): string => key) as TFunction;
const datum = (label: string, transportTypes?: string[]): HeatmapData[3]['compare'] => ({
    opName: 'Total Op Info',
    bandwidth: [6],
    transitSize: [300],
    transitTime: [50],
    transportType: [label],
    ...(transportTypes === undefined ? {} : { transportTypes }),
});
const series = (
    compare: HeatmapData[3]['compare'], baseline: HeatmapData[3]['baseline'], isCompare = true,
): any => getTransportTypeSerie({
    data: [['0', '1', compare.transportType[0], { compare, baseline, diff: datum('') }]],
    rankIds: [0, 1],
    type: MatrixType.TRANSPORT_TYPE,
    isCompare,
    t,
});

it('labels changed Mixed type sets as Different instead of Mixed->Mixed', () => {
    const result = series(datum('Mixed', ['HCCS', 'PCIE']), datum('Mixed', ['HCCS', 'RDMA']));
    expect(result.data[0][2]).toBe(1);
    expect(result.label.formatter({ value: result.data[0] })).toBe('Different');
    const tooltip = result.tooltip.formatter({ data: result.data[0] });
    expect(tooltip).toContain('HCCS, PCIE');
    expect(tooltip).toContain('HCCS, RDMA');
});

it('keeps Mixed for equal type sets regardless of order and duplicates', () => {
    const result = series(datum('Mixed', ['RDMA', 'HCCS', 'RDMA']), datum('Mixed', ['HCCS', 'RDMA']));
    expect(result.data[0][2]).toBe(0);
    expect(result.label.formatter({ value: result.data[0] })).toBe('Mixed');
});

it('preserves direction and labels for legacy single-type changes', () => {
    const result = series(datum('RDMA'), datum('HCCS'));
    expect(result.data[0][2]).toBe(1);
    expect(result.label.formatter({ value: result.data[0] })).toBe('HCCS->RDMA');
});

it('preserves the label for an unchanged legacy type', () => {
    const result = series(datum('HCCS'), datum('HCCS'));
    expect(result.data[0][2]).toBe(0);
    expect(result.label.formatter({ value: result.data[0] })).toBe('HCCS');
});

it('keeps informative transitions when only one side is Mixed', () => {
    const result = series(datum('Mixed', ['HCCS', 'RDMA']), datum('HCCS', ['HCCS']));
    expect(result.data[0][2]).toBe(1);
    expect(result.label.formatter({ value: result.data[0] })).toBe('HCCS->Mixed');
});

it('preserves the Mixed label outside comparison mode', () => {
    const result = series(datum('Mixed', ['HCCS', 'RDMA']), datum(''), false);
    expect(result.data[0][2]).toBe(6);
    expect(result.label.formatter({ value: result.data[0] })).toBe('Mixed');
});
