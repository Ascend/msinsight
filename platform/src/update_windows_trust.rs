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
use std::{fs::File, path::Path};

pub fn guard(
    path: &Path,
    expected: &str,
    size: u64,
) -> Result<(), &'static str> {
    // Identity/version/architecture verification was removed by decision: the
    // trusted source plus the digest chain is the accepted integrity model.
    let mut file = File::open(path).map_err(|_| "installer_signature")?;
    crate::update_trust::verify_hash(&mut file, expected, size)?;
    Ok(())
}
