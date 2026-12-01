const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const workflow = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'n8n', 'lead-capture-followup.json'), 'utf8'),
);
const readDraft = workflow.nodes.find((node) => node.name === 'Read draft');
const run = new Function('$json', '$', `${readDraft.parameters.jsCode}\n`);

const lead = {
  action: 'append',
  sendReply: true,
  received_at: '2026-11-02T14:51:19.824Z',
  name: 'Can Yilmaz',
  email: 'can.demo@example.com',
  phone: '',
  source: 'webhook-test',
  message: 'Merhaba, kucuk bir site icin fiyat almak istiyorum.',
  ai_category: '',
  ai_reason: '',
  reply_sent_at: '',
  owner_notified_at: '',
  status: 'received',
};

function draft(model, config = {}) {
  const $ = (name) => ({
    first: () => ({
      json: name === 'Config'
        ? { businessName: 'Northwind Studio', signature: 'Northwind Studio', replyTone: 'Short, polite, and calm. No sales pitch.', ...config }
        : lead,
    }),
  });
  return run(model, $).json;
}

function candidate(text) {
  return { content: { parts: [{ text }], role: 'model' }, finishReason: 'STOP' };
}

test('a clean model object becomes the category, the reason, and the reply', () => {
  const out = draft(candidate('{"category":"Hot","reason":"Asked for a price","reply":"Hello Can, we can help."}'));
  assert.equal(out.ai_category, 'Hot');
  assert.equal(out.ai_reason, 'Asked for a price');
  assert.equal(out.reply, 'Hello Can, we can help.');
  assert.equal(out.status, 'received');
  assert.equal(out.sendReply, true);
  assert.equal(out.email, lead.email);
  assert.equal(out.received_at, lead.received_at);
  assert.equal(out.message, lead.message);
});

test('a fenced object, surrounding prose, and a second text part still parse', () => {
  const out = draft({
    content: {
      parts: [
        { text: 'thinking' },
        { text: 'Here you go:\n```json\n{"category":" warm ","reason":"A real question\\nabout timing","reply":"Merhaba Can,\\nmesajinizi aldik."}\n```' },
      ],
    },
  });
  assert.equal(out.ai_category, 'Warm');
  assert.equal(out.ai_reason, 'A real question about timing');
  assert.equal(out.reply, 'Merhaba Can,\nmesajinizi aldik.');
});

test('cold is accepted from a raw candidate string', () => {
  const out = draft('{"category":"COLD","reason":"Only browsing","reply":"Thanks for looking."}');
  assert.equal(out.ai_category, 'Cold');
  assert.equal(out.reply, 'Thanks for looking.');
});

test('a broken, empty, oversized, or non-text draft uses the fixed reply', () => {
  const cases = [
    candidate('not json'),
    candidate('{"category":"unknown","reason":"nope","reply":"Hi"}'),
    candidate('{"category":"Hot","reason":"","reply":"Hi"}'),
    candidate('{"category":"Hot","reason":"ok","reply":""}'),
    candidate('{"category":"Hot","reason":"' + 'x'.repeat(241) + '","reply":"Hi"}'),
    candidate('{"category":"Hot","reason":"ok","reply":"' + 'y'.repeat(1501) + '"}'),
    candidate('{"category":"Hot","reason":{"line":"ok"},"reply":"Hi"}'),
    { error: 'Node does not have any credentials set' },
    lead,
  ];
  for (const item of cases) {
    const out = draft(item, { businessName: 'Harbor Desk', signature: 'Harbor Desk' });
    assert.equal(out.ai_category, 'unknown', JSON.stringify(item).slice(0, 80));
    assert.equal(out.ai_reason, 'The model did not return a usable draft.');
    assert.equal(out.reply, 'Hello Can Yilmaz,\n\nThank you for writing to Harbor Desk. We have your message and will reply soon.\n\nHarbor Desk');
    assert.equal(out.reply.includes('credentials'), false);
    assert.equal(out.message, lead.message);
  }
});

test('the fixed reply uses the business name and signature from Config', () => {
  const out = draft(candidate(''), { businessName: 'Northwind Studio', signature: 'Ada at Northwind' });
  assert.equal(out.reply.endsWith('Ada at Northwind'), true);
  assert.equal(out.reply.includes('Northwind Studio'), true);
});

test('the draft node asks for JSON and does not store a credential', () => {
  const node = workflow.nodes.find((item) => item.name === 'Draft reply');
  assert.equal(node.credentials, undefined);
  assert.equal(node.onError, 'continueErrorOutput');
  assert.equal(node.parameters.modelId.value, 'models/gemini-3.5-flash');
  assert.equal(node.parameters.jsonOutput, true);
  assert.equal(node.parameters.options.thinkingBudget, 0);
  const raw = JSON.stringify(node);
  assert.equal(raw.includes('businessName'), true);
  assert.equal(raw.includes('replyTone'), true);
  assert.equal(raw.includes('signature'), true);
  assert.equal(raw.includes('PASTE_SHEET_ID'), false);
  assert.equal(workflow.connections['Draft reply'].main.length, 2);
  assert.equal(workflow.connections['Already within 24h?'].main[1][0].node, 'Draft reply');
  assert.equal(workflow.connections['Read draft'].main[0][0].node, 'Append row');
  const append = workflow.nodes.find((item) => item.name === 'Append row').parameters.columns.value;
  const update = workflow.nodes.find((item) => item.name === 'Update row').parameters.columns.value;
  assert.equal(append.reply, '={{ $json.reply }}');
  assert.equal(update.reply, undefined);
  const form = workflow.nodes.find((item) => item.name === 'Demo form');
  assert.equal(form.parameters.formDescription.includes('privacy@northwind.example'), true);
  assert.equal(form.parameters.formDescription.includes('do not add you to a list'), true);
});
