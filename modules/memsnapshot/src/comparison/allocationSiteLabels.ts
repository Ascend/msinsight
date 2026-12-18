import { isAllocationWrapper } from './allocationAttribution';

interface Frame {
    text: string;
    location: string;
    rank: number;
}

const parseFrame = (line: string): Frame => {
    const match = /^(.*?):(-?\d+)\s+(.+)$/.exec(line);
    const [, file, number, symbol] = match ?? ['', '', '', line];
    const basename = file.split(/[\\/]/).pop();
    const location = file ? file + ':' + number : '';
    const name = symbol.replace(/\(.*$/, '()');
    const text = basename ? name + ' · ' + basename + (Number(number) > 0 ? ':' + number : '') : name;
    const plumbing = isAllocationWrapper(file, symbol) ||
        /(?:^|::)(?:unwind::unwind|CapturedTraceback::gather)\(|^(?:\?\?|start_thread|__clone.*)$/.test(symbol);
    let rank = 2;
    if (plumbing) rank = 3;
    else if (Number(number) > 0) rank = /\.py$/i.test(file) ? 0 : 1;
    return { text, location, rank };
};

interface SiteLabel {
    title: string;
    context?: string;
    pathNumber?: number;
}

// Input is root-first. Rank frames from the allocation end, keeping the closest
// frame first within each rank. Use the entire category before search/pagination.
export function allocationSiteLabels(rows: ReadonlyArray<{ key: string; stack: string }>): Map<string, SiteLabel> {
    const labels = new Map<string, SiteLabel>();
    const byTitle = new Map<string, Array<{ label: SiteLabel; frames: Frame[] }>>();
    for (const row of rows) {
        const frames = row.stack.split(/\r?\n/).map(s => s.trim()).filter(Boolean).reverse().map(parseFrame);
        frames.sort((a, b) => a.rank - b.rank);
        if (!frames.length) continue;
        const title = frames[0].text;
        const label: SiteLabel = { title };
        labels.set(row.key, label);
        const peers = byTitle.get(title) ?? [];
        peers.push({ label, frames });
        byTitle.set(title, peers);
    }
    for (const peers of byTitle.values()) {
        if (peers.length < 2) continue;
        const frequency = new Map<string, number>();
        for (const { frames } of peers) {
            const contexts = new Set([frames[0].location, ...frames.map(frame => frame.text)]);
            for (const context of contexts) frequency.set(context, (frequency.get(context) ?? 0) + 1);
        }
        peers.forEach(({ label, frames }, index) => {
            label.context = frames.find(frame => frame.rank < 3 && frequency.get(frame.text) === 1)?.text;
            if (!label.context && frames[0].location && frequency.get(frames[0].location) === 1) {
                label.context = frames[0].location;
            }
            if (!label.context) label.pathNumber = index + 1;
        });
    }
    return labels;
}
