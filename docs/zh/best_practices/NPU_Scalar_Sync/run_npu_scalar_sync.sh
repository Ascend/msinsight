#!/usr/bin/env bash
# Run from any directory; use PYTHON to select the installed matching framework.
set -eo pipefail
CASE_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
if [[ "${1:-}" != "unpack" && "${1:-}" != "analyze" && "${1:-}" != "--help" && "${1:-}" != "-h" ]]; then
    if [[ -n "${CANN_SET_ENV:-}" ]]; then
        if [[ ! -f "$CANN_SET_ENV" ]]; then
            echo "CANN_SET_ENV does not point to a file: $CANN_SET_ENV" >&2
            exit 2
        fi
        source "$CANN_SET_ENV"
    elif [[ -f /usr/local/Ascend/ascend-toolkit/set_env.sh ]]; then
        source /usr/local/Ascend/ascend-toolkit/set_env.sh
    elif [[ -f /usr/local/Ascend/ascend-toolkit/latest/set_env.sh ]]; then
        source /usr/local/Ascend/ascend-toolkit/latest/set_env.sh
    else
        echo "Set CANN_SET_ENV to your matching CANN set_env.sh path." >&2
        exit 2
    fi
fi
exec "${PYTHON:-python3}" "$CASE_DIR/npu_scalar_sync.py" "$@"
