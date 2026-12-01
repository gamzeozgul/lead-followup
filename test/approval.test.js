const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const workflow = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'n8n', 'lead-capture-followup.json'), 'utf8'),
);

function run(name, args, body) {
  const node = workflow.nodes.find((item) => item.name === name);
  const fn = new Function(...args, `${node.parameters.jsCode}\n`);
  return fn(...body);
}

const lead = {
  received_at: '2026-11-02T16:00:00.000Z',
  name: 'Casey Dale',
  email: 'casey.dale.demo@example.com',
  message: 'Could you send a price for a small site?',
  ai_category: 'Hot',
  reply: 'Hello Casey,\n\nWe will be in touch.\n\nNorthwind Studio',
};

function pin(rows) {
  const $input = { all: () => rows.map((json) => ({ json })) };
  const $ = () => ({ first: () => ({ json: lead }) });
  return run('Pin the row', ['$input', '$'], [$input, $])[0].json;
}

function prepare(pinItem, config) {
  const $ = () => ({ first: () => ({ json: config }) });
  return run('Prepare', ['$json', '$'], [pinItem, $]).json;
}

function answer(current, pinItem, now) {
  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return RealDate.parse(now);
    }
  };
  try {
    const $ = () => ({ first: () => ({ json: pinItem }) });
    return run('Read the answer', ['$json', '$'], [current, $]).json;
  } finally {
    global.Date = RealDate;
  }
}

const config = {
  replyMode: 'approve',
  ownerTelegramChatId: 'PASTE_TELEGRAM_CHAT_ID',
  spreadsheetId: 'PASTE_SHEET_ID',
  approvalTimeoutMinutes: 60,
};

test('the new row is pinned by email and the original time', () => {
  const out = pin([
    { email: 'other@example.com', received_at: lead.received_at, row_number: 4, status: 'received' },
    { email: lead.email, received_at: lead.received_at, row_number: 8, status: 'received', reply_sent_at: '', owner_notified_at: '' },
    { email: lead.email, received_at: '2026-11-01T16:00:00.000Z', row_number: 9, status: 'replied' },
  ]);
  assert.equal(out.ok, true);
  assert.equal(out.row_number, 8);
  assert.equal(out.reply, lead.reply);
});

test('a missing row does not invent a send', () => {
  assert.deepEqual(pin([{ email: lead.email, received_at: 'yesterday', row_number: 2 }]), { ok: false });
});

test('approve with no chat id waits and does not send', () => {
  const out = prepare({ ...lead, status: 'received', reply_sent_at: '', owner_notified_at: '', row_number: 8, ok: true }, config);
  assert.equal(out.action, 'skip');
  assert.equal(out.ask, false);
  assert.equal(out.status, 'awaiting_approval');
  assert.equal(out.text.includes('PASTE_SHEET_ID'), false);
  assert.equal(out.text.startsWith('HOT'), true);
});

test('auto sends once, and a filled reply time never sends again', () => {
  const open = prepare({ ...lead, status: 'received', reply_sent_at: '', owner_notified_at: '', row_number: 8 }, { ...config, replyMode: 'auto' });
  assert.equal(open.action, 'send');
  assert.equal(open.ask, false);
  const again = prepare({ ...lead, status: 'replied', reply_sent_at: '2026-11-02T16:05:00.000Z', owner_notified_at: '2026-11-02T16:04:00.000Z', row_number: 8 }, { ...config, replyMode: 'auto', ownerTelegramChatId: '100' });
  assert.equal(again.action, 'skip');
  assert.equal(again.reply_sent_at, '2026-11-02T16:05:00.000Z');
});

test('a real chat id asks, and an empty draft does not', () => {
  const ask = prepare({ ...lead, status: 'received', reply_sent_at: '', owner_notified_at: '', row_number: 8 }, { ...config, ownerTelegramChatId: '100', spreadsheetId: 'sheet-1' });
  assert.equal(ask.ask, true);
  assert.equal(ask.action, 'wait');
  assert.equal(ask.text.includes('https://docs.google.com/spreadsheets/d/sheet-1/edit'), true);
  assert.equal(ask.text.includes('_'), false);
  const blank = prepare({ ...lead, reply: '  ', status: 'received', reply_sent_at: '', owner_notified_at: '', row_number: 8 }, { ...config, ownerTelegramChatId: '100' });
  assert.equal(blank.action, 'skip');
  assert.equal(blank.ask, false);
});

test('Send sends once, Don\'t send records not_sent, and silence waits', () => {
  const pinItem = { row_number: 8, status: 'received', reply_sent_at: '', owner_notified_at: '' };
  const now = '2026-11-02T17:00:00.000Z';
  const sent = answer({ data: { approved: true } }, pinItem, now);
  assert.equal(sent.action, 'send');
  assert.equal(sent.owner_notified_at, now);
  const declined = answer({ data: { approved: false } }, pinItem, now);
  assert.equal(declined.action, 'skip');
  assert.equal(declined.status, 'not_sent');
  const quiet = answer({ name: 'Casey Dale' }, pinItem, now);
  assert.equal(quiet.status, 'awaiting_approval');
  assert.equal(quiet.action, 'skip');
  const second = answer({ data: { approved: true } }, { ...pinItem, reply_sent_at: '2026-11-02T16:30:00.000Z', status: 'replied' }, now);
  assert.equal(second.action, 'skip');
  assert.equal(second.reply_sent_at, '2026-11-02T16:30:00.000Z');
});

test('mail and the buttons are wired without stored credentials', () => {
  const gmail = workflow.nodes.find((node) => node.name === 'Send the reply');
  const ask = workflow.nodes.find((node) => node.name === 'Ask the owner');
  assert.equal(gmail.credentials, undefined);
  assert.equal(ask.credentials, undefined);
  assert.equal(gmail.parameters.options.appendAttribution, false);
  assert.equal(ask.parameters.options.appendAttribution, false);
  assert.equal(ask.parameters.approvalOptions.values.approveLabel, 'Send');
  assert.equal(ask.parameters.approvalOptions.values.disapproveLabel, "Don't send");
  const append = workflow.connections['Append row'].main[0].map((link) => link.node);
  assert.deepEqual(append, ['Accept', 'Read the new row']);
  assert.deepEqual(workflow.connections['Update row'].main[0].map((link) => link.node), ['Accept']);
  assert.equal(workflow.connections['Send the reply'].main[1][0].node, 'Mark failed');
  assert.equal(workflow.connections['Ask the owner'].main[1][0].node, 'Could not ask');
});
