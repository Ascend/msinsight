import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { LiveBlockPicker } from './LiveBlockPicker';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('loads IDs on demand and locates a block beyond the first menu page', async () => {
    const samples = [1, 2, 3, 4, 5];
    const group = { stack: 'alloc', samples, blockCount: 45, bytes: '450', blockGroupIndex: 2 };
    const site = { key: 'alloc', stack: 'alloc', samples, count: 45, bytes: 450n, blockGroups: [group] };
    const request = jest.fn().mockResolvedValue({ blockIds: Array.from({ length: 40 }, (_, i) => i + 6), blockTotal: 45 });
    const original = window.request;
    const locate = jest.fn();
    window.request = request;
    try {
        render(<LiveBlockPicker site={site} source={{ path: 'sample', revision: '1', devices: {} }}
            deviceId="0" eventId={70} sliceIndex={0} mosaicPeak locate={locate} />);
        expect(request).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'snapshotComparison.locateLiveBlock' }));
        fireEvent.click(await screen.findByRole('button', { name: 'snapshotComparison.nextBlocks' }));
        fireEvent.click(screen.getByRole('button', { name: '#45' }));
        expect(locate).toHaveBeenCalledWith(45);
        expect(request).toHaveBeenCalledTimes(1);
    } finally {
        window.request = original;
    }
});
