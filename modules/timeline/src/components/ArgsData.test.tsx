/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */

// eslint-disable-next-line import/named -- waitFor is re-exported from @testing-library/dom.
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import React from 'react';
import { ThemeProvider } from '@emotion/react';
import { light } from '../../../lib/src/theme/light';
import type { AscendSliceDetail } from '../entity/data';
import { ArgsData } from './ArgsData';

jest.mock('react-i18next', () => ({
    useTranslation: (): { t: (key: string) => string } => ({
        t: (key: string): string => key,
    }),
}));

jest.mock('@insight/lib/icon', () => ({
    ...jest.requireActual('@insight/lib/icon'),
    CaretDownIcon: (): JSX.Element => <span/>,
    AlarmIcon: (): JSX.Element => <span data-testid="alarm-icon"/>,
}));

let mockTooltipProps: any;

jest.mock('@insight/lib/components', () => ({
    ...jest.requireActual('@insight/lib/components'),
    Tooltip: (props: { children: React.ReactNode }): JSX.Element => {
        mockTooltipProps = props;
        return <>{props.children}</>;
    },
}));

const renderArgs = (args: Record<string, unknown>): { rows: HTMLElement[]; text: string } => {
    const detail = { args: JSON.stringify(args) } as AscendSliceDetail;
    const { container } = render(<ArgsData data={detail}/>);
    return {
        rows: Array.from(container.querySelectorAll('.key')),
        text: container.textContent ?? '',
    };
};

const warnedKeys = (rows: HTMLElement[]): string[] => {
    return rows
        .filter((row) => row.querySelector('[data-testid="alarm-icon"]') !== null)
        .map((row) => row.textContent ?? '');
};

describe('ArgsData ambiguous fields', () => {
    it('warns only on the fields listed by the backend and hides the marker', () => {
        const { rows, text } = renderArgs({
            notifyId: '0',
            taskType: 'AllReduce',
            'size(Byte)': '40',
            _ambiguousKeys: ['notifyId', 'taskType'],
        });

        expect(text).not.toContain('_ambiguousKeys');
        expect(warnedKeys(rows)).toEqual(['notifyId', 'taskType']);
        expect(rows.length).toBe(3);
        expect(mockTooltipProps.placement).toEqual('right');
    });

    it('renders every field without a warning when the slice matches the task exactly', () => {
        const { rows, text } = renderArgs({
            operation: 'host to device',
            'size(B)': 1000,
            'bandwidth(GB/s)': 0.000426,
        });

        expect(text).toContain('host to device');
        expect(warnedKeys(rows)).toEqual([]);
    });

    it('warns on the dynamic PMU metric names reported by the backend', () => {
        const { rows } = renderArgs({
            modelId: '48',
            hhh: 111,
            _ambiguousKeys: ['hhh'],
        });

        expect(warnedKeys(rows)).toEqual(['hhh']);
    });
});

const renderTableArgs = (field: string, rows: unknown[], linkUpdater?: (rid: string) => void): HTMLElement => {
    const detail = { args: JSON.stringify({ [field]: rows }) } as AscendSliceDetail;
    const view = render(<ThemeProvider theme={light}><ArgsData data={detail} linkUpdater={linkUpdater}/></ThemeProvider>);
    return view.getByRole('table');
};

const firstColumnValues = (table: HTMLElement): string[] => Array.from(table.querySelectorAll('tbody tr.ant-table-row'))
    .map(row => row.querySelector('td')?.textContent ?? '');

const threeRowOrders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

describe('ArgsData table sorting', () => {
    it.each(['Input Strides', 'Output Dims'])('sorts ragged %s arrays in both directions and restores the original order', async field => {
        const table = renderTableArgs(field, [[4, 8], [2], [3, 4], [1]]);
        const header = within(table).getAllByRole('columnheader')[1];
        expect(firstColumnValues(table)).toEqual(['4', '2', '3', '1']);

        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['2', '1', '3', '4']));
        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['4', '3', '2', '1']));
        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['4', '2', '3', '1']));
    });

    it('sorts an empty tensor row without removing it', async () => {
        const table = renderTableArgs('Input Strides', [[4, 8], [], [3, 4]]);
        fireEvent.click(within(table).getAllByRole('columnheader')[1]);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['', '3', '4']));
    });

    it('sorts null cells together with missing dimensions without losing rows', async () => {
        const table = renderTableArgs('Output Dims', [[4, 8], [2, null], [3, 4], [1]]);
        fireEvent.click(within(table).getAllByRole('columnheader')[1]);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['2', '1', '3', '4']));
    });

    it('sorts nested array cells by their text value', async () => {
        const table = renderTableArgs('Output Dims', [[[4, 8]], [[2, 6]], [[3, 4]], [[1, 2]]]);
        fireEvent.click(within(table).getAllByRole('columnheader')[0]);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['12', '26', '34', '48']));
    });

    describe.each([
        { field: 'Output Dims', cells: [[2], [10], [10, 5]], expected: ['10', '105', '2'] },
        { field: 'Input Strides', cells: [[9], [10], [2, 5]], expected: ['10', '25', '9'] },
    ])('consistent nested $field ordering', ({ field, cells, expected }) => {
        it.each(threeRowOrders)('keeps a transitive order for input permutation %i %i %i', async (first, second, third) => {
            const rows = [cells[first], cells[second], cells[third]].map(cell => [cell]);
            const table = renderTableArgs(field, rows);
            const header = within(table).getAllByRole('columnheader')[0];
            const original = firstColumnValues(table);

            fireEvent.click(header);
            await waitFor(() => expect(firstColumnValues(table)).toEqual(expected));
            fireEvent.click(header);
            await waitFor(() => expect(firstColumnValues(table)).toEqual([...expected].reverse()));
            fireEvent.click(header);
            await waitFor(() => expect(firstColumnValues(table)).toEqual(original));
        });
    });

    it.each(threeRowOrders)('sorts mixed rids consistently for input permutation %i %i %i', async (first, second, third) => {
        const rids = ['2', '10', '10x'];
        const rows = [rids[first], rids[second], rids[third]].map(rid => ({ rid }));
        const linkUpdater = jest.fn();
        const table = renderTableArgs('Requests', rows, linkUpdater);
        const header = within(table).getByRole('columnheader', { name: 'rid' });

        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['2', '10', '10x']));
        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['10x', '10', '2']));
        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(rows.map(row => row.rid)));
        expect(linkUpdater).not.toHaveBeenCalled();
        fireEvent.click(within(table).getByText('10x'));
        expect(linkUpdater).toHaveBeenCalledTimes(1);
        expect(linkUpdater).toHaveBeenCalledWith('10x');
    });

    it('orders empty values, numeric scalars and text independently of the other cell type', async () => {
        const rows = [
            { value: [10], rid: 'array-10' },
            { value: '10', rid: 'number-10' },
            { value: [2], rid: 'array-2' },
            { value: 2, rid: 'number-2' },
            { value: [], rid: 'empty-array' },
            { value: null, rid: 'null' },
            { rid: 'missing' },
            { value: '', rid: 'empty-string' },
            { value: '  ', rid: 'blank-string' },
            { value: false, rid: 'boolean' },
            { value: 'z', rid: 'text' },
        ];
        const table = renderTableArgs('Requests', rows);
        const header = within(table).getByRole('columnheader', { name: 'value' });
        const rowRids = (): string[] => Array.from(table.querySelectorAll('tbody tr.ant-table-row'))
            .map(row => row.querySelectorAll('td')[1].textContent ?? '');
        const empty = ['null', 'missing', 'empty-string', 'blank-string'];

        fireEvent.click(header);
        await waitFor(() => expect(rowRids()).toEqual([
            ...empty, 'number-2', 'number-10', 'empty-array', 'array-10', 'array-2', 'boolean', 'text',
        ]));
        fireEvent.click(header);
        await waitFor(() => expect(rowRids()).toEqual([
            'text', 'boolean', 'array-2', 'array-10', 'empty-array', 'number-10', 'number-2', ...empty,
        ]));
        fireEvent.click(header);
        await waitFor(() => expect(rowRids()).toEqual(rows.map(row => row.rid)));
    });

    it('keeps equivalent numeric rids stable and treats non-finite strings as text', async () => {
        const rids = ['Infinity', '10', 2, '02', '2.0', '0', -1, '-Infinity', 'NaN'];
        const table = renderTableArgs('Requests', rids.map(rid => ({ rid })));
        const header = within(table).getByRole('columnheader', { name: 'rid' });

        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['-1', '0', '2', '02', '2.0', '10', '-Infinity', 'Infinity', 'NaN']));
        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['NaN', 'Infinity', '-Infinity', '10', '2', '02', '2.0', '0', '-1']));
    });

    it('keeps numeric sorting for numbers and numeric string rids, including zero', async () => {
        const table = renderTableArgs('Requests', [{ rid: '10' }, { rid: 2 }, { rid: '0' }]);
        const header = within(table).getByRole('columnheader', { name: 'rid' });
        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['0', '2', '10']));
        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['10', '2', '0']));
    });

    it('does not follow a rid when sorting, but still follows the clicked row after sorting', async () => {
        const linkUpdater = jest.fn();
        const table = renderTableArgs('Requests', [{ rid: 'z-10' }, { rid: 'a-2' }], linkUpdater);
        const header = within(table).getByRole('columnheader', { name: 'rid' });
        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['a-2', 'z-10']));
        expect(linkUpdater).not.toHaveBeenCalled();

        fireEvent.click(within(table).getByText('a-2'));
        expect(linkUpdater).toHaveBeenCalledTimes(1);
        expect(linkUpdater).toHaveBeenCalledWith('a-2');

        fireEvent.click(header);
        await waitFor(() => expect(firstColumnValues(table)).toEqual(['z-10', 'a-2']));
        expect(linkUpdater).toHaveBeenCalledTimes(1);
    });

    it('preserves scalar args, flat arrays and multiline call stacks', () => {
        const { text } = renderArgs({
            enabled: false,
            empty: null,
            'Input Dims': [2, 10],
            'Call stack': 'first\nsecond',
        });
        expect(text).toContain('false');
        expect(text).toContain('null');
        expect(text).toContain('[2, 10]');
        expect(text).toContain('firstsecond');
    });
});
