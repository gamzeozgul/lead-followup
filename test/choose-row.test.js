const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const workflow = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'n8n', 'lead-capture-followup.json'), 'utf8'),
);
const choose = workflow.nodes.find((node) => node.name === 'Choose row');
const run = new Function('$input', '$', `${choose.parameters.jsCode}\n`);

const NOW = '2026-11-01T12:00:00.000Z';
const lead = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  phone: '555',
  source: 'site',
  message: 'Hello now',
};

function atHoursAgo(hours) {
  return new Date(Date.parse(NOW) - hours * 60 * 60 * 1000).toISOString();
}

function chooseRow(rows, config = {}) {
  const RealDate = Date;
  class FrozenDate extends RealDate {
    constructor(...args) {
      super(...(args.length ? args : [NOW]));
    }
  }
  global.Date = FrozenDate;
  try {
    const $input = { all: () => rows.map((json) => ({ json })) };
    const $ = () => ({
      first: () => ({
        json: { lead, dedupeWindowHours: 24, ...config },
      }),
    });
    return run($input, $)[0].json;
  } finally {
    global.Date = RealDate;
  }
}

function row(overrides) {
  return {
    row_number: 2,
    received_at: atHoursAgo(1),
    name: 'Old Name',
    email: 'ada@example.com',
    phone: '111',
    source: 'old',
    message: 'Old message',
    ai_category: 'Hot',
    ai_reason: 'Asked for a price',
    reply_sent_at: '2026-11-01T11:00:00.000Z',
    owner_notified_at: '2026-11-01T11:00:01.000Z',
    status: 'replied',
    ...overrides,
  };
}

test('an empty sheet appends one received row and will allow a reply', () => {
  const out = chooseRow([{}]);
  assert.equal(out.action, 'append');
  assert.equal(out.sendReply, true);
  assert.equal(out.received_at, NOW);
  assert.equal(out.status, 'received');
  assert.equal(out.email, 'ada@example.com');
  assert.equal(out.message, 'Hello now');
  assert.equal(out.row_number, undefined);
});

test('the same email inside 24 hours updates that row and does not restart the clock', () => {
  const out = chooseRow([row({ received_at: atHoursAgo(23) })]);
  assert.equal(out.action, 'update');
  assert.equal(out.sendReply, false);
  assert.equal(out.row_number, 2);
  assert.equal(out.received_at, atHoursAgo(23));
  assert.equal(out.name, 'Ada Lovelace');
  assert.equal(out.message, 'Hello now');
  assert.equal(out.phone, '555');
  assert.equal(out.ai_category, 'Hot');
  assert.equal(out.reply_sent_at, '2026-11-01T11:00:00.000Z');
  assert.equal(out.status, 'replied');
});

test('exactly 24 hours is still inside the window, and one millisecond later is a new row', () => {
  assert.equal(chooseRow([row({ received_at: atHoursAgo(24) })]).action, 'update');
  const justOutside = new Date(Date.parse(NOW) - 24 * 60 * 60 * 1000 - 1).toISOString();
  assert.equal(chooseRow([row({ received_at: justOutside })]).action, 'append');
});

test('a different email, a blank row, a header row, and an unreadable time do not match', () => {
  const out = chooseRow([
    row({ email: 'other@example.com' }),
    {},
    row({ row_number: 1 }),
    row({ received_at: 'yesterday' }),
  ]);
  assert.equal(out.action, 'append');
});

test('the newest row inside the window wins, and a tie keeps the later row', () => {
  const older = row({ row_number: 2, received_at: atHoursAgo(5), message: 'older' });
  const newer = row({ row_number: 4, received_at: atHoursAgo(1), message: 'newer' });
  const stale = row({ row_number: 3, received_at: atHoursAgo(30), message: 'stale' });
  assert.equal(chooseRow([older, stale, newer]).row_number, 4);

  const sameTime = atHoursAgo(2);
  const low = row({ row_number: 2, received_at: sameTime });
  const high = row({ row_number: 5, received_at: sameTime });
  assert.equal(chooseRow([low, high]).row_number, 5);
});

test('email match ignores case and surrounding space on the sheet', () => {
  const out = chooseRow([row({ email: '  ADA@example.com  ' })]);
  assert.equal(out.action, 'update');
});

test('a zero or broken window never treats an old row as a duplicate', () => {
  assert.equal(chooseRow([row({ received_at: atHoursAgo(1) })], { dedupeWindowHours: 0 }).action, 'append');
  assert.equal(chooseRow([row({ received_at: atHoursAgo(1) })], { dedupeWindowHours: 'nope' }).action, 'append');
});
