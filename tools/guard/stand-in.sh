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
# environment to the real program as it came in, with one addition, DEVENV_STAND_IN (see find_program). The
# exception is an exported variable that bash itself manages, such as SHELLOPTS, IFS or RANDOM.

# Every global here starts with stand_in_. A plain name such as "name" may be an exported variable of the
# caller, and assigning to it would change what the real program receives.
readonly stand_in_check_refused=77 # stand-in-check.ts exits with this, and only this, to refuse
readonly stand_in_refused=126      # what the caller sees: the program was found and not run
readonly stand_in_not_found=127

# The link this was started as. A link to it in some other folder, which may have another name, is followed
# back to tools/stand-ins/, where the name says which program is meant.
stand_in_link=$0
[[ $0 == */* ]] || stand_in_link=./$0
if [[ ${stand_in_link%/*} != */stand-ins ]]; then
  while stand_in_next=$(command -p readlink "$stand_in_link") && [[ $stand_in_next != */guard/stand-in.sh ]]; do
    [[ $stand_in_next == /* ]] || stand_in_next=${stand_in_link%/*}/$stand_in_next
    stand_in_link=$stand_in_next
  done
fi
stand_in_name=${stand_in_link##*/}
stand_in_folder=${stand_in_link%/*}

# A program that can be started and is not itself a stand-in, of this workspace or of another one.
is_real() { [[ -f $1 && -x $1 && ! $1 -ef $0 && $1 != */stand-ins/* ]]; }

# These set `stand_in_found` to a real program, or fail.

# The first one on PATH after this stand-in's folder, which is the one the shell would have started
# without it; with a second argument, the first one after the last place of that program's folder. Never one
# before the folder: that is a wrapper which has just started this stand-in, and the two would call each
# other forever.
find_on_path() {
  local dir after='' last=${2%/*} IFS=:
  stand_in_found=
  set -f
  for dir in $PATH; do
    dir=${dir:-.}
    if [[ -z $after ]]; then
      [[ $dir -ef $stand_in_folder ]] && after=1
    elif [[ -n $last && $dir -ef $last ]]; then
      stand_in_found=
    elif [[ -z $stand_in_found ]] && is_real "$dir/$1"; then
      stand_in_found=$dir/$1
      [[ -n $last ]] || break
    fi
  done
  set +f
  [[ -n $stand_in_found ]]
}

# The path recorded beside the links when they were made.
find_recorded() {
  local key path
  [[ -r $stand_in_folder/.paths ]] || return 1
  while IFS='=' read -r key path; do
    [[ $key == "$1" ]] || continue
    is_real "$path" && stand_in_found=$path
    return
  done <"$stand_in_folder/.paths"
  return 1
}

# The program to start. A wrapper that comes after the stand-ins on PATH may look for the next program that
# is not itself, and finds this stand-in. DEVENV_STAND_IN tells: it holds the process, a count and the path
# of the program a stand-in last started. When that process or its child comes back, the search goes on after
# that program. If nothing follows, the program may be one that calls itself by name, so it runs again, but
# not without end. The two cases look alike, so a program that calls itself gets a second copy that is
# installed later on PATH, if there is one.
find_program() {
  if [[ $DEVENV_STAND_IN =~ ^($$|$PPID)\ ([0-9])\ (/.*)$ && ${BASH_REMATCH[3]##*/} == "$stand_in_name" ]]; then
    stand_in_again=${BASH_REMATCH[2]}
    local last=${BASH_REMATCH[3]}
    find_on_path "$stand_in_name" "$last" && return
    stand_in_found=$last
    ((++stand_in_again <= 9))
  else
    stand_in_again=0
    find_on_path "$stand_in_name" || find_recorded "$stand_in_name"
  fi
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
  # The whole name, or that of the link that was used: "gitops" and ".gitignore" do not name git.
  ((pid > 1)) && [[ -z $text || $text =~ (^|[^[:alnum:]_.-])("$stand_in_name"|"${0##*/}")($|[^[:alnum:]_.-]) ]]
}

# Refuse and exit, or return to let the command run.
check() {
  local reason folder
  # The recorded Node first: it is the one that runs the devenv tools.
  find_recorded node || find_on_path node || return
  # Without links in it, because Node takes "folder/.." by its text.
  folder=$(cd -P -- "$stand_in_folder/../guard" && pwd) || return
  reason=$(NODE_OPTIONS='' "$stand_in_found" "$folder/stand-in-check.ts" "$stand_in_name" "$@" </dev/null 2>/dev/null)
  [[ $? -eq $stand_in_check_refused && -n $reason ]] || return
  printf '%s\n' "$reason" >&2
  exit "$stand_in_refused"
}

if ! guard_is_off && in_agent_session && [[ -z $DEVENV_IN_TOOL ]] && typed_by_agent 2>/dev/null; then
  check "$@"
fi

if ! find_program; then
  printf '%s: command not found\n' "$stand_in_name" >&2
  exit "$stand_in_not_found"
fi
export DEVENV_STAND_IN="$$ $stand_in_again $stand_in_found"
exec "$stand_in_found" "$@"
