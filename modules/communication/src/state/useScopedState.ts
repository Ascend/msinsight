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
import { useState, type Dispatch, type SetStateAction } from 'react';

/** Reset local filters before effects can request a new scope with the previous scope's settings. */
export function useScopedState<T>(scope: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
    const [previous, setPrevious] = useState(scope);
    const [value, setValue] = useState(initial);
    if (previous !== scope) {
        setPrevious(scope);
        setValue(initial);
        return [initial, setValue];
    }
    return [value, setValue];
}
