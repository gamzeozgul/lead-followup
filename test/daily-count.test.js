const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const workflow = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'n8n', 'lead-capture-followup.json'), 'utf8'),
);

function node(name) {
  return workflow.nodes.find((item) => item.name === name);
}

function run(name, args, values) {
  const fn = new Function(...args, `${node(name).parameters.jsCode}\n`);
  return fn(...values);
}

function atHour(summaryHour, when) {
  const RealDate = Date;
  global.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [when]));
    }
    static now() {
      return RealDate.parse(when);
    }
  };
  try {
    const $ = () => ({ first: () => ({ json: { summaryHour } }) });
    return run('At the hour?', ['$'], [$]).json;
  } finally {
    global.Date = RealDate;
  }
}

function count(rows, config, now) {
  const RealDate = Date;
  const frozen = RealDate.parse(now);
  global.Date = class extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return frozen;
    }
  };
  try {
    const $input = { all: () => rows.map((json) => ({ json })) };
    const $ = () => ({ first: () => ({ json: config }) });
    return run('Count the day', ['$input', '$'], [$input, $])[0].json;
  } finally {
    global.Date = RealDate;
  }
}

const config = {
  businessName: 'Northwind Studio',
  ownerTelegramChatId: 'PASTE_TELEGRAM_CHAT_ID',
  spreadsheetId: 'PASTE_SHEET_ID',
};

const now = '2026-11-30T12:00:00.000Z';
const hours = (n) => new Date(Date.parse(now) - n * 3600 * 1000).toISOString();

test('a form stays on the lead door and a daily run stays on the daily door', () => {
  const lead = run('Choose the door', ['$json'], [{ lead: { email: 'ada@example.com', name: 'Ada' }, message: 'Hello' }]).json;
  assert.equal(lead.door, 'lead');
  const day = run('Choose the door', ['$json'], [{ door: 'daily', Hour: '09' }]).json;
  assert.equal(day.door, 'daily');
});

test('the count runs only in the configured hour', () => {
  const when = new Date(2026, 10, 2, 9, 15, 0).toISOString();
  assert.equal(atHour(9, when).due, true);
  assert.equal(atHour(8, when).due, false);
});

test('the count uses the last 24 hours and keeps the open approval total', () => {
  const out = count([
    {},
    { email: ' ', status: 'received', received_at: hours(1) },
    { email: 'a@example.com', status: 'awaiting_approval', received_at: hours(2), ai_category: 'Hot' },
    { email: 'b@example.com', status: 'awaiting_approval', received_at: hours(30), ai_category: 'Warm' },
    { email: 'c@example.com', status: 'replied', received_at: hours(3), ai_category: 'Cold', reply_sent_at: hours(1) },
    { email: 'd@example.com', status: 'not_sent', received_at: hours(4), ai_category: 'Warm', decided_at: hours(1) },
    { email: 'e@example.com', status: 'reply_failed', received_at: hours(5), ai_category: 'Hot', decided_at: hours(2) },
    { email: 'f@example.com', status: 'replied', received_at: hours(40), ai_category: 'Hot', reply_sent_at: hours(40) },
    { email: 'g@example.com', status: 'received', received_at: hours(1), ai_category: 'unknown' },
  ], config, now);
  assert.equal(out.ask, false);
  assert.equal(
    out.text,
    [
      'Northwind Studio',
      'Last 24 hours',
      'New: 5',
      'Hot: 2  Warm: 1  Cold: 1  Unknown: 1',
      'Sent: 1',
      'Not sent: 1',
      'Failed: 1',
      'Awaiting approval now: 2',
    ].join('\n'),
  );
  assert.equal(out.text.includes('PASTE_'), false);
});

test('the daily branch writes decided_at and keeps no credential', () => {
  assert.equal(node('Record the outcome').parameters.columns.value.decided_at, '={{ $json.decided_at }}');
  assert.equal(node('Append row').parameters.columns.value.decided_at, '');
  assert.equal(node('Update row').parameters.columns.value.decided_at, undefined);
  assert.equal(node('Tell the count').credentials, undefined);
  assert.equal(fs.readFileSync(path.join(__dirname, '..', 'templates', 'leads.csv'), 'utf8').includes('decided_at'), true);
  const failed = run('Mark failed', ['$'], [() => ({ first: () => ({ json: { row_number: 8 } }) })]).json;
  assert.equal(failed.status, 'reply_failed');
  assert.equal(Boolean(failed.decided_at), true);
});
