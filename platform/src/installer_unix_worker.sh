#!/bin/sh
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
# Narrow install executor. It never starts the business application or kills processes.
set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
platform=$1 target=$2 payload=$3 commit=$4 parent=$5 state=$6 task=$7
backend=${8:-0}
resource_helper=${9:-}
installer=${10:-} metadata=${11:-} version=${12:-} arch=${13:-}
control_helper=${14:-}
expected_sha256=${15:-}
expected_size=${16:-}
secure= touched=0 persistent=0 outcome=failed
owner_mode() {
    if [ "$platform" = linux ]; then stat -c '%u %a' "$1"; else stat -f '%u %Lp' "$1"; fi
}
case "$parent" in ''|*[!0-9]*) exit 1 ;; esac
case "$backend" in ''|*[!0-9]*) exit 1 ;; esac
[ "$parent" -gt 1 ] || exit 1
case "$task" in ''|*[!a-zA-Z0-9-]*) exit 1 ;; esac
[ "$platform" = linux ] || [ "$platform" = macos ] || exit 1
elevated=no
temporary=$(cd /var/tmp 2>/dev/null && pwd -P || echo /var/tmp)
if [ "$state" = "$temporary/msinsight-state-$task" ]; then
    elevated=yes
    [ ! -L "$temporary" ] || exit 1
    temporary_info=$(owner_mode "$temporary")
    temporary_owner=${temporary_info% *}
    temporary_mode=${temporary_info#* }
    [ "$temporary_owner" = 0 ] && [ $((0$temporary_mode & 01000)) != 0 ] || exit 1
fi
log=$state/events.log
result=$state/result
record() {
    level=info
    level_upper=INFO
    case "${2:-}" in
        failed|blocked|unknown)
            level=warn
            level_upper=WARN
            ;;
    esac
    ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    secs=$(date -u +%s)
    ms=$((secs * 1000))
    printf '%s [%s] [worker] event=%s level=%s timezone=UTC timestampUtcMs=%s taskId=%s phase=%s outcome=%s\n' \
        "$ts" "$level_upper" "$1" "$level" "$ms" "$task" "$1" "$2" >> "$log" 2>/dev/null || :
}
finish() {
    if [ "$outcome" = failed ] && [ "$touched" = 1 ]; then outcome=partial; fi
    if [ "$persistent" = 1 ] && [ "$outcome" != installed ]; then
        phase=failed
        [ "$touched" = 0 ] || phase=needsRepair
        finish_python=$python
        if [ ! -x "$finish_python" ] && [ "$platform" = macos ]; then
            if [ -x "$secure/old.app/Contents/Resources/python/bin/python3" ]; then
                finish_python=$secure/old.app/Contents/Resources/python/bin/python3
            elif [ -x "$secure/new.app/Contents/Resources/python/bin/python3" ]; then
                finish_python=$secure/new.app/Contents/Resources/python/bin/python3
            fi
        fi
        "$finish_python" -I -B -c "$control_helper" --write-state "$platform" "$target" "$task" "$version" "$phase" >/dev/null 2>&1 || :
    fi
    record installation "$outcome"
    printf '%s' "$outcome" > "$result"
    chmod 644 "$result"
    # A failed switch may leave the old app here for trusted manual repair.
    if [ -n "$secure" ] && [ "$outcome" != partial ]; then
        case "$secure" in "$base"/.msinsight-update.*)
            chmod -R u+w "$secure" 2>/dev/null || :
            rm -rf "$secure" 2>/dev/null || :
            ;;
        esac
    fi
    if [ "$elevated" = yes ]; then
        count=0
        while [ "$(cat "$commit.ack" 2>/dev/null)" != "$task" ]; do
            count=$((count + 1))
            [ "$count" -lt 100 ] || return 0
            sleep 0.1
        done
        rm -f "$state/ready" "$result" "$log"
        rmdir "$state" 2>/dev/null || :
    fi
}
check_instances() {
    if reason=$("$python" -I -B -c "$control_helper" --check-instances "$platform" "$target" "$1" "$2"); then
        return 0
    fi
    if [ "$reason" = installation_busy ]; then
        outcome=busy
        if [ "$platform" = macos ]; then outcome=mac_instance_busy; fi
        record instance_check blocked
    else
        record instance_check failed
    fi
    return 1
}
fail_early() {
    early_outcome=${1:-failed}
    if [ ! -e "$state" ] && [ ! -L "$state" ] && mkdir "$state" 2>/dev/null; then
        chmod 755 "$state" 2>/dev/null || :
        printf '%s' "$early_outcome" > "$state/result" 2>/dev/null || :
        chmod 644 "$state/result" 2>/dev/null || :
    fi
    exit 1
}
[ "$target" != / ] && [ -d "$target" ] && [ ! -L "$target" ] || fail_early
[ "$(cat "$commit")" = pending ] && [ ! -e "$commit.abort" ] || fail_early cancelled
if [ "$platform" = linux ]; then
    [ -f "$target/MindStudio-Insight" ] && [ -d "$target/resources" ] && [ ! -L "$target/resources" ] || fail_early
    find "$target/resources" -type l 2>/dev/null | while IFS= read -r link || [ -n "$link" ]; do
        resolved=$(readlink -f "$link" 2>/dev/null || :)
        case "$resolved" in
            "$target/resources"/*|"$target/resources") ;;
            *) exit 1 ;;
        esac
    done || fail_early
    base=$target
elif [ "$platform" = macos ]; then
    case "$target" in *.app) : ;; *) fail_early ;; esac
    [ -f "$target/Contents/MacOS/MindStudioInsight" ] || fail_early
    base=$(dirname "$target")
else
    fail_early
fi
[ -n "$control_helper" ] || fail_early
# LOCK_BOUNDARY
umask 077
mkdir "$state"
log=$state/events.log
result=$state/result
: > "$log"
chmod 755 "$state"
chmod 644 "$log"
trap finish EXIT
trap 'exit 1' HUP INT TERM
secure=$(mktemp -d "$base/.msinsight-update.XXXXXX")
record staging started
# Rebuild from authenticated original bytes, never from the user-writable extracted tree.
# The current installed verifier owns its compiled trust; plan.json cannot provide a key.
if [ "$platform" = linux ]; then
    verifier=$target/MindStudio-Insight
    python=$(command -v python3 2>/dev/null || :)
    [ -x "$python" ] || python=/usr/bin/python3
    [ -x "$python" ] || python=/usr/local/bin/python3
    archive=package.zip
else
    verifier=$target/Contents/MacOS/MindStudioInsight
    python=$target/Contents/Resources/python/bin/python3
    archive=package.dmg
fi
[ -x "$verifier" ] && [ -x "$python" ] || exit 1
for source in "$installer" "$metadata"; do
    [ -f "$source" ] && [ ! -L "$source" ] || exit 1
done
cp -P "$installer" "$secure/$archive"
cp -P "$metadata" "$secure/meta.json"
for copied in "$secure/$archive" "$secure/meta.json"; do
    [ -f "$copied" ] && [ ! -L "$copied" ] || exit 1
    chmod 600 "$copied"
done
if [ -n "$expected_sha256" ] && [ -n "$expected_size" ]; then
    if ! "$verifier" --msinsight-verify-update "$secure/meta.json" "$secure/$archive" "$version" "$expected_sha256" "$expected_size"; then
        record package_verification failed
        exit 1
    fi
else
    if ! "$verifier" --msinsight-verify-update "$secure/meta.json" "$secure/$archive" "$version"; then
        record package_verification failed
        exit 1
    fi
fi
record package_verification completed
printf '%s' "$resource_helper" > "$secure/prepare.py"
"$python" -I -B -c '
import json, sys
from pathlib import Path
job, platform, target, installer, commit, version, arch, application = sys.argv[1:]
Path(job, "plan.json").write_text(json.dumps(dict(
    job=job, platform=platform, target=target, installer=installer,
    commit=commit, version=version, arch=arch, application=application)), encoding="utf-8")
' "$secure" "$platform" "$target" "$secure/$archive" "$commit" "$version" "$arch" "$verifier"
if ! prep_out=$("$python" -I -B "$secure/prepare.py" --prepare-authenticated "$secure/plan.json" 2>/dev/null); then
    if [ "$prep_out" = cancelled ] || [ -e "$commit.abort" ]; then
        outcome=cancelled
        exit 1
    fi
    record preparation failed
    exit 1
fi
payload=$secure/payload
if [ "$platform" = linux ]; then
    chmod -R a+rX "$secure/payload"
    [ -z "$(find "$secure/payload" ! -type f ! -type d ! -type l -print -quit)" ] || exit 1
    if [ "$elevated" = yes ]; then
        chown -R root "$secure/payload"
        chmod -R go-w,u-s,g-s "$secure/payload"
    fi
    "$python" -I -B -c "$resource_helper" --check-resources "$target" "$secure/payload" >/dev/null
else
    /usr/bin/ditto "$payload/MindStudioInsight.app" "$secure/new.app"
    chmod -R a+rX "$secure/new.app"
    if [ "$elevated" = yes ]; then
        chown -Rh root:wheel "$secure/new.app"
        chmod -R go-w "$secure/new.app"
    fi
    record signature started
    /usr/bin/codesign --verify --deep --strict "$secure/new.app" >/dev/null 2>&1
    old_details=""
    old_inspected=0
    if old_details=$(/usr/bin/codesign -d --verbose=4 "$target" 2>&1); then
        old_inspected=1
    fi
    old_team=$(printf '%s\n' "$old_details" | sed -n 's/^TeamIdentifier=//p')
    new_team=$(/usr/bin/codesign -d --verbose=4 "$secure/new.app" 2>&1 | sed -n 's/^TeamIdentifier=//p')
    allow_test="${MSINSIGHT_UPDATE_ALLOW_TEST_SIGNATURE:-${MSINSIGHT_UPDATE_SKIP_GATEKEEPER:-0}}"
    if [ -n "$old_team" ] && [ "$old_team" != 'not set' ]; then
        [ "$new_team" = "$old_team" ] || exit 1
    fi
    if { [ -z "$new_team" ] || [ "$new_team" = 'not set' ]; } && [ "$old_inspected" != "1" ] && [ "$allow_test" != "1" ]; then
        exit 1
    fi
    if { [ -n "$new_team" ] && [ "$new_team" != 'not set' ]; } || [ "$old_inspected" != "1" ]; then
        if [ "$allow_test" != "1" ]; then
            /usr/sbin/spctl --assess --type execute "$secure/new.app" >/dev/null 2>&1
        fi
    fi
    record signature completed
    [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$secure/new.app/Contents/Info.plist")" = com.huawei.ascend.mindstudio ] || exit 1
    [ "$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$secure/new.app/Contents/Info.plist")" = MindStudioInsight ] || exit 1
fi
[ ! -e "$commit.abort" ] || { outcome=cancelled; exit 1; }
check_instances "$parent" "$backend"
"$python" -I -B -c "$control_helper" --write-state "$platform" "$target" "$task" "$version" prepared >/dev/null
persistent=1
printf ready > "$state/ready"
chmod 644 "$state/ready"
record ready completed
record waiting_application started
count=0
while kill -0 "$parent" 2>/dev/null; do
    [ ! -e "$commit.abort" ] || { outcome=cancelled; exit 1; }
    count=$((count + 1))
    [ "$count" -lt 6000 ] || exit 1
    sleep 0.1
done
[ ! -e "$commit.abort" ] && [ "$(cat "$commit")" = commit ] || { outcome=cancelled; exit 1; }
if [ "$backend" -gt 1 ]; then
    record waiting_backend started
    count=0
    while kill -0 "$backend" 2>/dev/null; do
        [ ! -e "$commit.abort" ] || { outcome=cancelled; exit 1; }
        count=$((count + 1))
        [ "$count" -lt 300 ] || exit 1
        sleep 0.1
    done
fi
check_instances 0 0
"$python" -I -B -c "$control_helper" --write-state "$platform" "$target" "$task" "$version" installing >/dev/null
record copying started
if [ "$platform" = linux ]; then
    touched=1
    # The old manual reinstall replaced resources wholesale. Use same-volume
    # renames, leaving the installation workspace and account data in place.
    "$python" -I -B -c 'import os,sys; os.rename(sys.argv[1],sys.argv[2])' "$target/resources" "$secure/old-resources"
    if ! "$python" -I -B -c 'import os,sys; os.rename(sys.argv[1],sys.argv[2])' "$payload/resources" "$target/resources"; then
        mv "$secure/old-resources" "$target/resources" && touched=0
        exit 1
    fi
    "$python" -I -B -c "$resource_helper" --install-seeds "$target" "$payload"
    cp -p "$secure/payload/MindStudio-Insight" "$secure/new-executable"
    chmod a+rx "$secure/new-executable"
    mv -f "$secure/new-executable" "$target/MindStudio-Insight"
else
    touched=1
    mv "$target" "$secure/old.app"
    if ! mv "$secure/new.app" "$target"; then
        if mv "$secure/old.app" "$target"; then touched=0; fi
        exit 1
    fi
fi
"$python" -I -B -c "$control_helper" --write-state "$platform" "$target" "$task" "$version" installed >/dev/null
outcome=installed
