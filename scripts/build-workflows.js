'use strict';
// Generates the n8n workflow files in ../workflows. Run: node scripts/build-workflows.js
const fs = require('fs');
const path = require('path');

const ERROR_WF = 'gpErrorAlert0000';
const code = (name, js, pos) => ({ parameters: { jsCode: js }, name, type: 'n8n-nodes-base.code', typeVersion: 2, position: pos });
const cron = (name, expression, pos) => ({
  parameters: { rule: { interval: [{ field: 'cronExpression', expression }] } },
  name, type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: pos,
});
const call = (fn, arg = '') => `const gp = require('growthpilot');\nreturn [{ json: await gp.${fn}(${arg}) }];`;
const link = (from, to) => ({ [from]: { main: [[{ node: to, type: 'main', index: 0 }]] } });

function wf(id, name, nodes, connections, { errorWorkflow = true } = {}) {
  return {
    id, name, nodes, connections, active: false,
    settings: { executionOrder: 'v1', saveDataSuccessExecution: 'all', ...(errorWorkflow ? { errorWorkflow: ERROR_WF } : {}) },
    tags: [],
  };
}

const workflows = [
  wf('gpSetupCheck0000', 'GrowthPilot 0 · Setup check (run manually)', [
    { parameters: {}, name: 'Run setup check', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 0] },
    code('Check configuration', call('healthCheck'), [240, 0]),
    code('Check Meta ads setup (validate only, nothing is spent)', call('checkAds'), [480, 0]),
  ], { ...link('Run setup check', 'Check configuration'), ...link('Check configuration', 'Check Meta ads setup (validate only, nothing is spent)') }, { errorWorkflow: false }),

  wf('gpContentPlan000', 'GrowthPilot 1 · Content planner', [
    cron('Every day 07:00 and 18:00', '0 7,18 * * *', [0, 0]),
    code('Plan posts and ask owner', call('planContent'), [260, 0]),
  ], link('Every day 07:00 and 18:00', 'Plan posts and ask owner')),

  wf('gpWhatsAppInbox0', 'GrowthPilot 2 · WhatsApp inbox (approvals, commands, leads)', [
    {
      parameters: { httpMethod: 'POST', path: 'whatsapp', responseMode: 'onReceived', options: { rawBody: true } },
      name: 'WhatsApp message in', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 0], webhookId: 'growthpilot-whatsapp-post',
    },
    code('Handle message', `const gp = require('growthpilot');
const item = $input.first().json;
let rawBody = null;
try { rawBody = (await this.helpers.getBinaryDataBuffer(0, 'data')).toString('utf8'); } catch (e) {}
return [{ json: await gp.handleWhatsApp({ body: item.body, rawBody, signature: item.headers['x-hub-signature-256'] }) }];`, [260, 0]),
    {
      parameters: { path: 'whatsapp', responseMode: 'responseNode', options: {} },
      name: 'Meta verification (GET)', type: 'n8n-nodes-base.webhook', typeVersion: 2, position: [0, 240], webhookId: 'growthpilot-whatsapp-get',
    },
    code('Check verify token', call('verifyWhatsApp', '$input.first().json.query'), [260, 240]),
    {
      parameters: { respondWith: 'text', responseBody: '={{ $json.body }}', options: { responseCode: '={{ $json.status }}' } },
      name: 'Reply to Meta', type: 'n8n-nodes-base.respondToWebhook', typeVersion: 1.1, position: [520, 240],
    },
  ], {
    ...link('WhatsApp message in', 'Handle message'),
    ...link('Meta verification (GET)', 'Check verify token'),
    ...link('Check verify token', 'Reply to Meta'),
  }),

  wf('gpPublisher00000', 'GrowthPilot 3 · Publisher (every 5 min) + results', [
    cron('Every 5 minutes', '*/5 * * * *', [0, 0]),
    code('Publish due posts (images, carousels, reels)', call('publishDue'), [260, 0]),
    cron('Every 6 hours', '40 */6 * * *', [0, 240]),
    code('Collect reach and engagement', call('refreshMetrics'), [260, 240]),
  ], { ...link('Every 5 minutes', 'Publish due posts (images, carousels, reels)'), ...link('Every 6 hours', 'Collect reach and engagement') }),

  wf('gpAdsManager0000', 'GrowthPilot 4 · Ads (weekly proposal + hourly guard, review, form leads)', [
    cron('Mondays 10:00', '0 10 * * 1', [0, 0]),
    code('Propose ad to owner', call('proposeCampaign'), [260, 0]),
    cron('Every hour', '15 * * * *', [0, 240]),
    code('Results, review, pause losers, form leads', call('guardAds'), [260, 240]),
  ], { ...link('Mondays 10:00', 'Propose ad to owner'), ...link('Every hour', 'Results, review, pause losers, form leads') }),

  wf('gpDailyReport000', 'GrowthPilot 5 · Daily report 21:00', [
    cron('Every day 21:00', '0 21 * * *', [0, 0]),
    code('Send report on WhatsApp', call('dailyReport'), [260, 0]),
  ], link('Every day 21:00', 'Send report on WhatsApp')),

  wf(ERROR_WF, 'GrowthPilot 6 · Error alert to owner', [
    { parameters: {}, name: 'When a GrowthPilot job fails', type: 'n8n-nodes-base.errorTrigger', typeVersion: 1, position: [0, 0] },
    code('WhatsApp the owner', `const gp = require('growthpilot');
const e = $input.first().json;
const msg = (e.workflow?.name || 'A job') + ' failed: ' + (e.execution?.error?.message || 'unknown error');
return [{ json: await gp.alertOwner(msg) }];`, [260, 0]),
  ], link('When a GrowthPilot job fails', 'WhatsApp the owner'), { errorWorkflow: false }),
];

const dir = path.join(__dirname, '..', 'workflows');
fs.mkdirSync(dir, { recursive: true });
for (const w of workflows) {
  const file = `${w.name.match(/GrowthPilot (\d)/)[1]}-${w.id}.json`;
  fs.writeFileSync(path.join(dir, file), `${JSON.stringify(w, null, 2)}\n`);
  console.log('wrote', file);
}
