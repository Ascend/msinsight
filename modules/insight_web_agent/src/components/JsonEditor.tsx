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
import CodeMirror, * as editor from '@uiw/react-codemirror';
import { json, jsonLanguage } from '@codemirror/lang-json';
import styled from '@emotion/styled';
import { useTheme } from '@emotion/react';
import React from 'react';

const EditorContainer = styled.div`
    min-width: 0;
    overflow: hidden;
    background: ${(props): string => props.theme.bgColor};

    .cm-editor,
    .cm-gutters {
        background: ${(props): string => props.theme.bgColor};
        color: ${(props): string => props.theme.textColorPrimary};
    }

    .cm-editor {
        min-height: 320px;
        font-size: 13px;
    }

    .cm-gutters {
        border-right-color: ${(props): string => props.theme.borderColor};
        color: ${(props): string => props.theme.textColorSecondary};
    }

    .cm-activeLine,
    .cm-activeLineGutter {
        background: ${(props): string => props.theme.mode === 'dark'
        ? props.theme.primaryColorLight3
        : props.theme.primaryColorLight4} !important;
    }

    .cm-selectionBackground,
    .cm-focused .cm-selectionBackground,
    .cm-content ::selection {
        background: ${(props): string => props.theme.mode === 'dark'
        ? 'rgba(50, 145, 254, 0.38)'
        : 'rgba(0, 119, 255, 0.22)'} !important;
    }

    .cm-focused {
        outline: none;
    }

    .cm-scroller {
        max-height: 480px;
        font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
        line-height: 1.6;
    }
`;

type FieldResets = (config: Record<string, unknown>) => Record<string, unknown> | undefined;

// Apply dependent edits in the user's transaction so the cursor stays in the field being typed.
const resetJsonFields = (fieldResets: FieldResets): editor.Extension => editor.EditorState.transactionFilter.of((transaction) => {
    if (!transaction.docChanged || transaction.annotation(editor.ExternalChange)) return transaction;
    const text = transaction.newDoc.toString();
    let config;
    try {
        config = JSON.parse(text);
    } catch {
        return transaction;
    }
    if (!config || typeof config !== 'object' || Array.isArray(config)) return transaction;
    const resets = fieldResets(config);
    if (!resets) return transaction;
    const properties = jsonLanguage.parser.parse(text).topNode.getChild('Object')?.getChildren('Property') ?? [];
    const changes = [];
    for (const property of properties) {
        const key = property.firstChild;
        const value = property.lastChild;
        if (!key || !value) continue;
        const name = JSON.parse(text.slice(key.from, key.to));
        if (!Object.hasOwn(resets, name)) continue;
        const insert = JSON.stringify(resets[name]);
        if (insert !== text.slice(value.from, value.to)) changes.push({ from: value.from, to: value.to, insert });
    }
    return changes.length ? [transaction, { changes, sequential: true }] : transaction;
});

interface JsonEditorProps {
    value: string;
    onChange: (value: string) => void;
    fieldResets?: FieldResets;
    ariaLabel: string;
    readOnly?: boolean;
}

export const JsonEditor = ({ value, onChange, ariaLabel, readOnly = false, fieldResets }: JsonEditorProps): JSX.Element => {
    const theme = useTheme();
    return <EditorContainer>
        <CodeMirror
            aria-label={ariaLabel}
            basicSetup={{
                bracketMatching: true,
                closeBrackets: true,
                foldGutter: true,
                highlightActiveLine: true,
                highlightActiveLineGutter: true,
                lineNumbers: true,
            }}
            extensions={fieldResets ? [json(), resetJsonFields(fieldResets)] : [json()]}
            height="320px"
            onChange={onChange}
            readOnly={readOnly}
            theme={theme.mode}
            value={value}
        />
    </EditorContainer>;
};
