import type { Session } from '../entity/session';
import { beginProjectChange, endProjectChange, projectForPrompt } from './projectGuard';

const session = {
    activeDataSource: { projectName: 'A', projectPath: ['/a/selection'] },
    dataSources: [{ projectName: 'A', projectPath: ['/a'] }],
} as Session;

test('prompt requests read the current project without reserving it', () => {
    expect(projectForPrompt(session)).toEqual({ name: 'A', path: '/a' });
    expect(projectForPrompt({ ...session, loading: true } as Session)).toBeUndefined();
    expect(projectForPrompt({ ...session, toBeActivedProject: session.activeDataSource } as Session)).toBeUndefined();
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
