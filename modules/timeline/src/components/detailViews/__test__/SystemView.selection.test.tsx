/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import type { Session } from '../../../entity/session';
import { DEFAULT_CARD_VALUE, SelectList } from '../SystemView';

jest.mock('../ExpertSystemView', () => ({ ExpertSystemView: [] }));
jest.mock('../EventsView', () => ({ EventView: () => null }));
jest.mock('../TableDataView', () => ({ TableDataView: () => null }));
jest.mock('../StatsSystemView', () => ({ StatsSystemView: [] }));
jest.mock('../../../insight/units/AscendUnit', () => ({ getDetailTimeDisplay: String }));
jest.mock('../../../insight/units/utils', () => ({ getTimeOffset: () => 0 }));

function fixture(): { first: HTMLElement; second: HTMLElement; setKey: jest.Mock } {
    const session = { rankCardInfoMap: new Map(), hasNonFtraceData: true } as Session;
    const setKey = jest.fn();
    const view = render(<SelectList session={session} viewOption={0} selectKey={0} setKey={setKey} card={DEFAULT_CARD_VALUE} />);
    const [first, second] = Array.from(view.container.querySelectorAll<HTMLElement>('.aside-select-item > div:first-child'));
    return { first, second, setKey };
}

function textRange(node: HTMLElement): Range {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range;
}

afterEach(() => {
    jest.restoreAllMocks();
    document.getSelection()?.removeAllRanges();
});

test('selecting label text keeps the current table, clearing the selection restores ordinary clicks', () => {
    const { first, second, setKey } = fixture();
    fireEvent.click(second);
    expect(setKey).toHaveBeenCalledWith(1);
    document.getSelection()?.addRange(textRange(first));
    fireEvent.click(first);
    expect(setKey).toHaveBeenCalledTimes(1);
    expect(second.parentElement).toHaveClass('selected');
    document.getSelection()?.removeAllRanges();
    fireEvent.click(first);
    expect(setKey).toHaveBeenLastCalledWith(0);
    expect(first.parentElement).toHaveClass('selected');
});

test('unrelated text and a collapsed caret do not prevent a table switch', () => {
    const { first, second, setKey } = fixture();
    const selection = document.getSelection();
    selection?.addRange(textRange(first));
    fireEvent.click(second);
    expect(setKey).toHaveBeenCalledWith(1);
    selection?.collapse(first, 0);
    fireEvent.click(first);
    expect(setKey).toHaveBeenLastCalledWith(0);
});

test('a later non-collapsed range can select the clicked label', () => {
    const { first, second, setKey } = fixture();
    const ranges = [textRange(first), textRange(second)];
    // jsdom only supports one range in its native Selection.
    jest.spyOn(document, 'getSelection').mockReturnValue({
        rangeCount: ranges.length, isCollapsed: false, getRangeAt: (index: number) => ranges[index],
    } as Selection);
    fireEvent.click(second);
    expect(setKey).not.toHaveBeenCalled();
    ranges[1].collapse(true);
    fireEvent.click(second);
    expect(setKey).toHaveBeenCalledWith(1);
});
