const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const main = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'n8n', 'lead-capture-followup.json'), 'utf8'));
const errorWorkflow = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'n8n', 'lead-capture-error.json'), 'utf8'));

function run(workflow, name, item) {
  const node = workflow.nodes.find((entry) => entry.name === name);
  const fn = new Function('$json', `${node.parameters.jsCode}\n`);
  return fn(item);
}

test('a placeholder chat id keeps the alert quiet and hides tokens', () => {
  const out = run(errorWorkflow, 'Read the failure', {
    ownerTelegramChatId: 'PASTE_TELEGRAM_CHAT_ID',
    workflow: { id: 'wf', name: 'Lead Capture & AI Follow-up' },
    execution: {
      lastNodeExecuted: 'Report the failure',
      error: {
        message: 'Gmail did not accept the send for Avery Cole. Bearer abc.def token AIzaSyTHISISNOTREAL123456 and ' + 'a'.repeat(30) + ' [line 3, for item 0]',
        stack: 'do not send this stack',
      },
    },
  }).json;
  assert.equal(out.ask, false);
  assert.equal(out.text.includes('Lead Capture & AI Follow-up'), true);
  assert.equal(out.text.includes('Node: Report the failure'), true);
  assert.equal(out.text.includes('Avery Cole'), true);
  assert.equal(out.text.includes('Bearer'), false);
  assert.equal(out.text.includes('AIza'), false);
  assert.equal(out.text.includes('aaaa'), false);
  assert.equal(out.text.includes('line 3'), false);
  assert.equal(out.text.includes('stack'), false);
});

test('a real chat id asks, and a trigger error still has a node', () => {
  const asked = run(errorWorkflow, 'Read the failure', {
    ownerTelegramChatId: ' 100 ',
    workflow: { name: 'Lead Capture & AI Follow-up' },
    execution: { lastNodeExecuted: 'Read leads', error: { message: 'Could not read the sheet.' } },
  }).json;
  assert.equal(asked.ask, true);
  assert.equal(asked.text, 'Lead Capture & AI Follow-up\nNode: Read leads\nCould not read the sheet.');
  const blank = run(errorWorkflow, 'Read the failure', { ownerTelegramChatId: '' }).json;
  assert.equal(blank.ask, false);
  assert.equal(blank.text.includes('The run failed.'), true);
  const trigger = run(errorWorkflow, 'Read the failure', {
    ownerTelegramChatId: '100',
    workflow: { name: 'Lead Capture & AI Follow-up' },
    trigger: { error: { message: 'The trigger failed.' } },
  }).json;
  assert.equal(trigger.text.includes('Node: Trigger'), true);
});

test('a crashed run from a restart stays quiet', () => {
  const out = run(errorWorkflow, 'Read the failure', {
    ownerTelegramChatId: '100',
    workflow: { name: 'Lead Capture & AI Follow-up' },
    execution: {
      lastNodeExecuted: 'Daily door?',
      error: {
        name: 'WorkflowCrashedError',
        message: 'Workflow did not finish, possible out-of-memory issue',
      },
    },
  }).json;
  assert.equal(out.ask, false);
  assert.equal(out.text.includes('possible out-of-memory'), true);
});

test('a long error is cut and the alert workflow stores no credential', () => {
  const out = run(errorWorkflow, 'Read the failure', {
    ownerTelegramChatId: '100',
    workflow: { name: 'Lead Capture & AI Follow-up' },
    execution: { lastNodeExecuted: 'Read leads', error: { message: 'Could not read the sheet. '.repeat(20) } },
  }).json;
  assert.equal(out.text.split('\n')[2].length <= 300, true);
  assert.equal(out.text.endsWith('...'), true);
  assert.equal(errorWorkflow.nodes.some((node) => node.credentials), false);
  assert.equal(errorWorkflow.active, false);
  assert.equal(errorWorkflow.settings.callerPolicy, 'any');
  assert.equal(errorWorkflow.settings.errorWorkflow, undefined);
  assert.equal(JSON.stringify(errorWorkflow).includes('PASTE_SHEET_ID'), false);
  const raw = JSON.stringify(errorWorkflow).toLowerCase();
  for (const needle of ['@gmail.', 'hotmail', 'shinewagon', 'apikey', 'secret']) {
    assert.equal(raw.includes(needle), false, needle);
  }
  const config = errorWorkflow.nodes.find((node) => node.name === 'Config');
  assert.equal(config.parameters.includeOtherFields, true);
  assert.equal(errorWorkflow.connections['Alert?'].main[0][0].node, 'Tell the developer');
});

test('a failed send is recorded before it is raised', () => {
  const record = main.nodes.find((node) => node.name === 'Record the outcome');
  const report = main.nodes.find((node) => node.name === 'Report the failure');
  assert.equal(report.position[1] > record.position[1], true);
  assert.deepEqual(main.connections['Mark failed'].main[0].map((link) => link.node), ['Record the outcome', 'Report the failure']);
  assert.equal(main.settings.errorWorkflow, undefined);
  const node = main.nodes.find((entry) => entry.name === 'Report the failure');
  const raise = new Function('$', `${node.parameters.jsCode}\n`);
  const $ = (name) => ({
    first: () => ({ json: name === 'Pin the row' ? { name: 'Avery Cole', email: 'avery.cole.demo@example.com' } : {} }),
  });
  assert.throws(
    () => raise($),
    (error) => {
      assert.equal(error.message, 'Gmail did not accept the send for Avery Cole.');
      assert.equal(error.message.includes('example.com'), false);
      return true;
    },
  );
});
