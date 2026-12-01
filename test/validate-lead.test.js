const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const workflow = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'n8n', 'lead-capture-followup.json'), 'utf8'),
);
const check = workflow.nodes.find((node) => node.name === 'Check input');
const run = new Function('$json', check.parameters.jsCode);

function result(item) {
  return run(item).json;
}

test('workflow file stays free of secrets and the old click-to-run node', () => {
  const raw = JSON.stringify(workflow).toLowerCase();
  assert.equal(workflow.nodes.some((node) => node.type === 'n8n-nodes-base.manualTrigger'), false);
  assert.equal(workflow.nodes.some((node) => node.credentials), false);
  for (const needle of ['@gmail.', 'hotmail', 'shinewagon', 'apikey', 'secret']) {
    assert.equal(raw.includes(needle), false, needle);
  }
  assert.equal(JSON.stringify(workflow).includes('PASTE_TELEGRAM_CHAT_ID'), true);
  assert.equal(workflow.nodes.find((node) => node.name === 'Config').parameters.includeOtherFields, true);
});

test('a normal lead is trimmed and the email is lowercased', () => {
  const out = result({
    body: {
      name: '  Ada   Lovelace ',
      email: '  Ada@Example.COM ',
      phone: ' 555 ',
      source: ' site ',
      message: '  Hello\nthere  ',
      company_website: '   ',
    },
  });
  assert.deepEqual(out, {
    ok: true,
    lead: {
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      phone: '555',
      source: 'site',
      message: 'Hello\nthere',
    },
  });
});

test('a long note and a non-English note pass', () => {
  const message = `${'a'.repeat(4000)}\nMerhaba, fiyat alabilir miyim?`;
  const out = result({ body: { name: 'Ayşe', email: 'ayse@example.com', message } });
  assert.equal(out.ok, true);
  assert.equal(out.lead.message, message);
});

test('missing and blank fields are named, and nothing else is returned', () => {
  const out = result({ body: { name: '   ', email: '', message: '\n' } });
  assert.deepEqual(out, {
    ok: false,
    error: 'Name is required. Email is required. Message is required.',
  });
});

test('a bad email is rejected and a missing email is a different sentence', () => {
  assert.equal(
    result({ body: { name: 'Ada', email: 'not-an-email', message: 'Hi' } }).error,
    'Email is not valid.',
  );
  assert.equal(
    result({ body: { name: 'Ada', message: 'Hi' } }).error,
    'Email is required.',
  );
  for (const email of ['a@b', 'a@b.c', 'ada@', '@example.com', 'ada@@example.com', 'ada@example..com', '.ada@example.com', 'ada.@example.com', 'ada@.example.com']) {
    assert.equal(result({ body: { name: 'Ada', email, message: 'Hi' } }).ok, false, email);
  }
});

test('a filled honeypot is rejected without listing the other problems', () => {
  const out = result({ body: { company_website: 'http://spam.test', message: 'buy now' } });
  assert.deepEqual(out, { ok: false, error: 'This submission was rejected.' });
});

test('the demo form shape is accepted and marked as demo-form', () => {
  const out = result({
    Name: 'Ada Lovelace',
    Email: 'ADA@EXAMPLE.COM',
    Phone: '',
    Message: 'Hello',
    company_website: '',
    submittedAt: '2026-11-01T12:00:00.000Z',
    formMode: 'production',
  });
  assert.equal(out.ok, true);
  assert.equal(out.lead.email, 'ada@example.com');
  assert.equal(out.lead.phone, '');
  assert.equal(out.lead.source, 'demo-form');
});

test('an explicit source wins over the demo-form label', () => {
  const out = result({
    Name: 'Ada',
    Email: 'ada@example.com',
    Message: 'Hello',
    source: 'postcard',
    formMode: 'production',
  });
  assert.equal(out.lead.source, 'postcard');
});

test('a honeypot on the demo form is rejected', () => {
  const out = result({
    Name: 'Ada',
    Email: 'ada@example.com',
    Message: 'Hello',
    company_website: 'http://spam.test',
    formMode: 'production',
  });
  assert.deepEqual(out, { ok: false, error: 'This submission was rejected.' });
});
test('a non-JSON body does not throw', () => {
  assert.equal(result({ body: 'hello' }).error, 'Send JSON with name, email, and message.');
  assert.equal(result({ body: ['Ada'] }).error, 'Send JSON with name, email, and message.');
  assert.equal(result({ body: { name: 12, email: 'ada@example.com', message: 'Hi' } }).error, 'Name is required.');
});
