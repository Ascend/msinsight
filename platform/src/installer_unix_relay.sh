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
# Ordinary-user coordinator; elevation is limited to the install executor.
set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
platform=@@PLATFORM@@
application=@@APPLICATION@@
application_path=@@APP_PATH@@
commit=@@COMMIT@@
result=@@RESULT@@
state=@@STATE@@
log=@@LOG@@
task=@@TASK@@
job=@@JOB@@
privileged=@@PRIVILEGED@@
worker=@@WORKER@@
report() { printf '%s\n' "$1"; }
report_failure_result() {
    case "$(cat "$result")" in
        cancelled) report CANCELLED ;;
        busy) report BUSY ;;
        mac_instance_busy) report MAC_INSTANCE_BUSY ;;
        repair|partial) report REPAIR ;;
        *) report INSTALLER_FAILED ;;
    esac
}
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
    printf '%s [%s] [relay] event=%s level=%s timezone=UTC timestampUtcMs=%s taskId=%s phase=%s outcome=%s\n' \
        "$ts" "$level_upper" "$1" "$level" "$ms" "$task" "$1" "$2" >> "$log" 2>/dev/null || :
}
show_failure() {
    message='更新或重启未完成。请查看升级日志；若安装已完成，请尝试从原位置打开应用。 The update or restart did not complete. See the upgrade logs.'
    if [ "$(cat "$result")" = mac_instance_busy ]; then
        message='应用程序正在使用中。请保存工作并退出其他 MindStudio Insight 实例。若仍提示占用，请在“活动监视器”中检查 profiler_server，然后从“应用程序”重新打开并重试安装。 / Application in use. Save your work and quit other MindStudio Insight instances. If necessary, check Activity Monitor for profiler_server, then reopen the app from Applications and retry installation.'
    elif [ "$(cat "$result")" = partial ]; then
        message='程序文件可能未完整更新。请用可信完整包修复原安装位置，不要清理用户数据。 Program files may be partially updated. Repair using a trusted full installer before reopening. Saved user data was not cleared. See the upgrade logs.'
    fi
    if [ "$platform" = linux ]; then
        if [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
            if [ -x /usr/bin/zenity ]; then
                /usr/bin/zenity --error --title='MindStudio Insight update' \
                    --text="$message" 2>/dev/null || :
            elif [ -x /usr/bin/kdialog ]; then
                /usr/bin/kdialog --title 'MindStudio Insight update' \
                    --error "$message" 2>/dev/null || :
            fi
        fi
    else
        /usr/bin/osascript -e 'on run argv
display dialog (item 1 of argv) with title "MindStudio Insight update" buttons {"OK"} default button "OK"
end run' "$message" >/dev/null 2>&1 || :
    fi
}
progress_pid=""
show_progress() {
    progress_pid=""
    if [ "$platform" = linux ]; then
        if [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; then
            if [ -x /usr/bin/zenity ]; then
                /usr/bin/zenity --progress --pulsate --title='MindStudio Insight update' \
                    --text='Installing program files. The application will reopen when ready.' \
                    --no-cancel --auto-close >/dev/null 2>&1 &
                progress_pid=$!
            elif [ -x /usr/bin/kdialog ]; then
                /usr/bin/kdialog --title 'MindStudio Insight update' \
                    --progressbar 'Installing program files. The application will reopen when ready.' >/dev/null 2>&1 &
                progress_pid=$!
            fi
        fi
    else
        /usr/bin/osascript -e 'on run
display dialog "Installing program files. The application will reopen when ready." with title "MindStudio Insight update" buttons {} giving up after 120
end run' >/dev/null 2>&1 &
        progress_pid=$!
    fi
}
hide_progress() {
    if [ -n "${progress_pid:-}" ]; then
        kill "$progress_pid" 2>/dev/null || :
        wait "$progress_pid" 2>/dev/null || :
        progress_pid=""
    fi
}
cleanup() {
    hide_progress
    if [ -n "${child:-}" ] && kill -0 "$child" 2>/dev/null; then return; fi
    rm -f "$commit.ready" "$commit.ack"
    if [ "$job" = "$(dirname "$commit")/$task.work" ] && [ ! -L "$job" ]; then
        chmod -R u+w "$job/payload" 2>/dev/null || :
        rm -rf "$job/payload" 2>/dev/null || :
    fi
}
trap cleanup EXIT
# Root check relaxed to support direct execution
if [ "$privileged" = yes ]; then
    if [ "$platform" = linux ]; then
        /usr/bin/pkexec /bin/sh -c "$worker" >/dev/null 2>&1 &
    else
        /usr/bin/osascript -e 'on run argv
do shell script (item 1 of argv) with administrator privileges
end run' "$worker" >/dev/null 2>&1 &
    fi
else
    /bin/sh -c "$worker" >/dev/null 2>&1 &
fi
child=$!
collected=no
ready_reported=no
collect_result() {
    [ -f "$state/result" ] || return 1
    [ "$collected" = no ] || return 0
    value=$(cat "$state/result")
    case "$value" in installed|cancelled|failed|partial|busy|mac_instance_busy|repair) : ;; *) return 1 ;; esac
    # The elevated executor only writes its own protected state directory.
    cat "$state/events.log" >> "$log" 2>/dev/null || :
    printf '%s' "$value" > "$result"
    collected=yes
    printf '%s' "$task" > "$commit.ack"
}
count=0
while :; do
    if collect_result; then
        report_failure_result
        wait "$child" 2>/dev/null || :
        exit 1
    fi
    if [ -e "$commit.abort" ]; then
        report CANCELLED
        wait "$child" 2>/dev/null || :
        exit 1
    fi
    if ! kill -0 "$child" 2>/dev/null; then
        rm -f "$commit.ready"
        wait "$child" 2>/dev/null || :
        if collect_result; then
            report_failure_result
        elif [ "$privileged" = yes ] && [ "$(cat "$result")" = pending ]; then
            report DENIED
        else
            report INSTALLER_FAILED
        fi
        exit 1
    fi
    if [ "$(cat "$state/ready" 2>/dev/null)" = ready ]; then
        printf ready > "$commit.ready"
        ready_reported=yes
        report READY
        break
    fi
    count=$((count + 1))
    if [ "$count" -ge 6000 ]; then
        printf abort > "$commit.abort"
        report READY_TIMEOUT
        wait "$child" 2>/dev/null || :
        exit 1
    fi
    sleep 0.1
done
show_progress
wait_ticks=0
while kill -0 "$child" 2>/dev/null; do
    collect_result || :
    wait_ticks=$((wait_ticks + 1))
    if [ "$wait_ticks" -eq 6000 ]; then record installation_wait pending; fi
    sleep 0.1
done
hide_progress
collect_result || :
wait "$child" 2>/dev/null || :
# Before takeover, the still-running application owns error presentation.
[ "$ready_reported" = yes ] || exit 1
case "$(cat "$result")" in
    installed)
        # Never run the GUI from pkexec/administrator privileges.
        extra_args=""
        if [ "$(id -u)" -eq 0 ]; then
            extra_args="--allow-root"
        fi
        if [ "$platform" = macos ]; then
            app_bundle=$(dirname "$(dirname "$(dirname "$application")")")
            if /usr/bin/open -n -a "$app_bundle" >/dev/null 2>&1; then
                record restart requested
            else
                record restart unknown
                show_failure
            fi
        else
            cd "$(dirname "$application")"
            nohup_bin=$(command -v nohup 2>/dev/null || true)
            if [ -n "$nohup_bin" ]; then
                PATH=$application_path "$nohup_bin" "$application" $extra_args </dev/null >/dev/null 2>&1 &
            else
                PATH=$application_path "$application" $extra_args </dev/null >/dev/null 2>&1 &
            fi
            reopened=$!
            sleep 1
            if kill -0 "$reopened" 2>/dev/null; then
                record restart requested
            else
                wait "$reopened" 2>/dev/null || :
                record restart unknown
                show_failure
            fi
        fi
        ;;
    cancelled) record installation cancelled ;;
    *) record installation failed; show_failure ;;
esac
