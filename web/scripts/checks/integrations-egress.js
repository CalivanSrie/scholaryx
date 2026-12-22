'use strict';

const https = require('node:https');
const { EventEmitter } = require('node:events');
const assert = require('node:assert/strict');
const { integrationsWorld } = require('./integrations');

const E = require('../../server/lib/integrations/egress');

const PUBLIC = '93.184.216.34';
const lookupOf = (list) => async () => list.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

async function integrationsEgressChecks({ check, root }) {
  await check('integrations egress: hosts come only from SCX_WEBHOOK_HOSTS (names, never addresses), a URL must be https on 443 to a listed host with no user, password or fragment', async () => {
    assert.deepEqual(E.parseHosts(' Hooks.Example.org ,hooks.example.org, 10.0.0.1, [::1], 127.0.0.1, bad host, -x.example, localhost, a.example.'), ['hooks.example.org', 'a.example']);
    assert.deepEqual(E.parseHosts(''), []);
    assert.deepEqual(E.parseHosts(undefined), []);
    const hosts = ['hooks.example.org'];
    assert.deepEqual(E.checkUrl('https://HOOKS.example.org/in?a=1', hosts), { url: 'https://hooks.example.org/in?a=1', host: 'hooks.example.org', path: '/in?a=1' });
    assert.equal(E.checkUrl('https://hooks.example.org:443/in', hosts).host, 'hooks.example.org');
    for (const [url, error] of [['http://hooks.example.org/', 'https_only'], ['https://hooks.example.org:444/', 'port_443_only'], ['https://a:b@hooks.example.org/', 'no_credentials'],
      ['https://hooks.example.org/#x', 'no_fragment'], ['https://other.example.org/', 'host_not_listed'], ['https://hooks.example.org.evil.example/', 'host_not_listed'],
      ['https://127.0.0.1/', 'host_not_listed'], ['https://[::1]/', 'host_not_listed'], ['ftp://hooks.example.org/', 'https_only'], ['not a url', 'invalid'], [`https://hooks.example.org/${'a'.repeat(300)}`, 'invalid'], ['', 'invalid']]) {
      assert.equal(E.checkUrl(url, hosts).error, error, url);
    }
  });

  await check('integrations egress: only public addresses pass — private, loopback, link-local, CGNAT, multicast, reserved, documentation and IPv4-mapped addresses are refused', async () => {
    for (const a of ['8.8.8.8', PUBLIC, '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4001:80b::200e']) assert.equal(E.isPublicAddress(a), true, a);
    for (const a of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.255.255', '0.0.0.0', '224.0.0.1', '239.255.255.250',
      '240.0.0.1', '255.255.255.255', '192.0.2.1', '198.51.100.1', '203.0.113.9', '198.18.0.1', '192.0.0.8', '::', '::1', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1',
      '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:8.8.8.8', '::ffff:7f00:1', '64:ff9b::a00:1', '2002:a00:1::', '::127.0.0.1', 'fec0::1', 'not-an-ip', '']) {
      assert.equal(E.isPublicAddress(a), false, a);
    }
    assert.deepEqual(await E.resolvePublic('hooks.example.org', lookupOf([PUBLIC])), { address: PUBLIC, family: 4 });
    assert.deepEqual(await E.resolvePublic('hooks.example.org', lookupOf([PUBLIC, '10.0.0.5'])), { error: 'address_not_public' }, 'one private answer refuses the host');
    assert.deepEqual(await E.resolvePublic('hooks.example.org', lookupOf(['::ffff:169.254.169.254'])), { error: 'address_not_public' });
    assert.deepEqual(await E.resolvePublic('hooks.example.org', lookupOf([])), { error: 'dns_failed' });
    assert.deepEqual(await E.resolvePublic('hooks.example.org', async () => { throw new Error('ENOTFOUND'); }), { error: 'dns_failed' });
    let asked = 0;
    const once = async () => { asked += 1; return [{ address: PUBLIC, family: 4 }]; };
    const seen = [];
    const out = await E.send({ url: 'https://hooks.example.org/in', hosts: ['hooks.example.org'], event: 'ping', deliveryId: 'wd_1', body: '{}', secret: 's', resolve: once, connect: async (o) => { seen.push(o); return { status: 204 }; } });
    assert.equal(asked, 1, 'the host is resolved once');
    assert.deepEqual([out.ok, seen[0].address, seen[0].host, seen[0].path], [true, PUBLIC, 'hooks.example.org', '/in'], 'the connection goes to the vetted address with the host name for SNI');
    const refused = await E.send({ url: 'https://hooks.example.org/in', hosts: ['hooks.example.org'], event: 'ping', deliveryId: 'wd_1', body: '{}', secret: 's', resolve: lookupOf(['127.0.0.1']), connect: async () => { throw new Error('never'); } });
    assert.deepEqual(refused, { status: 0, error: 'address_not_public' });
  });

  await check('integrations egress: the signature is HMAC-SHA256 over "t.body" and checks in constant time; redirects are not followed, the body is read up to 1 KB and a slow answer times out', async () => {
    const at = Date.parse('2031-03-10T03:00:00Z');
    const sig = E.sign('whsec_test', '{"id":"ev_1"}', Math.floor(at / 1000));
    assert.match(sig, /^t=\d+,v1=[0-9a-f]{64}$/);
    assert.equal(E.verify('whsec_test', '{"id":"ev_1"}', sig, { now: at }), true);
    assert.equal(E.verify('whsec_other', '{"id":"ev_1"}', sig, { now: at }), false);
    assert.equal(E.verify('whsec_test', '{"id":"ev_2"}', sig, { now: at }), false);
    assert.equal(E.verify('whsec_test', '{"id":"ev_1"}', sig, { now: at + 301000 }), false, 'older than 5 minutes');
    assert.equal(E.verify('whsec_test', '{"id":"ev_1"}', 'v1=abc', { now: at }), false);
    for (const status of [301, 302, 303, 307, 308]) {
      const out = await E.send({ url: 'https://hooks.example.org/in', hosts: ['hooks.example.org'], event: 'ping', deliveryId: 'wd_1', body: '{}', secret: 's', resolve: lookupOf([PUBLIC]), connect: async () => ({ status }) });
      assert.deepEqual([out.ok, out.error], [false, 'redirect_refused'], String(status));
    }
    const real = https.request;
    const made = [];
    try {
      https.request = (options, onResponse) => {
        const req = new EventEmitter();
        req.destroyed = false;
        req.destroy = () => { req.destroyed = true; };
        req.end = () => {
          made.push({ options, req });
          if (options.path === '/slow') return;
          const res = new EventEmitter();
          res.statusCode = 200;
          res.destroyed = false;
          res.destroy = () => { res.destroyed = true; res.emit('close'); };
          onResponse(res);
          for (let i = 0; i < 4 && !res.destroyed; i += 1) res.emit('data', Buffer.alloc(512, 0x61));
          if (!res.destroyed) res.emit('end');
        };
        return req;
      };
      const big = await E.httpsConnect({ host: 'hooks.example.org', path: '/big', address: PUBLIC, family: 4, headers: { 'X-Scholaryx-Event': 'ping' }, body: '{}', timeoutMs: 1000 });
      assert.equal(big.status, 200);
      const o = made[0].options;
      assert.deepEqual([o.hostname, o.servername, o.port, o.method, o.agent, o.headers.Host], ['hooks.example.org', 'hooks.example.org', 443, 'POST', false, 'hooks.example.org']);
      assert.ok(!('maxRedirects' in o) && !('followRedirects' in o));
      await new Promise((resolve) => o.lookup('hooks.example.org', { all: true }, (err, list) => { assert.deepEqual(list, [{ address: PUBLIC, family: 4 }]); resolve(); }));
      await new Promise((resolve) => o.lookup('hooks.example.org', {}, (err, address) => { assert.equal(address, PUBLIC, 'the lookup only ever gives the vetted address'); resolve(); }));
      const slow = await E.httpsConnect({ host: 'hooks.example.org', path: '/slow', address: PUBLIC, family: 4, headers: {}, body: '{}', timeoutMs: 30 });
      assert.deepEqual(slow, { status: 0, error: 'timeout' });
      assert.equal(made[1].req.destroyed, true, 'a slow request is cut');
    } finally {
      https.request = real;
    }
    assert.equal(E.TIMEOUT_MS, 10000);
    assert.equal(E.BODY_MAX, 1024);
  });

  const w = await integrationsWorld(root);
  const { x, db, user, audits, clock, ctx } = w;
  const sent = [];
  let answer = 500;
  x.resolve = lookupOf([PUBLIC]);
  x.connect = async (o) => {
    sent.push(o);
    return typeof answer === 'function' ? answer(o) : { status: answer };
  };
  try {
    const a = await user('igA');
    const hook = await x.createHook(a, { name: 'Retry', url: 'https://hooks.example.org/in', events: ['case.decided', 'document.issued'] }, { prove: w.prove });
    const secret = hook.secret;

    await check('integrations egress: a delivery carries ids only with the event headers and a signature the receiver can check with the secret it was shown once', async () => {
      answer = 204;
      sent.length = 0;
      await x.onEvent({ id: 'ev_sig', event: 'document.issued', at: new Date(w.NOW).toISOString(), data: { documentId: 'doc_1', templateKey: 'transcript', subjectUserId: 'u_1', name: 'A Person', grade: 'A' } });
      const out = await x.runDeliveries();
      assert.equal(out.sent, 1);
      const o = sent[0];
      assert.deepEqual(JSON.parse(o.body), { id: 'ev_sig', event: 'document.issued', at: JSON.parse(o.body).at, data: { documentId: 'doc_1', templateKey: 'transcript', subjectUserId: 'u_1' } });
      assert.equal(o.headers['Content-Type'], 'application/json');
      assert.equal(o.headers['User-Agent'], 'Scholaryx-Webhooks/1');
      assert.equal(o.headers['X-Scholaryx-Event'], 'document.issued');
      assert.match(o.headers['X-Scholaryx-Delivery'], /^wd_/);
      assert.equal(E.verify(secret, o.body, o.headers['X-Scholaryx-Signature'], { now: w.NOW }), true);
      const d = (await db.listWebhookDeliveries({ webhookId: hook.webhook.id, limit: 50 })).find((y) => y.eventId === 'ev_sig');
      assert.deepEqual([d.status, d.attempts, d.lastCode], ['sent', 1, 204]);
    });

    await check('integrations egress: a failing delivery is tried after 1, 5, 30, 120 and 720 minutes and is then dead; a dead one can be sent again once an hour; a private address never gets a connection', async () => {
      answer = 503;
      sent.length = 0;
      await x.onEvent({ id: 'ev_retry', event: 'case.decided', at: new Date(w.NOW).toISOString(), data: { caseId: 'wf_1' } });
      const gaps = [];
      let d = null;
      for (let i = 0; i < 6; i += 1) {
        const out = await x.runDeliveries();
        assert.equal(out.sent, 0);
        d = (await db.listWebhookDeliveries({ webhookId: hook.webhook.id, limit: 50 })).find((y) => y.eventId === 'ev_retry');
        if (d.nextAt) {
          gaps.push(Math.round((Date.parse(d.nextAt) - x.clock()) / 60000));
          const before = await x.runDeliveries();
          assert.equal(before.failed + before.dead + before.sent, 0, 'nothing is sent before its time');
          clock.add(Date.parse(d.nextAt) - x.clock());
        }
      }
      assert.deepEqual(gaps, [1, 5, 30, 120, 720]);
      assert.deepEqual([d.status, d.attempts, d.lastCode, d.nextAt], ['dead', 6, 503, null]);
      assert.equal(sent.length, 6);
      const view = (await x.listDeliveries(a, hook.webhook.id, { get: () => '' })).deliveries.find((y) => y.id === d.id);
      assert.equal(view.canResend, true);
      answer = 200;
      await x.resend(a, d.id, {}, { prove: w.prove });
      assert.equal((await x.runDeliveries()).sent, 1);
      assert.equal((await db.getWebhookDelivery(d.id)).status, 'sent');
      await w.refused(x.resend(a, d.id, {}, { prove: w.prove }), 'delivery_not_dead', 409);
      const dead2 = await db.getWebhookDelivery(d.id);
      await db.updateWebhookDelivery(d.id, { status: 'dead' }, { fromStatus: dead2.status });
      await w.refused(x.resend(a, d.id, {}, { prove: w.prove }), 'resent_recently', 409);
      assert.ok(audits.some((e) => e.action === 'webhook_resent'));
      x.resolve = lookupOf(['169.254.169.254']);
      sent.length = 0;
      try {
        await x.onEvent({ id: 'ev_private', event: 'case.decided', at: new Date(x.clock()).toISOString(), data: { caseId: 'wf_2' } });
        await x.runDeliveries();
        const p = (await db.listWebhookDeliveries({ webhookId: hook.webhook.id, limit: 50 })).find((y) => y.eventId === 'ev_private');
        assert.deepEqual([p.status, p.lastError, sent.length], ['failed', 'address_not_public', 0]);
      } finally {
        x.resolve = lookupOf([PUBLIC]);
      }
    });

    await check('integrations egress: 20 failures in a row switch the webhook off (audited, holders told); paused or switched-off webhooks keep their deliveries waiting until they are turned on; off stops deliveries', async () => {
      const h = await x.createHook(a, { name: 'Flaky', url: 'https://hooks2.example.org/x', events: ['account.created'] }, { prove: w.prove });
      answer = (o) => ({ status: o.host === 'hooks2.example.org' ? 500 : 200 });
      for (let i = 0; i < 20; i += 1) await x.onEvent({ id: `ev_f${i}`, event: 'account.created', at: new Date(x.clock()).toISOString(), data: { userId: `u_${i}` } });
      await x.runDeliveries();
      const off = await db.getWebhook(h.webhook.id);
      assert.deepEqual([off.status, off.failures >= 20, Boolean(off.disabledAt)], ['disabled', true, true]);
      assert.ok(audits.some((e) => e.action === 'webhook_disabled' && e.name.includes(h.webhook.id)));
      const notices = (await Promise.all(ctx.noticeSources.map((fn) => fn(a, null)))).flat();
      assert.ok(notices.some((n) => n.kind === 'integrations_webhook_disabled'));
      sent.length = 0;
      assert.equal(await x.onEvent({ id: 'ev_skip', event: 'account.created', at: new Date(x.clock()).toISOString(), data: { userId: 'u_w' } }), 0, 'a switched-off webhook gets no new deliveries');
      const waiting = (await db.listWebhookDeliveries({ webhookId: h.webhook.id, status: 'failed', limit: 50 })).length;
      assert.ok(waiting > 0, 'failed deliveries wait');
      clock.add(3600 * 1000);
      await x.runDeliveries();
      assert.equal(sent.filter((o) => o.host === 'hooks2.example.org').length, 0, 'a switched-off webhook sends nothing');
      answer = 200;
      await x.resumeHook(a, h.webhook.id, { version: off.version }, { prove: w.prove });
      assert.equal((await db.getWebhook(h.webhook.id)).failures, 0);
      sent.length = 0;
      w.off.add('integrations');
      try {
        assert.deepEqual(await x.runDeliveries(), { skipped: 'off' });
        assert.equal(sent.length, 0, 'off: nothing is sent');
      } finally {
        w.off.delete('integrations');
      }
      clock.add(24 * 3600 * 1000);
      await x.runDeliveries();
      assert.ok(sent.some((o) => o.host === 'hooks2.example.org'), 'the waiting deliveries go once it is on again');
      assert.equal((await db.listWebhookDeliveries({ webhookId: h.webhook.id, status: 'failed', limit: 50 })).length, 0);
      const ping = await x.ping(a, h.webhook.id, {}, { prove: w.prove });
      assert.equal(ping.delivery.event, 'ping');
      await x.runDeliveries();
      assert.ok(sent.some((o) => o.headers['X-Scholaryx-Event'] === 'ping'));
    });
  } finally {
    w.cleanup();
  }
}

module.exports = { integrationsEgressChecks };
