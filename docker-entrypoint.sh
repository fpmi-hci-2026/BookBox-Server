#!/bin/sh
set -eu

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "Applying database migrations..."
  node src/db-command.js migrate
fi

if [ "${RUN_SEED:-false}" = "true" ]; then
  echo "Loading the demo catalog..."
  node src/db-command.js seed
fi

exec node src/server.js
