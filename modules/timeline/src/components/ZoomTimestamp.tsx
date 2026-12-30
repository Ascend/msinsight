/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2025 Huawei Technologies Co.,Ltd.
 *
 * MindStudio is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 * -------------------------------------------------------------------------
 */

import * as React from 'react';
import styled from '@emotion/styled';
import { runInAction } from 'mobx';
import { observer } from 'mobx-react';
import { ResetIcon, PlusIcon as Add, MinusIcon as Del } from '@insight/lib/icon';
import type { Session } from '../entity/session';
import { traceStart } from '../utils/traceLogger';
import { getDuration } from '../utils/humanReadable';
import { Tooltip } from '@insight/lib/components';
import { useTranslation } from 'react-i18next';
import { MAX_ZOOM_DURATION } from '../entity/domain';
import { errorCenter, ErrorCode, i18n, WsError } from '@insight/lib';

const TEXT_WIDTH = 50;
const FONT_SIZE = 12;
const Container = styled.div`
    display: flex;
    align-items: center;
    text-align: center;
    font-size: ${FONT_SIZE}px;
    line-height: 20px;
    height:32px;
    svg {
        cursor: pointer;
    }
`;
const Percentage = styled.span`
    margin: 0 .5em;
    text-overflow: ellipsis;
    width: ${TEXT_WIDTH}px;
    user-select: none;
`;
const Controller = styled.div`
  display: flex;
  align-items: center;
  text-align: center;
  background: ${(props): string => props.theme.bgColorCommon};
  border-radius: 4px;
  padding: 1px 6px;
  margin-left: 8px;
`;

export const ZoomTimestamp = observer(({ session }: { session: Session }) => {
    const { t } = useTranslation();
    const { zoom, isLowerBound, isUpperBound, isResetDisabled, totalDuration } = React.useMemo(() => ({
        zoom: getDuration(session.domain.duration, { precision: session.isNsMode ? 'ns' : 'ms', maxChars: TEXT_WIDTH / FONT_SIZE }),
        isLowerBound: session.domain.isLowerBound,
        isUpperBound: session.domain.isUpperBound,
        isResetDisabled: session.endTimeAll === undefined,
        totalDuration: session.endTimeAll === undefined ? '-' : getDuration(session.endTimeAll - session.domain.startTimeAll, { maxChars: TEXT_WIDTH / FONT_SIZE }),
    }), [session.domain.duration, session.domain.startTimeAll, session.endTimeAll]);

    return <Container>
        <Tooltip title={t('tooltip:reset')}><ResetIcon
            data-testid={'tool-reset'}
            disabled={isResetDisabled}
            onClick={(): void => {
                runInAction(() => {
                    session.setDomainWithoutHistory({ domainStart: session.domain.startTimeAll, domainEnd: session.endTimeAll ?? session.domain.defaultDuration });
                    session.contextMenu.zoomHistory = [];
                });
            }}
        /></Tooltip>
        <Controller>
            <Tooltip title={t('tooltip:del')}>
                <Del
                    data-testid={'tool-zoom-in'}
                    disabled={isUpperBound}
                    onClick={(): void => {
                        if (session.domain.duration >= MAX_ZOOM_DURATION) {
                            errorCenter.handleError(new WsError(ErrorCode.ZOOM_LIMIT_WARNING, i18n.t('timeline:zoomOutLimitWarning', { maxDuration: MAX_ZOOM_DURATION / 60 / 1e9 })));
                            return;
                        }
                        runInAction(() => {
                            traceStart('zoomProportion', { action: 'zoomProportion' });
                            session.zoom = { zoomCount: 1 };
                        });
                    }}
                />
            </Tooltip>
            <Tooltip title={t('zoomTooltips', { ns: 'timeline', zoom, totalDuration })}>
                <Percentage>{zoom}</Percentage>
            </Tooltip>
            <Tooltip title={t('tooltip:add')}>
                <Add
                    data-testid={'tool-zoom-out'}
                    disabled={isLowerBound}
                    onClick={(): void => {
                        runInAction(() => {
                            traceStart('zoomProportion', { action: 'zoomProportion' });
                            session.zoom = { zoomCount: -1 };
                        });
                    }}
                />
            </Tooltip>
        </Controller>
    </Container>;
});
