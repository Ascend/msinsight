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
import React from 'react';
import * as testing from '@testing-library/react';
import { renderUpdate } from './testing/fixtures';
import { UpdateActions, UpdateButton } from './UpdateControls';
import libPackage from '../../../lib/package.json';

const { screen } = testing;

test('the shared button entry is also exported for real frontend builds', () => {
    expect(libPackage.exports['./components/MIButton']).toBe('./src/components/MIButton.tsx');
});

test.each(['dark', 'light'] as const)('update actions use the UCD button sizing in %s mode', theme => {
    renderUpdate(<UpdateActions>
        <UpdateButton>Version history</UpdateButton>
        <UpdateButton type="primary">Update now</UpdateButton>
        <UpdateButton disabled>Unavailable</UpdateButton>
    </UpdateActions>, { theme });
    for (const button of screen.getAllByRole('button')) {
        expect(button).toHaveClass('update-button');
        expect(button).toHaveStyle({ minHeight: '40px', minWidth: '80px', borderRadius: '9px' });
    }
    expect(screen.getByRole('button', { name: 'Unavailable' })).toBeDisabled();
});
