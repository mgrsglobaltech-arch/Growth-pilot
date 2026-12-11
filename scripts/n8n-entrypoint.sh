#!/bin/sh
# Imports and publishes the GrowthPilot workflows on first start, then runs n8n.
# Set GP_REIMPORT_WORKFLOWS=true to overwrite them with the bundled versions on the next start.
set -e
MARKER=/home/node/.n8n/.growthpilot-imported
if [ ! -f "$MARKER" ] || [ "$GP_REIMPORT_WORKFLOWS" = "true" ]; then
  echo "GrowthPilot: importing workflows..."
  n8n import:workflow --separate --input=/opt/growthpilot/workflows
  for id in gpErrorAlert0000 gpContentPlan000 gpWhatsAppInbox0 gpPublisher00000 gpAdsManager0000 gpDailyReport000; do
    n8n publish:workflow --id="$id"
  done
  touch "$MARKER"
fi
exec /docker-entrypoint.sh "$@"
