/*
 * Copyright (c) 2026 Huawei Technologies Co., Ltd.
 *
 * msinsight is licensed under Mulan PSL v2.
 * You can use this software according to the terms and conditions of the Mulan PSL v2.
 * You may obtain a copy of Mulan PSL v2 at:
 *
 *          http://license.coscl.org.cn/MulanPSL2
 *
 * THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
 * EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
 * MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
 * See the Mulan PSL v2 for more details.
 */
import styled from '@emotion/styled';
import { Modal } from 'antd';
import React, { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@insight/lib/components';

const Container = styled.div`
    .ant-modal-content {
        overflow: hidden;
        border: 1px solid ${({ theme }) => theme.borderColor};
        border-radius: 12px;
        background: ${({ theme }) => theme.bgColor};
        box-shadow: ${({ theme }) => theme.boxShadowDark || theme.boxShadow};
    }

    .ant-modal-header {
        padding: 22px 44px 0 24px;
        border: 0;
        background: transparent;
    }

    .ant-modal-title, .ant-modal-close {
        color: ${({ theme }) => theme.textColorPrimary};
    }

    .ant-modal-title {
        font-size: 16px;
        font-weight: 600;
        line-height: 22px;
    }

    .ant-modal-close-x {
        width: 52px;
        height: 52px;
        line-height: 52px;
    }

    .ant-modal-body {
        padding: 10px 24px 0;
        color: ${({ theme }) => theme.textColorSecondary};
        font-size: 13px;
        line-height: 20px;
        overflow-wrap: anywhere;
    }

    .ant-modal-footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        border: 0;
        padding: 20px 24px 22px;
    }

    .ant-modal-footer .ant-btn, .ant-modal-footer .ant-btn + .ant-btn {
        min-width: 56px;
        height: 32px;
        margin: 0;
        border-radius: 8px;
        padding: 0 14px;
    }

    .ant-modal-footer .ant-btn > span {
        font-size: 13px;
        font-weight: 500;
    }
`;

interface ConfirmDialogProps {
    title: ReactNode;
    children: ReactNode;
    confirmText?: string;
    cancelText?: string;
    busy?: boolean;
    confirmDisabled?: boolean;
    onConfirm: () => void;
    onCancel: () => void;
}

export const ConfirmDialog = ({
    title, children, confirmText, cancelText, busy = false, confirmDisabled, onConfirm, onCancel,
}: ConfirmDialogProps): JSX.Element => {
    const { t } = useTranslation('insightWebAgent');
    return <Container>
        <Modal
            centered
            closable={!busy}
            footer={[
                <Button disabled={busy || confirmDisabled} key="confirm" onClick={onConfirm} type="primary">{confirmText ?? t('confirm')}</Button>,
                <Button autoFocus disabled={busy} key="cancel" onClick={onCancel}>{cancelText ?? t('cancel')}</Button>,
            ]}
            getContainer={false}
            keyboard={!busy}
            maskClosable={false}
            maskStyle={{ backgroundColor: 'rgba(0, 0, 0, 0.28)' }}
            onCancel={onCancel}
            open
            title={title}
            width={360}
            zIndex={1100}
        >
            {children}
        </Modal>
    </Container>;
};
