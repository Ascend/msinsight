/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { showMessage } from '../../../components/feedback/showMessage';

test('each message can be dismissed independently', async () => {
    act(() => {
        showMessage('success', 'Settings saved');
        showMessage('warning', 'Model list truncated');
        showMessage('error', 'Save failed');
    });

    for (const text of ['Model list truncated', 'Save failed', 'Settings saved']) {
        const content = await screen.findByText(text);
        fireEvent.click(within(content).getByRole('button', { name: 'Close' }));
        await waitFor(() => expect(content).not.toBeInTheDocument());
    }
});
