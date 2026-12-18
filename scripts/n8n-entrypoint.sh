#!/bin/sh
# Imports and publishes the GrowthPilot workflows on first start, then runs n8n.
# Workflows added in later versions are imported on the next start.
# Set GP_REIMPORT_WORKFLOWS=true to overwrite them with the bundled versions on the next start.
set -e
MARKER=/home/node/.n8n/.growthpilot-imported
DIR=/opt/growthpilot/workflows
MAJOR=$(n8n --version 2>/dev/null | tail -n 1 | cut -d. -f1)

activate() {
  # n8n 2+ publishes workflows; n8n 1.x activates them with update:workflow.
  if [ "${MAJOR:-2}" -ge 2 ] 2>/dev/null; then
    n8n publish:workflow --id="$1"
  elif [ "$1" != "gpErrorAlert0000" ]; then
    # n8n 1.x can't activate an Error Trigger workflow; it runs as the error workflow anyway.
    n8n update:workflow --id="$1" --active=true
  fi
}

wf_id() { node -e "process.stdout.write(String(require(process.argv[1]).id || ''))" "$1"; }

if [ ! -f "$MARKER" ] || [ "$GP_REIMPORT_WORKFLOWS" = "true" ]; then
  echo "GrowthPilot: importing workflows..."
  n8n import:workflow --separate --input="$DIR"
  for f in "$DIR"/*.json; do activate "$(wf_id "$f")"; done
  touch "$MARKER"
else
  # Only add workflows that are missing; if n8n can't list them, change nothing.
  EXISTING=$(n8n list:workflow --onlyId 2>/dev/null | grep -E '^[A-Za-z0-9]+$' || true)
  [ -n "$EXISTING" ] && for f in "$DIR"/*.json; do
    id=$(wf_id "$f")
    if [ -n "$id" ] && ! printf '%s\n' "$EXISTING" | grep -qx "$id"; then
      echo "GrowthPilot: adding new workflow $id"
      n8n import:workflow --input="$f"
      activate "$id"
    fi
  done
fi
exec /docker-entrypoint.sh "$@"
