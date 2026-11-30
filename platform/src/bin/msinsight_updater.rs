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

//! Standalone native updater executor (`msinsight-updater`).
//! Subcommands:
//!   msinsight-updater relay --plan <relay-plan.json>
//!   msinsight-updater worker --plan <worker-plan.json>
//!   msinsight-updater worker --from-env

#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
#[path = "../updater_bin/mod.rs"]
mod updater_bin;

#[cfg(windows)]
use std::env;
#[cfg(windows)]
use std::fs;
use std::process;
#[cfg(windows)]
use updater_bin::{relay, worker, RelayPlan, WorkerPlan, EXIT_INVALID};

#[cfg(not(windows))]
fn main() {
    process::exit(100);
}

#[cfg(windows)]
fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("relay") => run_relay_cli(&args[1..]),
        Some("worker") => run_worker_cli(&args[1..]),
        _ => EXIT_INVALID,
    };
    process::exit(code);
}

#[cfg(windows)]
fn find_arg_value<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    args.windows(2)
        .find(|w| w[0] == flag)
        .map(|w| w[1].as_str())
}

#[cfg(windows)]
fn run_relay_cli(args: &[String]) -> i32 {
    let Some(plan_path) = find_arg_value(args, "--plan") else {
        return EXIT_INVALID;
    };
    let Ok(bytes) = fs::read(plan_path) else {
        return EXIT_INVALID;
    };
    let Ok(plan) = serde_json::from_slice::<RelayPlan>(&bytes) else {
        return EXIT_INVALID;
    };
    let code = relay::run_relay(&plan);
    let _ = fs::remove_file(plan_path);
    code
}

#[cfg(windows)]
fn run_worker_cli(args: &[String]) -> i32 {
    if args.iter().any(|a| a == "--from-env") {
        let Ok(plan) = worker::plan_from_env() else {
            return EXIT_INVALID;
        };
        return worker::run_worker(&plan);
    }
    let Some(plan_path) = find_arg_value(args, "--plan") else {
        return EXIT_INVALID;
    };
    let Ok(bytes) = fs::read(plan_path) else {
        return EXIT_INVALID;
    };
    let Ok(plan) = serde_json::from_slice::<WorkerPlan>(&bytes) else {
        return EXIT_INVALID;
    };
    worker::run_worker(&plan)
}
