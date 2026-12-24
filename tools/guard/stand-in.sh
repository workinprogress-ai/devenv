#!/bin/bash -p
# stand-in.sh — runs in place of a real program, and refuses what is prohibited to agents.
#
# tools/stand-ins/ comes first on PATH and holds one link to this file per program that has a
# prohibited form. The command guard reads a command as text before it runs; this sees the program
# and its real arguments as it starts. It is a second, best-effort check against mistakes, so every
# doubt and every failure ends in the real program running with the same arguments and input.
#
# The first match decides:
#   1. the guard is switched off                   run
#   2. no agent session                            run
#   3. started by a devenv tool (DEVENV_IN_TOOL)   run
#   4. started by a script or another program      run
#   5. stand-in-check.ts refuses it                stop, with the reason on stderr
# Steps 1 to 4 use bash alone and start no process, because every call of a common program pays for them.
#
# -p keeps bash from running BASH_ENV or taking functions from the environment, and passes the
# environment to the real program as it came in.

readonly CHECK_REFUSED=77 # stand-in-check.ts exits with this, and only this, to refuse
readonly REFUSED=126      # what the caller sees: the program was found and not run
readonly NOT_FOUND=127

name=${0##*/}
folder=.
[[ $0 == */* ]] && folder=${0%/*}

# A program that can be started and is not itself a stand-in, of this workspace or of another one.
is_real() { [[ -f $1 && -x $1 && ! $1 -ef $0 && $1 != */stand-ins/* ]]; }

# Set `found` to the real program: the path recorded beside the links, else the first one on PATH.
find_real() {
  local key path dir IFS
  found=
  if [[ -r $folder/.paths ]]; then
    while IFS='=' read -r key path; do
      [[ $key == "$1" ]] || continue
      is_real "$path" && found=$path && return 0
      break
    done <"$folder/.paths"
  fi
  IFS=:
  set -f
  for dir in $PATH; do
    is_real "${dir:-.}/$1" && found=${dir:-.}/$1 && break
  done
  set +f
  [[ -n $found ]]
}

guard_is_off() {
  local config=$XDG_CONFIG_HOME
  [[ $config == /* ]] || config=$HOME/.config
  [[ -e $config/devenv/guard-disabled ]]
}

in_agent_session() { [[ -n $CLAUDECODE || -n $COPILOT_AGENT || -n $COPILOT_AGENT_SESSION_ID ]]; }

# Does this shell run a script file? Takes the shell's arguments. A command string (-c), standard
# input (-s) and an interactive shell are not a file; options may come before the file name.
runs_script_file() {
  while (($# > 0)); do
    case $1 in
      -- | -) [[ $# -gt 1 ]]; return ;;
      --init-file | --rcfile) shift ;;
      --*) ;;
      -*c* | -*s*) return 1 ;;
      [-+]*[oO]) shift ;;
      [-+]*) ;;
      *) return 0 ;;
    esac
    (($# > 0)) && shift
  done
  return 1
}

# Did the agent's host start this command, directly or through nothing but shells and simple
# wrappers? A script or another program on the way means the command is that program's own.
typed_by_agent() {
  local pid=$PPID line program argv
  while ((pid > 1)); do
    mapfile -d '' -t argv <"/proc/$pid/cmdline" || return 1
    program=${argv[0]##*/}
    case ${program#-} in
      claude | copilot | copilot-runtime) return 0 ;;
      bash | sh | dash | zsh)
        # The shell of a VS Code terminal, which is where Copilot chat types its commands.
        [[ ${argv[1]} == --init-file && ${argv[2]} == */shellIntegration-bash.sh ]] && return 0
        runs_script_file "${argv[@]:1}" && return 1
        ;;
      xargs | timeout | env | nohup | nice) ;;
      *) return 1 ;;
    esac
    read -r line <"/proc/$pid/stat" || return 1
    # The process name is in parentheses and may hold anything, so read on from the last ")".
    line=${line##*) }
    line=${line#* }
    pid=${line%% *}
    [[ $pid == +([0-9]) ]] || return 1
  done
  return 1
}

# Refuse and exit, or return to let the command run.
check() {
  local reason
  find_real node || return
  reason=$(NODE_OPTIONS='' "$found" "$folder/../guard/stand-in-check.ts" "$name" "$@" </dev/null 2>/dev/null)
  [[ $? -eq $CHECK_REFUSED && -n $reason ]] || return
  printf '%s\n' "$reason" >&2
  exit "$REFUSED"
}

if ! guard_is_off && in_agent_session && [[ -z $DEVENV_IN_TOOL ]] && typed_by_agent 2>/dev/null; then
  check "$@"
fi

if ! find_real "$name"; then
  printf '%s: command not found\n' "$name" >&2
  exit "$NOT_FOUND"
fi
exec "$found" "$@"
