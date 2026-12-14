# n8n with the GrowthPilot engine installed as a module that Code nodes can require().
FROM n8nio/n8n:latest
USER root
COPY lib/package.json lib/package-lock.json /usr/local/lib/node_modules/growthpilot/
RUN cd /usr/local/lib/node_modules/growthpilot && npm ci --omit=dev --no-audit --no-fund
COPY lib/ /usr/local/lib/node_modules/growthpilot/
COPY workflows/ /opt/growthpilot/workflows/
COPY scripts/n8n-entrypoint.sh /opt/growthpilot/entrypoint.sh
RUN rm -rf /usr/local/lib/node_modules/growthpilot/test && chmod +x /opt/growthpilot/entrypoint.sh
# Settings live in the shared project folder (/gp); the engine reads them at these paths.
RUN mkdir -p /data && ln -sf /gp/.env /data/growthpilot.env && ln -sf /gp/config/business.json /data/business.json
USER node
ENTRYPOINT ["tini", "--", "/opt/growthpilot/entrypoint.sh"]
