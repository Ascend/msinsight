/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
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
import i18n from '@insight/lib/i18n';
import * as React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import { tableData, tableConfig } from '../__mock__/table.mock';
import { AntTableChart } from '../AntTableChart';
import * as requests from '../../utils/RequestUtils';
import connector from '../../connection';
import { MemoryGraphType } from '../../entity/memorySession';

beforeAll(async () => { await i18n.changeLanguage('enUS'); });

// AntTableChart组件测试，通过构造模拟数据和指定配置项进行测试
describe('test Table in memory', () => {
    const testTable = <AntTableChart tableData={tableData} isCompare={false} {...tableConfig} />;
    beforeAll(() => {
        // To fix the error 'TypeError: window.matchMedia is not a function'
        Object.defineProperty(window, 'matchMedia', {
            value: () => {
                return {
                    matches: false,
                    onchange: null,
                    addListener: jest.fn(),
                    removeListener: jest.fn(),
                    addEventListener: jest.fn(),
                    removeEventListener: jest.fn(),
                    dispatchEvent: jest.fn(),
                };
            },
        });
    });

    // 测试表头是否正确渲染
    it('renders table headers correctly', () => {
        const view = render(testTable);
        const columns = view.getAllByRole('columnheader');
        expect(columns.length - 1).toBe(tableData.columns.length);
        tableData.columns.forEach(column => expect(view.getByText(column.name)).toBeDefined());
    });

    // 测试表格数据行数是否正确，每行数据是否已显示
    it('renders table rows correctly', () => {
        const view = render(testTable);
        const rows = view.getAllByRole('row');
        expect(rows.length).toBe(tableData.rows.length + 1);
        tableData.rows.forEach((row) => {
            Object.values(row).forEach(value => expect(view.getAllByText(value)).toBeDefined());
        });
    });

    it('includes the selected operator name when the position response has no name', async () => {
        const position = {
            id: 'trace-id',
            rankId: '0',
            processId: 'p1',
            threadId: 't1',
            metaType: 'TEXT',
            depth: '1',
            startTime: 1100,
            duration: 50,
        };
        const query = jest.spyOn(requests, 'fetchOperatorPosition').mockResolvedValue(position);
        const send = jest.spyOn(connector, 'send').mockImplementation(() => {});
        const view = render(<AntTableChart tableData={tableData} isCompare={false} {...tableConfig}
            selectedCard={{ cardId: '0', dbPath: '/data.db', index: 0 }} memoryType={MemoryGraphType.DYNAMIC}
            onPageChange={jest.fn()} onFiltersChange={jest.fn()} ref={null} />);

        await act(async () => {
            fireEvent.click(view.getAllByRole('button', { name: 'Show in Timeline' })[0]);
        });

        expect(send).toHaveBeenCalledWith({
            event: 'switchModule',
            body: {
                switchTo: 'timeline',
                toModuleEvent: 'locateUnit',
                params: { ...position, name: tableData.rows[0].name, showSelectedData: true },
            },
        });
        expect(query).toHaveBeenCalledWith(expect.objectContaining({
            name: tableData.rows[0].name, rankId: '0', dbPath: '/data.db',
        }));
    });
});
