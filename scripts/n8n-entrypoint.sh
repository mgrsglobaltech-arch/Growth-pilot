#!/bin/sh
# Imports and publishes the GrowthPilot workflows on first start, then runs n8n.
# Set GP_REIMPORT_WORKFLOWS=true to overwrite them with the bundled versions on the next start.
set -e
MARKER=/home/node/.n8n/.growthpilot-imported
if [ ! -f "$MARKER" ] || [ "$GP_REIMPORT_WORKFLOWS" = "true" ]; then
  echo "GrowthPilot: importing workflows..."
  n8n import:workflow --separate --input=/opt/growthpilot/workflows
  # n8n 2+ publishes workflows; n8n 1.x activates them with update:workflow.
  MAJOR=$(n8n --version 2>/dev/null | tail -n 1 | cut -d. -f1)
  for id in gpErrorAlert0000 gpContentPlan000 gpWhatsAppInbox0 gpPublisher00000 gpAdsManager0000 gpDailyReport000; do
    if [ "${MAJOR:-2}" -ge 2 ] 2>/dev/null; then
      n8n publish:workflow --id="$id"
    elif [ "$id" != "gpErrorAlert0000" ]; then
      # n8n 1.x can't activate an Error Trigger workflow; it runs as the error workflow anyway.
      n8n update:workflow --id="$id" --active=true
    fi
  done
  touch "$MARKER"
fi
exec /docker-entrypoint.sh "$@"
