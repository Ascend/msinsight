#!/bin/bash
# Run each spec with fresh servers. Keep failures and artifacts from every file.
set -eu
cd "$(dirname "$0")"
: "${MSINSIGHT_GUI_DATA_DIR:?Set MSINSIGHT_GUI_DATA_DIR to the absolute GUI-test-data directory}"
mkdir -p test-results
results=$(mktemp -d "$PWD/test-results/mac-XXXXXXXX")
echo "Results: $results"
status=0
for spec in src/tests/full-test/*.spec.ts; do
    name=$(basename "$spec" .spec.ts)
    export MSINSIGHT_GUI_EXIT_LOG="$results/$name.exits"
    PLAYWRIGHT_JSON_OUTPUT_NAME="$results/$name.json" npm run test:full:mac -- \
        "$spec" --reporter=list,json --output="$results/$name" || status=1
    if [[ -s "$MSINSIGHT_GUI_EXIT_LOG" ]]; then
        echo "Unexpected profiler_server exit: $MSINSIGHT_GUI_EXIT_LOG" >&2
        status=1
    fi
done
exit "$status"
