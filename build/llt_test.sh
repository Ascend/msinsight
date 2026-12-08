#!/bin/bash
# -------------------------------------------------------------------------
# This file is part of the MindStudio project.
# Copyright (c) 2025 Huawei Technologies Co.,Ltd.
#
# MindStudio is licensed under Mulan PSL v2.
# You can use this software according to the terms and conditions of the Mulan PSL v2.
# You may obtain a copy of Mulan PSL v2 at:
#
#          http://license.coscl.org.cn/MulanPSL2
#
# THIS SOFTWARE IS PROVIDED ON AN "AS IS" BASIS, WITHOUT WARRANTIES OF ANY KIND,
# EITHER EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO NON-INFRINGEMENT,
# MERCHANTABILITY OR FIT FOR A PARTICULAR PURPOSE.
# See the Mulan PSL v2 for more details.
# -------------------------------------------------------------------------
set -e

script=$(readlink -f "$0")
route=$(dirname "$script")

function main() {
  export npm_config_build_from_source=true
  export npm_config_audit=false
  export npm_config_strict_ssl=false
  export npm_config_disturl=https://npmmirror.com/mirrors/node
  export npm_config_registry=https://registry.npmmirror.com/
  cd "${route}"/..
  pnpm --dir modules install --frozen-lockfile
  npm run test:ci
  python3 build/test_unite.py
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*|Linux*|Darwin*)
      npm run test:update:native
      npm run test:update:installer
      python_cmd="python3"
      if ! command -v "$python_cmd" >/dev/null 2>&1; then
        python_cmd="python"
      fi
      "$python_cmd" -m pytest build/test_online_update_packaging.py -q
      "$python_cmd" -m pytest build/test_windows_update_worker.py -q
      ;;
    *)
      echo "[UT] Native updater tests were not executed on this unsupported agent."
      ;;
  esac
}

main
