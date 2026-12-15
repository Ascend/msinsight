import React from 'react';
import { ClassNames, useTheme } from '@emotion/react';
import { CheckOutlined } from '@ant-design/icons';
import { Select, type SelectProps } from 'antd';

export function ComparisonSelect<T extends string | number | null>(props: SelectProps<T>): React.ReactElement {
    const theme = useTheme();
    return <ClassNames>{({ css }) => <Select<T> {...props}
        className={css({
            maxWidth: '100%',
            '&&& .ant-select-selector': {
                borderRadius: 6,
                background: theme.bgColorCommon,
                color: theme.textColorPrimary,
                border: `1px solid ${theme.borderColorLighter}`,
                boxShadow: 'none',
            },
            '.ant-select-arrow, .ant-select-selection-placeholder': { color: theme.textColorSecondary },
        })}
        popupClassName={css({
            '&&': {
                padding: 4,
                borderRadius: 7,
                border: `1px solid ${theme.borderColorLighter}`,
                background: theme.bgColorCommon,
                boxShadow: '0 3px 10px rgba(0,0,0,.12)',
            },
            '&& .ant-select-item-option': { color: theme.textColorPrimary, borderRadius: 4, fontSize: 12 },
            '&& .ant-select-item-option-selected:not(.ant-select-item-option-disabled)': {
                background: theme.bgColorLight, fontWeight: 600, color: theme.textColorPrimary,
            },
            '&& .ant-select-item-option-active:not(.ant-select-item-option-disabled)': { background: theme.borderColorLight },
            '&& .ant-select-item-option-disabled': { color: theme.textColorDisabled },
        })}
        menuItemSelectedIcon={<CheckOutlined />} />}</ClassNames>;
}
