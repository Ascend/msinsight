#!/bin/bash
# Playwright owns this process group. Never restart on normal group teardown.
trap 'exit 0' TERM INT HUP
export DYLD_LIBRARY_PATH="$(dirname "$1")"
for attempt in 1 2; do
    "$@"
    status=$?
    echo "$(date -u) profiler_server exited: status=$status attempt=$attempt" >> "$MSINSIGHT_GUI_EXIT_LOG"
done
exit 1
