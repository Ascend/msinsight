import { beginProjectChange, endProjectChange, projectForPrompt } from './projectGuard';

const source = { remote: 'localhost', port: 9000, projectName: 'A', projectPath: ['/a'], children: [] };
const session: Parameters<typeof projectForPrompt>[0] = {
    activeDataSource: { ...source, projectPath: ['/a/selection'], selectedFileType: 'PROJECT', selectedFilePath: '/a/selection' },
    dataSources: [source],
    loading: false,
    toBeActivedProject: undefined,
};

test('prompt requests read the current project without reserving it', () => {
    expect(projectForPrompt(session)).toEqual({ name: 'A', path: '/a' });
    expect(projectForPrompt({ ...session, loading: true })).toBeUndefined();
    expect(projectForPrompt({ ...session, toBeActivedProject: session.activeDataSource })).toBeUndefined();
    expect(projectForPrompt(session)).toEqual({ name: 'A', path: '/a' });
});

test('prompts wait for all concurrent project changes to finish', () => {
    beginProjectChange();
    beginProjectChange();
    endProjectChange();
    expect(projectForPrompt(session)).toBeUndefined();
    endProjectChange();
    expect(projectForPrompt(session)?.name).toBe('A');
});
