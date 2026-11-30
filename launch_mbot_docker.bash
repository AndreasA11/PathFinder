#!/usr/bin/env bash
# Launch the MBot client in the same Docker environment used by the FK launcher.
set -euo pipefail

usage() {
  echo "Usage: $0 --host HOST [--port 5005] (--goal-x X --goal-y Y | --stop)" >&2
  echo "Set FK_LAUNCH to the course FK Docker launch script when it is not ./launch_fk_docker.bash." >&2
}

fk_launch="${FK_LAUNCH:-./launch_fk_docker.bash}"
if [[ ! -x "$fk_launch" ]]; then
  echo "FK Docker launcher not found or not executable: $fk_launch" >&2
  echo "This repository does not include the course FK launcher; set FK_LAUNCH to its path." >&2
  exit 2
fi

# The FK launcher owns the course image, mount, and container options.  Passing the
# MBot command through it keeps the client in that environment and gives it the
# normal network access needed for ws://HOST:PORT.
"$fk_launch" make mbot_navigation
"$fk_launch" ./build/mbot_navigation "$@"
