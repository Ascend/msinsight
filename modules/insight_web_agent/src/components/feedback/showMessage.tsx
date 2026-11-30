/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */
import { Global } from '@emotion/react';
import styled from '@emotion/styled';
import { message } from 'antd';
import { t } from 'i18next';
import closeIcon from '../../icons/close.svg';

const messageClassName = 'insight-bot-message';

export const MessageStyles = (): JSX.Element => <Global styles={theme => ({
    'body .ant-message': {
        top: ['80px', 'anchor(--insight-bot-toolbar bottom, 8px)'],
        overflow: 'hidden',
    },
    [`.${messageClassName}`]: {
        '.ant-message-custom-content': {
            display: 'flex',
            alignItems: 'baseline',
        },
        '.ant-message-custom-content > span:not(.anticon)': {
            display: 'flex',
            alignItems: 'flex-start',
            lineHeight: '24px',
            overflowWrap: 'anywhere',
            color: theme.mode === 'dark' ? theme.textColorPrimary : undefined,
        },
        ...(theme.mode === 'dark' && {
            '.ant-message-notice-content': {
                backgroundColor: theme.bgColorLight,
                boxShadow: theme.boxShadowLight,
            },
        }),
    },
})} />;

const MessageCloseButton = styled.button`
    display: inline-grid;
    place-items: center;
    flex-shrink: 0;
    width: 24px;
    height: 24px;
    margin-inline-start: 8px;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    cursor: pointer;

    &::before {
        content: '';
        width: 12px;
        height: 12px;
        background-color: currentColor;
        mask: url(${closeIcon}) center / contain no-repeat;
    }
`;

export const showMessage = (type: 'success' | 'warning' | 'error', text: string): void => {
    const dismiss = message[type]({
        className: messageClassName,
        content: <>
            {text}
            <MessageCloseButton aria-label={t('insightWebAgent:dismiss')} onClick={() => dismiss()} type="button" />
        </>,
    });
};
