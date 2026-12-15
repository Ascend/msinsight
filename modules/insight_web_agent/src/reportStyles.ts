/*
 * -------------------------------------------------------------------------
 * This file is part of the MindStudio project.
 * Copyright (c) 2026 Huawei Technologies Co.,Ltd.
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
import type { Theme } from '@emotion/react';
import { light } from '@insight/lib/theme/light';
import { dark } from '@insight/lib/theme/dark';

const themeVariables = (theme: Theme): string => `
    color-scheme: ${theme.mode};
    --mi-bg-color: ${theme.bgColor};
    --mi-bg-color-light: ${theme.bgColorLight};
    --mi-text-color-primary: ${theme.textColorPrimary};
    --mi-text-color-secondary: ${theme.textColorSecondary};
    --mi-border-color: ${theme.borderColor};
    --mi-color-primary: ${theme.primaryColor};
    --mi-color-success: ${theme.successColor};
    --mi-color-warning: ${theme.warningColor};
    --mi-color-danger: ${theme.dangerColor};
    --mi-chart-1: ${theme.colorPalette.royalblue};
    --mi-chart-2: ${theme.colorPalette.turquoise};
    --mi-chart-3: ${theme.colorPalette.mediumorchid};
    --mi-font-family: ${theme.fontFamily};
    --mi-font-size-base: ${theme.fontSizeBase};
    --mi-border-radius-base: ${theme.borderRadiusBase};
`;

// Embedded documents resolve prefers-color-scheme from the embedding iframe's color-scheme.
export const reportStyles = `
    :root { ${themeVariables(light)} }
    @media (prefers-color-scheme: dark) { :root { ${themeVariables(dark)} } }
    *, *::before, *::after { box-sizing: border-box; }
    body {
        margin: 0; padding: clamp(12px, 3vw, 24px);
        font: var(--mi-font-size-base)/1.6 var(--mi-font-family);
        color: var(--mi-text-color-primary); background: var(--mi-bg-color);
    }
    h1, h2, h3 { line-height: 1.4; margin: 1em 0 .4em; }
    h1 { font-size: ${light.fontSizeExtraLarge}; }
    h2 { font-size: ${light.fontSizeLarge}; }
    h3 { font-size: ${light.fontSizeMedium}; }
    p, figure { margin: .5em 0 1em; }
    figcaption, caption, .report-summary { color: var(--mi-text-color-secondary); }
    .report-metric { font-weight: 600; font-variant-numeric: tabular-nums; }
    .report-status {
        display: inline-block; padding: 0 .5em; border-radius: var(--mi-border-radius-base);
        border-inline-start: 3px solid var(--mi-border-color); background: var(--mi-bg-color-light);
    }
    .report-status[data-status="success"] { border-color: var(--mi-color-success); }
    .report-status[data-status="warning"] { border-color: var(--mi-color-warning); }
    .report-status[data-status="danger"] { border-color: var(--mi-color-danger); }
    .report-table { max-width: 100%; overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; }
    th, td { padding: 6px 12px; border-bottom: 1px solid var(--mi-border-color); text-align: start; }
    th { background: var(--mi-bg-color-light); font-weight: 600; }
    .report-number { text-align: end; font-variant-numeric: tabular-nums; }
    button, input, select, textarea { font: inherit; }
    [data-insight-action] { cursor: pointer; }
    [data-insight-action]:focus-visible { outline: 2px solid var(--mi-color-primary); outline-offset: 2px; }
    :where(span, td, strong)[data-insight-action] { text-decoration: underline dotted; text-underline-offset: .2em; }
    tr[data-insight-action]:hover { background: var(--mi-bg-color-light); }
    img, svg, canvas { max-width: 100%; }
    :where(svg text:not([fill])) { fill: var(--mi-text-color-secondary); }
`;
