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

# Every global here starts with stand_in_. A plain name such as "name" may be an exported variable of the
# caller, and assigning to it would change what the real program receives.
readonly stand_in_check_refused=77 # stand-in-check.ts exits with this, and only this, to refuse
readonly stand_in_refused=126      # what the caller sees: the program was found and not run
readonly stand_in_not_found=127

stand_in_name=${0##*/}
stand_in_folder=.
[[ $0 == */* ]] && stand_in_folder=${0%/*}

# A program that can be started and is not itself a stand-in, of this workspace or of another one.
is_real() { [[ -f $1 && -x $1 && ! $1 -ef $0 && $1 != */stand-ins/* ]]; }

# These set `stand_in_found` to the real program, or fail.

# The first one on PATH after this stand-in's folder, which is the one the shell would have started
# without it. Never one before the folder: that is a wrapper which has just started this stand-in, and the
# two would call each other forever.
find_on_path() {
  local dir passed='' IFS=:
  stand_in_found=
  set -f
  for dir in $PATH; do
    [[ -z $passed ]] && { [[ ${dir:-.} -ef $stand_in_folder ]] && passed=1; continue; }
    is_real "${dir:-.}/$1" && stand_in_found=${dir:-.}/$1 && break
  done
  set +f
  [[ -n $stand_in_found ]]
}

# The path recorded beside the links when they were made.
find_recorded() {
  local key path paths=$stand_in_folder/.paths
  # Started through a link in some other folder: the record is beside the script this link leads to.
  if [[ ! -r $paths ]]; then
    paths=$(command -p readlink -f "$0")
    paths=${paths%/guard/*}/stand-ins/.paths
  fi
  [[ -r $paths ]] || return 1
  while IFS='=' read -r key path; do
    [[ $key == "$1" ]] || continue
    is_real "$path" && stand_in_found=$path
    return
  done <"$paths"
  return 1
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
# wrappers? A script or another program on the way means the command is that program's own. A script that
# ends in exec, has no #! line or is read with source leaves no process of its own, so where a shell was
# given a command text, the text must also name the program.
typed_by_agent() {
  local pid=$PPID line program argv arg text=''
  while ((pid > 1)); do
    mapfile -d '' -t argv <"/proc/$pid/cmdline" || return 1
    program=${argv[0]##*/}
    case ${program#-} in
      claude | copilot | copilot-runtime) break ;;
      bash | sh | dash | zsh)
        # The shell of a VS Code terminal, which is where Copilot chat types its commands.
        [[ ${argv[1]} == --init-file && ${argv[2]} == */shellIntegration-bash.sh ]] && break
        runs_script_file "${argv[@]:1}" && return 1
        for arg in "${argv[@]:1}"; do
          [[ $arg == -*c* && $arg != --* ]] && text+=" ${argv[*]}" && break
        done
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
  ((pid > 1)) && [[ -z $text || $text == *"$stand_in_name"* ]]
}

# Refuse and exit, or return to let the command run.
check() {
  local reason
  # The recorded Node first: it is the one that runs the devenv tools.
  find_recorded node || find_on_path node || return
  reason=$(NODE_OPTIONS='' "$stand_in_found" "$stand_in_folder/../guard/stand-in-check.ts" "$stand_in_name" "$@" </dev/null 2>/dev/null)
  [[ $? -eq $stand_in_check_refused && -n $reason ]] || return
  printf '%s\n' "$reason" >&2
  exit "$stand_in_refused"
}

if ! guard_is_off && in_agent_session && [[ -z $DEVENV_IN_TOOL ]] && typed_by_agent 2>/dev/null; then
  check "$@"
fi

if ! find_on_path "$stand_in_name" && ! find_recorded "$stand_in_name"; then
  printf '%s: command not found\n' "$stand_in_name" >&2
  exit "$stand_in_not_found"
fi
exec "$stand_in_found" "$@"
