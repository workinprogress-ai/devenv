#!/bin/bash
# post-update.bash - What to do after the devenv repo has been updated: ask for
# a container rebuild, always.
#
# Sourced by check-update-devenv-repo.sh (the start-of-shell update check), by
# the devenv-update shell function, and by sanity-check.sh for the reminder.
#
# The marker file lives in the container's home folder on purpose: a rebuild
# replaces that folder, so the reminder ends by itself, while a restart keeps it.
# sanity-check.sh tests for the same path.

# Tell the user to rebuild the container.
devenv_rebuild_notice() {
    cat >&2 <<'NOTICE'

##############################################################
  devenv was updated: THE DEV CONTAINER MUST BE REBUILT

  In VS Code, press F1 and run:

      Dev Containers: Rebuild Container

  Until then, installed tools may not match the devenv code.
##############################################################

NOTICE
}

# Record that a rebuild is due and say so. Call it once the checkout has moved.
devenv_post_update() {
    touch "$HOME/.devenv_rebuild_required"
    devenv_rebuild_notice
}
