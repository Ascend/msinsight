/* Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
// eslint-disable-next-line import/named -- re-exported from @testing-library/dom.
import { fireEvent, render } from '@testing-library/react';
import { Modal } from 'antd';
import type { Session } from '../../entity/session';
import { handleTimeMakerAction } from '../TimeMakerUtils';

jest.mock('antd', () => ({ Modal: { confirm: jest.fn() } }));
jest.mock('@insight/lib/components', () => ({ Tooltip: () => null }));
jest.mock('@insight/lib/theme', () => {
    const theme = {};
    return { themeInstance: { getThemeType: () => theme } };
});
jest.mock('../../components/base/StyledButton', () => ({ StyledButton: () => null }));
jest.mock('../../components/TimelineMarker', () => ({}));
jest.mock('../../components/charts/ChartInteractor', () => ({ getTimeDifference: () => '' }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string): string => key }) }));

it.each([
    { startTimeAll: -10000, timeStamp: -1000, anotherTimeStamp: undefined, expected: [-3000, 1000] },
    { startTimeAll: -10000, timeStamp: -9500, anotherTimeStamp: -8500, expected: [-10000, -6000] },
    { startTimeAll: -10000, timeStamp: -6000, anotherTimeStamp: -4000, expected: [-7000, -3000] },
    { startTimeAll: 0, timeStamp: 500, anotherTimeStamp: 1500, expected: [0, 4000] },
])('jumps to a marker at $timeStamp with timeline origin $startTimeAll', ({ startTimeAll, timeStamp, anotherTimeStamp, expected }) => {
    const domainRange = { domainStart: 10000, domainEnd: 14000 };
    const session = {
        domain: { startTimeAll, duration: 4000, domainRange },
        domainRange,
        endTimeAll: 20000,
        isNsMode: true,
        timelineMaker: { timelineFlagList: [{ uid: 'marker', timeStamp, timeDisplay: String(timeStamp), anotherTimeStamp }] },
    } as unknown as Session;
    handleTimeMakerAction({ session, onToolTipVisibleChange: jest.fn() });
    const { container } = render((Modal.confirm as jest.Mock).mock.calls[0][0].modalRender());
    fireEvent.click(container.querySelector('.JumpSvgIcon') as SVGElement);
    expect(session.domainRange).toEqual({ domainStart: expected[0], domainEnd: expected[1] });
    if (anotherTimeStamp !== undefined) {
        expect(session.selectedRange).toEqual([timeStamp, anotherTimeStamp]);
    }
});
