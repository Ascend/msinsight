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
import React from 'react';
import * as testingLibrary from '@testing-library/react';
import { renderWithProviders } from '../../../../testing/render';
import { light } from '../../../../lib/src/theme/light';
import { coreData } from '../__mock__/data.mock';
import CoreChart from '../detail/CoreOccupancy/CoreChart';
import InstructionTable from '../detail/CoreOccupancy/InstructionTable';
import type { ICoreOccupancy } from '../detail/CoreOccupancy/Index';
import type { ShowAs } from '../detail/CoreOccupancy/Filter';

const { screen } = testingLibrary;

function getCore(name: string): SVGSVGElement {
    const core = screen.getByText(name).closest('svg');
    if (core === null) throw new Error(`Missing core: ${name}`);
    return core;
}

it('renders the populated core with its reported levels and values', () => {
    renderWithProviders(<CoreChart condition={{ showAs: 'cycles', isCompared: false }} data={coreData} />);
    const [cube, vector] = getCore('Core15').querySelectorAll('.subCore');
    expect(cube.querySelector('text')).toHaveTextContent('Cube0');
    expect(cube?.querySelector('rect')).toHaveAttribute('fill', '#679405');
    expect(cube).toHaveTextContent('38');
    expect(vector.querySelector('text')).toHaveTextContent('Vector0');
    expect(vector?.querySelector('rect')).toHaveAttribute('fill', '#81BA06');
});

it('fills unused hardware cores with the no-data color', () => {
    renderWithProviders(<CoreChart condition={{ showAs: 'cycles', isCompared: false }} data={coreData} />);
    const cells = getCore('Core19').querySelectorAll('.subCore rect');
    expect(cells).toHaveLength(6);
    cells.forEach(cell => expect(cell).toHaveAttribute('fill', light.bgColorGrey));
});

it('includes the baseline value in comparison mode', () => {
    renderWithProviders(<CoreChart condition={{ showAs: 'cycles', isCompared: true }} data={coreData} />);
    expect(getCore('Core15').querySelector('.subCore')).toHaveTextContent('38(0)');
});

function makeA6Data(soc: string, opType = 'mix'): ICoreOccupancy {
    const subCoreDetails = coreData.opDetails[15].subCoreDetails
        .filter(subCore => ['Cube0', 'Vector0'].includes(subCore.subCoreName))
        .filter(subCore => opType === 'mix' || subCore.subCoreName.toLowerCase().startsWith(opType))
        .map(subCore => ({ ...subCore, subCoreName: subCore.subCoreName.toLowerCase() }));
    return {
        soc,
        opType,
        advice: '',
        opDetails: [2, 5].map(coreId => ({ coreId, subCoreDetails })),
    };
}

describe.each(['Ascend960DT_966B8', 'Ascend960PR', 'Ascend960'])('A6 Core Occupancy: %s', soc => {
    it.each(['mix', 'vector', 'cube'])('renders two hardware slots for %s without inventing unused cores', opType => {
        const data = makeA6Data(soc, opType);
        renderWithProviders(<CoreChart condition={{ showAs: 'cycles', isCompared: false }} data={data} />);
        expect(document.querySelectorAll('svg.core')).toHaveLength(2);
        for (const name of ['Core2', 'Core5']) {
            const core = getCore(name);
            const slots = core.querySelectorAll('.subCore');
            expect(slots).toHaveLength(2);
            expect(slots[0].querySelector('text')).toHaveTextContent('Cube0');
            expect(slots[1].querySelector('text')).toHaveTextContent('Vector0');
            expect(core).not.toHaveTextContent('Vector1');
            expect(core).toHaveStyle({ height: '199px' });
            expect(core.querySelector('.core-border')).toHaveAttribute('height', '197');
        }
        if (opType === 'vector') {
            expect(getCore('Core2').querySelector('.subCore rect')).toHaveAttribute('fill', light.bgColorGrey);
            expect(getCore('Core2').querySelectorAll('.subCore')[1]).toHaveTextContent('63');
            expect(getCore('Core5').querySelectorAll('.subCore')[1]).toHaveTextContent('63');
        }
    });
});

it.each<[ShowAs, string]>([
    ['cycles', '63(0)'],
    ['throughput', '100Byte(0Byte)'],
    ['cacheHitRate', '5(0)'],
    ['simtVfInstructions', '2629888(0)'],
])('keeps A6 values and baselines for %s', (showAs, expected) => {
    renderWithProviders(<CoreChart condition={{ showAs, isCompared: true }} data={makeA6Data('Ascend960DT_966B8')} />);
    expect(getCore('Core2').querySelectorAll('.subCore')[1]).toHaveTextContent(expected);
});

it.each(['Ascend910B4', 'Ascend910_9391', '910A5', 'Ascend950PR_9579', 'PrefixAscend960DT_966B8'])(
    'keeps the original three slots and height for %s after rendering A6', soc => {
        const condition = { showAs: 'cycles' as const, isCompared: false };
        const { rerender } = renderWithProviders(<CoreChart condition={condition} data={makeA6Data('Ascend960PR')} />);
        rerender(<CoreChart condition={condition} data={{ ...coreData, soc }} />);
        const core = getCore('Core15');
        expect(core.querySelectorAll('.subCore')).toHaveLength(3);
        expect(core).toHaveTextContent('Vector1');
        expect(core.querySelector('.core-border')).toHaveAttribute('height', '278');
        expect(core).not.toHaveAttribute('style');
        rerender(<CoreChart condition={condition} data={makeA6Data('Ascend960DT_966B8')} />);
        expect(getCore('Core2').querySelectorAll('.subCore')).toHaveLength(2);
        expect(getCore('Core2')).toHaveStyle({ height: '199px' });
    },
);

it('shows one Vector row in the A6 SIMT instruction table without merging core columns', () => {
    renderWithProviders(<InstructionTable data={makeA6Data('Ascend960PR', 'vector')} />);
    expect(screen.getByText('Core2')).toBeInTheDocument();
    expect(screen.getByText('Core5')).toBeInTheDocument();
    expect(screen.getByText('vector0')).toBeInTheDocument();
    expect(screen.queryByText('vector1')).not.toBeInTheDocument();
});
