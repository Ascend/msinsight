/*
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
 * MindStudio is licensed under Mulan PSL v2.
 */

export const copyToClipboard = async (value: string): Promise<boolean> => {
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(value);
            return true;
        } catch {
            // Embedded WebViews may restrict the async Clipboard API.
        }
    }
    const focused = document.activeElement;
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    try {
        textarea.select();
        return Boolean(document.execCommand?.('copy'));
    } catch {
        return false;
    } finally {
        textarea.remove();
        if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    }
};
