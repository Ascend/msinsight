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
//! Installation identity helpers. Interrupted-install gating was removed by
//! decision, so only the deterministic installation key remains: it names the
//! cross-instance installation mutex and keys state records.
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

pub fn installation_key(root: &Path) -> Result<String, &'static str> {
    let root = fs::canonicalize(root).map_err(|_| "install_location")?;
    let name = root.to_string_lossy();
    #[cfg(windows)]
    let name = name
        .strip_prefix("\\\\?\\")
        .unwrap_or(&name)
        .trim_end_matches('\\')
        .to_ascii_lowercase();
    Ok(format!("{:x}", Sha256::digest(name.as_bytes())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn installation_key_is_stable_for_the_same_root() {
        let root = std::env::temp_dir().join(format!(
            "msinsight-key-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let first = installation_key(&root).unwrap();
        let second = installation_key(&root).unwrap();
        assert_eq!(first, second);
        assert_eq!(first.len(), 64);
        std::fs::remove_dir(&root).unwrap();
    }
}
