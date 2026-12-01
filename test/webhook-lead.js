const fs = require('node:fs');
const path = require('node:path');

const base = process.env.N8N_BASE || 'http://localhost:5678';
const workflowFile = fs.readFileSync(path.join(__dirname, '..', 'n8n', 'lead-capture-followup.json'), 'utf8');
const sheetReady = !workflowFile.includes('PASTE_SHEET_ID');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function post(body, contentType) {
  const response = await fetch(`${base}/webhook/lead`, {
    method: 'POST',
    headers: contentType ? { 'content-type': contentType } : {},
    body,
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
}

async function waitUntilUp() {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    try {
      const health = await fetch(`${base}/healthz`);
      if (!health.ok) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        continue;
      }
      const probe = await post('{}', 'application/json');
      if (probe.status === 400 && probe.json && String(probe.json.error).includes('Name is required')) return;
    } catch {
      // n8n is still booting, or the webhook is not registered yet
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('n8n did not register POST /webhook/lead');
}

async function main() {
  await waitUntilUp();
  const checks = [];

  async function check(name, fn) {
    try {
      await fn();
      checks.push(`ok  ${name}`);
    } catch (error) {
      checks.push(`FAIL ${name}: ${error.message}`);
    }
  }

  await check('a valid lead does not say thanks before the sheet exists', async () => {
    const got = await post(
      JSON.stringify({
        name: '  Ada   Lovelace ',
        email: '  Ada@Example.COM ',
        message: '  Hello  ',
        company_website: '',
      }),
      'application/json',
    );
    if (sheetReady) {
      assert(got.status === 200, `status ${got.status} body ${got.text}`);
      assert(got.json.message === 'Thanks. We received your message.', JSON.stringify(got.json));
    } else {
      assert(got.status === 500, `status ${got.status} body ${got.text}`);
      assert(got.json.error === 'Could not save the message.', JSON.stringify(got.json));
    }
    assert(!got.text.includes('PASTE_TELEGRAM_CHAT_ID'), 'settings leaked');
    assert(!got.text.includes('PASTE_SHEET_ID'), 'sheet id leaked');
    assert(!got.text.toLowerCase().includes('northwind'), 'business name leaked');
  });

  await check('missing email is 400 and names the field', async () => {
    const got = await post(JSON.stringify({ name: 'Ada', message: 'Hi' }), 'application/json');
    assert(got.status === 400, `status ${got.status} body ${got.text}`);
    assert(got.json.error === 'Email is required.', JSON.stringify(got.json));
  });

  await check('bad email is 400', async () => {
    const got = await post(
      JSON.stringify({ name: 'Ada', email: 'not-an-email', message: 'Hi' }),
      'application/json',
    );
    assert(got.status === 400, `status ${got.status} body ${got.text}`);
    assert(got.json.error === 'Email is not valid.', JSON.stringify(got.json));
  });

  await check('honeypot is 400 and does not quote the trap', async () => {
    const got = await post(
      JSON.stringify({
        name: 'Ada',
        email: 'ada@example.com',
        message: 'Hi',
        company_website: 'http://spam.test',
      }),
      'application/json',
    );
    assert(got.status === 400, `status ${got.status} body ${got.text}`);
    assert(got.json.error === 'This submission was rejected.', JSON.stringify(got.json));
    assert(!got.text.includes('spam.test'), 'honeypot value was echoed');
  });

  await check('blank fields list every problem', async () => {
    const got = await post(JSON.stringify({ name: ' ', email: ' ', message: ' ' }), 'application/json');
    assert(got.status === 400, `status ${got.status} body ${got.text}`);
    assert(
      got.json.error === 'Name is required. Email is required. Message is required.',
      JSON.stringify(got.json),
    );
  });

  await check('plain text is 400 and does not throw', async () => {
    const got = await post('hello', 'text/plain');
    assert(got.status === 400, `status ${got.status} body ${got.text}`);
    assert(got.json && got.json.ok === false, got.text);
  });

  await check('a Turkish message is not treated as bad input', async () => {
    const got = await post(
      JSON.stringify({
        name: 'Ayşe',
        email: 'ayse@example.com',
        message: 'Merhaba, fiyat alabilir miyim?',
      }),
      'application/json',
    );
    if (sheetReady) {
      assert(got.status === 200, `status ${got.status} body ${got.text}`);
    } else {
      assert(got.status === 500, `status ${got.status} body ${got.text}`);
      assert(got.json.error === 'Could not save the message.', JSON.stringify(got.json));
    }
  });

  await check('GET on the webhook is not a successful post', async () => {
    const response = await fetch(`${base}/webhook/lead`);
    assert(response.status !== 200, `status ${response.status}`);
  });

  await check('the demo form renders the same fields and the honeypot', async () => {
    const response = await fetch(`${base}/form/lead-demo`);
    const html = await response.text();
    assert(response.status === 200, `status ${response.status}`);
    for (const label of ['Name', 'Email', 'Phone', 'Message']) {
      assert(html.includes(label), `missing ${label}`);
    }
    assert(html.includes('type="hidden"'), 'honeypot input was not rendered');
    assert(html.includes('Contact Northwind Studio'), 'form title missing');
  });

  console.log(checks.join('\n'));
  if (checks.some((line) => line.startsWith('FAIL'))) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
