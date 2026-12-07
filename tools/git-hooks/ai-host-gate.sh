#!/bin/bash
# ai-host-gate.sh - commit backstop below the command guard, run first by wip-gate.sh.
#
# The command guard refuses raw `git commit` before it runs, but it cannot see a commit made by
# a script, an alias or a tool it does not parse. This gate is the second line: inside an AI-host
# session (the agent's own terminal environment), a commit that did not come through a sanctioned
# wrapper is refused here, in the git hook, where the call has already become a real commit.
#
# An AI-host session is one where any of these is set:
#   CLAUDECODE=1                      Claude Code's tool environment
#   AI_AGENT (non-empty)              both lanes: Claude Code and the Copilot CLI
#   COPILOT_AGENT_SESSION_ID (non-empty)   the Copilot agent's tool environment
# Only these named variables count, never a prefix match: an unrelated COPILOT_* setting in a
# person's shell must not turn the gate on. They were measured in a normal terminal and in each
# host's tool environment; tests/ts/guard-backstop.test.ts pins the names.
#
# A sanctioned wrapper (repo-commit, ...) exports DEVENV_SANCTIONED_COMMIT=1 for its own git
# calls, which is what lets its commit through. A person's commit from a normal terminal carries
# none of the AI-host variables and is not blocked; one made from a shell that inherited them (an
# agent host's own shell mode, a terminal started from inside a session) is blocked like an agent's.
# This is accident prevention, not a boundary: clearing the variable bypasses it, exactly as it
# bypasses the command guard.
#
# Exit codes:
#   0  the commit may proceed
#   1  the commit is blocked

set -uo pipefail

if [ "${DEVENV_SANCTIONED_COMMIT:-}" = "1" ]; then
    exit 0
fi

signal=""
if [ "${CLAUDECODE:-}" = "1" ]; then
    signal="CLAUDECODE"
elif [ -n "${AI_AGENT:-}" ]; then
    signal="AI_AGENT"
elif [ -n "${COPILOT_AGENT_SESSION_ID:-}" ]; then
    signal="COPILOT_AGENT_SESSION_ID"
fi

if [ -z "$signal" ]; then
    exit 0
fi

{
    echo "error: this commit did not come through the sanctioned commit wrapper ($signal marks an AI-host session)."
    echo "       Commit with /devenv-commit (repo-commit), which opens the editor gate for the user."
    echo "       A person committing from a normal terminal is not affected."
} >&2
exit 1
