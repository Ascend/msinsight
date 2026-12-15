import React from 'react';
import { render } from '@testing-library/react';
import { SnapshotChartCard } from './SnapshotChartCard';

jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('shows the selected window only on the chart whose device has multiple windows', () => {
    const first = { index: 0, startEventId: 0, endEventId: 99, ready: true };
    const second = { index: 1, startEventId: 100, endEventId: 199, ready: true };
    const baseline = { role: 'A' as const, slices: [first], slice: first };
    const candidate = { role: 'B' as const, slices: [first, second], slice: second };
    const charts = (side: typeof candidate): React.ReactElement => <>
        <SnapshotChartCard side={baseline} label="Baseline">{null}</SnapshotChartCard>
        <SnapshotChartCard side={side} label="Comparison">{null}</SnapshotChartCard>
    </>;
    const view = render(charts(candidate));
    expect(view.queryByText('snapshotWindow 1')).toBeNull();
    expect(view.getByText('snapshotWindow 2')).toBeTruthy();
    view.rerender(charts({ ...candidate, slice: first }));
    expect(view.getByText('snapshotWindow 1')).toBeTruthy();
    view.rerender(charts({ ...candidate, slices: [first], slice: first }));
    expect(view.queryByText(/snapshotWindow/)).toBeNull();
});
