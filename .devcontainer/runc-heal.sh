#!/bin/bash
# runc-heal.sh — clears dead device mounts under /dev, and doubles as the nested Docker's OCI runtime.
#
# Rootless Podman builds the dev container's /dev once, at container start, by bind-mounting each host
# device node into a tmpfs. A host device unplugged afterwards leaves its bind mount pointing at a deleted
# node (mountinfo root ends in "//deleted"). A privileged container start bind-mounts every device in /dev,
# so the first dead one fails the start with "error creating device nodes: ... no such file or directory".
#
# Modes (first argument):
#   --check   print each dead device mount point, one per line; exit 1 when any exist, 0 when none
#   --heal    unmount each dead device mount point and remove the placeholder file under it; exit 1 when
#             any dead mount remains afterwards, 0 otherwise (needs root)
#   (other)   act as the OCI runtime: when the runc subcommand is "create" or "run", heal first, then
#             always exec the real runc with the arguments unchanged. Healing never blocks the exec.
#
# Test seams (production defaults in parentheses):
#   RUNC_HEAL_MOUNTINFO (/proc/self/mountinfo)  RUNC_HEAL_RUNC (/usr/bin/runc)
#   RUNC_HEAL_LOG (/tmp/runc-heal.log)          RUNC_HEAL_LOCK (/tmp/runc-heal.lock)
#   RUNC_HEAL_LOCK_WAIT (5)                     seconds to wait for the lock before healing without it
#   RUNC_HEAL_DEV (/dev)                        the device folder whose mounts are inspected
#   RUNC_HEAL_UMOUNT_TIMEOUT (10)               seconds one unmount may take before it is abandoned

MOUNTINFO="${RUNC_HEAL_MOUNTINFO:-/proc/self/mountinfo}"
REAL_RUNC="${RUNC_HEAL_RUNC:-/usr/bin/runc}"
LOG="${RUNC_HEAL_LOG:-/tmp/runc-heal.log}"
LOCK="${RUNC_HEAL_LOCK:-/tmp/runc-heal.lock}"
LOCK_WAIT="${RUNC_HEAL_LOCK_WAIT:-5}"
DEV="${RUNC_HEAL_DEV:-/dev}"
UMOUNT_TIMEOUT="${RUNC_HEAL_UMOUNT_TIMEOUT:-10}"
VERBOSE=0   # 1 in the --check/--heal modes: report on stdout. The runtime mode never writes to stdout/stderr.

# Append one line to the log; a log that cannot be written is ignored.
log() {
    printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$LOG" 2>/dev/null || true
}

# Report a line in the verbose modes, and log it in every mode.
say() {
    [ "$VERBOSE" = 1 ] && printf '%s\n' "$*"
    log "$*"
    return 0
}

# Print the mount point of every /dev mount whose source node is deleted, one per line.
dead_mounts() {
    awk -v dev="$DEV/" 'index($5, dev) == 1 && $4 ~ /\/\/deleted$/ { print $5 }' "$MOUNTINFO" 2>/dev/null
}

# Unmount each dead mount point and remove the leftover placeholder; always returns 0. The first unmount that
# times out ends the pass, so a wedged mount costs one timeout, not one per dead mount.
heal_dead() {
    local path rc
    while IFS= read -r path; do
        [ -n "$path" ] || continue
        # An unmount that hangs on a wedged mount must not hold up the container start: TERM after the
        # timeout, KILL two seconds later.
        timeout -k 2 "$UMOUNT_TIMEOUT" umount "$path" 2>/dev/null
        rc=$?
        if [ "$rc" -eq 0 ]; then
            # The mount point is a plain placeholder file once unmounted; never remove anything else.
            if [ -f "$path" ] && [ ! -L "$path" ]; then
                rm -f "$path" 2>/dev/null
            fi
            say "healed $path"
        elif [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]; then
            say "unmount of $path timed out; giving up for this call"
            return 0
        else
            say "could not unmount $path"
        fi
    done < <(dead_mounts)
    return 0
}

# Heal under a lock so concurrent container creates (k3d starts several nodes at once) do not race. A lock
# that cannot be opened or acquired in time only means healing runs without it.
heal() {
    [ -n "$(dead_mounts)" ] || return 0
    (
        flock -w "$LOCK_WAIT" 9 2>/dev/null || log "lock not acquired; healing without it"
        heal_dead
    ) 9>"$LOCK" 2>/dev/null || heal_dead
    return 0
}

# Print the runc subcommand, skipping runc's global flags (the ones that take a value consume it).
runc_subcommand() {
    while [ $# -gt 0 ]; do
        case "$1" in
            --root|--log|--log-format|--criu|--rootless) shift 2 || return 0 ;;
            -*) shift ;;
            *) printf '%s\n' "$1"; return 0 ;;
        esac
    done
    return 0
}

case "${1:-}" in
    --check)
        VERBOSE=1
        dead="$(dead_mounts)"
        [ -z "$dead" ] && exit 0
        printf '%s\n' "$dead"
        exit 1
        ;;
    --heal)
        VERBOSE=1
        heal
        [ -z "$(dead_mounts)" ]
        exit $?
        ;;
esac

# Runtime mode: heal only before a container is created, never for the other runtime calls. Fail open —
# every path below ends in exec.
case "$(runc_subcommand "$@")" in
    create|run) heal ;;
esac
exec "$REAL_RUNC" "$@"
