import type { Session } from '../entity/session';

type ProjectSession = Pick<Session, 'activeDataSource' | 'dataSources'>;
type PromptSession = ProjectSession & Pick<Session, 'toBeActivedProject' | 'loading'>;

let pendingChanges = 0;

export const currentAgentProject = (session: ProjectSession): { name: string; path: string } => {
    const active = session.activeDataSource;
    const source = session.dataSources?.find(item => item.projectName === active.projectName) ?? active;
    return { name: active.projectName, path: source.projectPath?.[0] ?? '' };
};

export const projectForPrompt = (session: PromptSession): { name: string; path: string } | undefined => {
    if (pendingChanges !== 0 || session.toBeActivedProject !== undefined || session.loading) return undefined;
    return currentAgentProject(session);
};

export const beginProjectChange = (): void => { pendingChanges++; };

export const endProjectChange = (): void => { pendingChanges--; };
