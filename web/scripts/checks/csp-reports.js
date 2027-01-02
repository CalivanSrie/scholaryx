// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const assert = require('node:assert/strict');
const { onSite } = require('./sign-in-rules');

const reportOf = (more) => JSON.stringify({ 'csp-report': { 'document-uri': 'https://docs.example.edu/login?token=abc', 'blocked-uri': 'https://evil.example/x.js?secret=1', 'effective-directive': 'script-src-elem', ...more } });
const TYPE = { 'Content-Type': 'application/csp-report' };

async function cspReportChecks({ check, root }) {
  await check('csp reports asvs3 3.4.7: every page names a place for reports, a report is answered 204 and told once a minute in the server log, without what follows "?"', () => onSite(root, {}, async (site) => {
    const b = site.browser();
    for (const page of ['/login', '/', '/api/branding', '/nope']) assert.match((await b.call('GET', page)).headers.get('content-security-policy'), /(^|; )report-uri \/csp-report(;|$)/, page);
    const send = (body, headers = TYPE) => b.call('POST', '/csp-report', { body: Buffer.from(body), headers });
    const own = reportOf({ 'document-uri': `${site.base}/login?token=abc` });
    const good = await send(own);
    assert.deepEqual([good.status, good.data], [204, '']);
    assert.equal((await send('not json')).status, 204, 'nonsense is dropped');
    assert.equal((await send(own, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await send(JSON.stringify({ x: 'y'.repeat(9000) }))).status, 413);
    const statuses = [];
    for (let i = 0; i < 40; i += 1) statuses.push((await send(own)).status);
    assert.ok(statuses.includes(429), 'one address cannot send without end');
    assert.notEqual((await b.call('GET', '/csp-report')).status, 200);
  }));

  await check('csp reports asvs3 3.4.7: reports are put together by kind, reports about other sites and of browser add-ons are left out, and no secret of an address is written', async () => {
    const { createCspReports, summaryOf } = require('../../server/lib/csp-reports');
    const hosts = ['docs.example.edu'];
    assert.equal(summaryOf(reportOf({}), hosts), 'script-src-elem stopped https://evil.example on /login');
    assert.equal(summaryOf(reportOf({ 'document-uri': 'https://docs.example.edu/api/verify/SECRETCODE', 'blocked-uri': 'inline' }), hosts), 'script-src-elem stopped inline on /api/verify/…');
    for (const more of [{ 'document-uri': 'https://other.example/' }, { 'blocked-uri': 'chrome-extension://abc/x.js' }, { 'blocked-uri': '' }, { 'effective-directive': '<b>' }]) assert.equal(summaryOf(reportOf(more), hosts), '', JSON.stringify(more));
    for (const text of ['', 'null', '[]', '{"csp-report":5}', '{"csp-report":{}}']) assert.equal(summaryOf(text, hosts), '', text);
    const lines = [];
    const reports = createCspReports({ log: { warn: (line) => lines.push(line) }, windowMs: 30 });
    for (let i = 0; i < 3; i += 1) reports.note('a');
    for (let i = 0; i < 25; i += 1) reports.note(`kind ${i}`);
    await new Promise((resolve) => { setTimeout(resolve, 80); });
    assert.equal(lines.length, 21);
    assert.deepEqual([lines[0], lines[1], lines[20]], ['[csp] a browser reports: a ×3', '[csp] a browser reports: kind 0', '[csp] 6 more report(s) of other kinds in the same minute']);
  });
}

module.exports = { cspReportChecks };
