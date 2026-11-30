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
import UpdateNotice from './UpdateNotice';
import { candidate, installMediaQuery, renderUpdate } from './testing/fixtures';

const { fireEvent, screen } = testing;

let restoreMediaQuery: () => void;

beforeEach(() => { restoreMediaQuery = installMediaQuery(); });
afterEach(() => { restoreMediaQuery(); });

test('bridge-only platforms can view a notification without authorizing an unsupported install', () => {
    const onView = jest.fn();
    const onStart = jest.fn();
    renderUpdate(<UpdateNotice candidate={candidate} onView={onView} onStart={onStart} onDismiss={jest.fn()} canInstall={false} />);
    expect(screen.getByRole('button', { name: 'Download' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(onView).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Online installation is not yet available/)).toBeInTheDocument();
});

test('notification summarizes two non-empty lines and separates view, update and dismiss', () => {
    const onView = jest.fn();
    const onStart = jest.fn();
    const onDismiss = jest.fn();
    renderUpdate(<UpdateNotice candidate={candidate} onView={onView} onStart={onStart} onDismiss={onDismiss} />);
    expect(screen.getByRole('complementary')).toHaveTextContent('New version available');
    expect(screen.getByRole('complementary')).toHaveTextContent('26.2.0');
    expect(screen.getByRole('complementary')).toHaveTextContent('2026-10-26 ｜ 4 KiB');
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(onView).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(onStart).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss update notification' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
});

test('Escape dismisses the notice without installing or trapping focus', () => {
    const onStart = jest.fn();
    const onDismiss = jest.fn();
    renderUpdate(<UpdateNotice candidate={{ ...candidate, notes: '' }} onView={jest.fn()} onStart={onStart} onDismiss={onDismiss} />);
    expect(screen.getByText('New version available')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Details' }), { key: 'Escape' });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
test('downloaded stage in notice displays restart to install action', () => {
    const onStart = jest.fn();
    renderUpdate(<UpdateNotice candidate={candidate} onView={jest.fn()} onStart={onStart} onDismiss={jest.fn()} stage="downloaded" />);
    expect(screen.getByText('Update ready')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Install & restart' }));
    expect(onStart).toHaveBeenCalledTimes(1);
});
