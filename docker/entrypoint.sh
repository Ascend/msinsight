#!/usr/bin/env bash

# -------------------------------------------------------------------------
# This file is part of the MindStudio project.
# Copyright (c) 2026 Huawei Technologies Co.,Ltd.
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

cat <<EOF
MindStudio Insight ${ASCEND_SOFTWARE_VERSION}
Container image Copyright (c) 2026, Huawei Technologies Co., Ltd. All rights reserved.

This container image and its contents are governed by the Huawei Container License Agreement ("License"). By pulling and using the container, you accept the terms and conditions of this License.
A copy of this License is made available in this container at: https://www.hiascend.com/en/legal/ascendhub-download

Note: You agree and undertake that when using Huawei or third-party software in this image, you will comply with the license agreement of the corresponding Huawei or third-party software.

All Ascend container images released in this repository are community editions. They are not intended for commercial support or warranty and are provided solely as references for production practices.
EOF

echo "=== MindStudio Insight Container Starting ==="
echo "Architecture: $(uname -m)"

if (( EUID != 0 )); then
    umask 027
fi

is_writable_dir() {
    [[ -d "$1" && -w "$1" && -x "$1" ]]
}

INSIGHT_RUNTIME_DIR=/run/insight
INSIGHT_LOG_DIR=/var/log/insight
INSIGHT_NGINX_CONF=/etc/nginx/nginx.conf
NGINX_LOG_DIR=/var/log/nginx
if ! is_writable_dir "$INSIGHT_RUNTIME_DIR" || ! is_writable_dir "$INSIGHT_LOG_DIR" ||
   ! is_writable_dir "$NGINX_LOG_DIR"; then
    INSIGHT_RUNTIME_DIR=$(mktemp -d /tmp/insight.XXXXXX) || {
        echo "ERROR: MindStudio Insight needs a writable runtime directory at /run/insight or /tmp." >&2
        exit 1
    }
    INSIGHT_LOG_DIR="$INSIGHT_RUNTIME_DIR/logs"
    NGINX_LOG_DIR="$INSIGHT_RUNTIME_DIR/nginx-logs"
    INSIGHT_NGINX_CONF="$INSIGHT_RUNTIME_DIR/nginx.conf"
    mkdir -p "$INSIGHT_LOG_DIR" "$NGINX_LOG_DIR"
    # Render the fallback configuration from the image's read-only template.
    sed "s|/run/insight/|$INSIGHT_RUNTIME_DIR/|g" /etc/nginx/nginx.conf > "$INSIGHT_NGINX_CONF"
fi
if ! is_writable_dir "${HOME:-}"; then
    export HOME="$INSIGHT_RUNTIME_DIR/home"
    mkdir -p "$HOME"
fi
if ! is_writable_dir "${TMPDIR:-/tmp}"; then
    export TMPDIR="$INSIGHT_RUNTIME_DIR"
fi
export INSIGHT_RUNTIME_DIR INSIGHT_LOG_DIR INSIGHT_NGINX_CONF

# ---- Detect TLS mode ----
NGINX_TEMPLATE_DIR="/etc/nginx/templates"
NGINX_ACTIVE_CONF="$INSIGHT_RUNTIME_DIR/site.conf"

if [ -f /etc/nginx/certs/server.crt ] && [ -f /etc/nginx/certs/server.key ] && [ -f /etc/nginx/certs/ca.crt ]; then
    echo "TLS mode: HTTPS + mTLS (certificates detected)"
    NGINX_SITE_TEMPLATE="$NGINX_TEMPLATE_DIR/nginx.conf"
else
    echo "TLS mode: HTTP (no certificates mounted)"
    NGINX_SITE_TEMPLATE="$NGINX_TEMPLATE_DIR/nginx-http.conf"
fi
if [[ "$NGINX_LOG_DIR" == /var/log/nginx ]]; then
    cp "$NGINX_SITE_TEMPLATE" "$NGINX_ACTIVE_CONF"
else
    sed "s|/var/log/nginx/|$NGINX_LOG_DIR/|g" "$NGINX_SITE_TEMPLATE" > "$NGINX_ACTIVE_CONF"
fi

# ---- Verify backend binary ----
if [ ! -x /opt/insight/backend/profiler_server ]; then
    echo "ERROR: Backend binary not found or not executable: /opt/insight/backend/profiler_server" >&2
    exit 1
fi

# ---- Validate nginx configuration ----
nginx -t -c "$INSIGHT_NGINX_CONF" 2>&1 || { echo "ERROR: nginx config test failed" >&2; exit 1; }

echo "All checks passed. Starting services..."

# ---- Pass through to CMD ----
exec "$@"
