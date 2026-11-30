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
use super::*;

#[test]
fn hex_encodes_lowercase_pairs() {
    assert_eq!(hex(&[0x00, 0x0f, 0xff]), "000fff");
}

#[test]
fn verify_hash_accepts_exact_content_and_size() {
    let directory = std::env::temp_dir().join(format!(
        "msinsight-trust-{}-{}",
        std::process::id(),
        line!()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join("package.bin");
    std::fs::write(&path, b"update package bytes").unwrap();
    let digest = {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        hash.update(b"update package bytes");
        hex(&hash.finalize())
    };
    let mut file = std::fs::File::open(&path).unwrap();
    assert!(verify_hash(&mut file, &digest, 20).is_ok());
    assert!(verify_hash(&mut file, &digest.to_ascii_uppercase(), 20).is_ok());
    std::fs::remove_dir_all(&directory).ok();
}

#[test]
fn verify_hash_rejects_digest_size_or_content_mismatch() {
    let directory = std::env::temp_dir().join(format!(
        "msinsight-trust-{}-{}",
        std::process::id(),
        line!()
    ));
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join("package.bin");
    std::fs::write(&path, b"update package bytes").unwrap();
    let digest = {
        use sha2::{Digest, Sha256};
        let mut hash = Sha256::new();
        hash.update(b"other bytes");
        hex(&hash.finalize())
    };
    let mut file = std::fs::File::open(&path).unwrap();
    assert_eq!(verify_hash(&mut file, &digest, 19), Err("checksum"));
    let mut file = std::fs::File::open(&path).unwrap();
    assert_eq!(verify_hash(&mut file, &digest, 18), Err("checksum"));
    assert_eq!(verify_hash(&mut file, &digest, 20), Err("checksum"));
    std::fs::remove_dir_all(&directory).ok();
}

#[test]
fn resolve_rejects_invalid_metadata_bytes() {
    let current = "26.0.2".parse().unwrap();
    assert!(matches!(resolve(Vec::new(), &current), Err("manifest")));
}
