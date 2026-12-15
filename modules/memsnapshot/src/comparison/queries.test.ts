import { normalizeSnapshotPath } from './queries';

it('matches the file picker path to the Windows path returned by the parser', () => {
    expect(normalizeSnapshotPath('C:\\Data\\Baseline.pkl')).toBe(normalizeSnapshotPath('c:/data/baseline.pkl'));
    expect(normalizeSnapshotPath('/data/Baseline.pkl')).not.toBe(normalizeSnapshotPath('/data/baseline.pkl'));
});
