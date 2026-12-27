'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const SECTION_WORDS = [
  'Who we are',
  'Personal data we collect',
  'Where the data comes from',
  'legal bases',
  'Cookies',
  'E-mail',
  'share',
  'outside Thailand',
  'How long we keep',
  'Your rights',
  'Security',
  'Children',
  'Changes to this notice',
  'Contact us',
];

const textsOf = (notice) => [notice.title, ...notice.blocks.map((b) => b.text)];

function ownerWords(root) {
  const lines = [
    fs.readFileSync(path.join(root, 'server', 'index.js'), 'utf8').split('\n')[0],
    ...fs.readFileSync(path.join(root, '..', 'LICENSE'), 'utf8').split('\n').filter((l) => /^Copyright/.test(l)),
  ];
  const words = new Set();
  for (const l of lines) {
    const m = /Copyright\s+(?:\(c\)\s+)?[\d–-]+\s+(.+?)\s*(?:\(|$)/.exec(l.replace(/^\/\/\s*/, ''));
    if (m) m[1].split(/\s+/).filter((w) => w.length > 2).forEach((w) => words.add(w.toLowerCase()));
  }
  return [...words];
}

async function privacyNotice1218Checks({ check, root }) {
  const load = () => require(path.join(root, 'scripts', 'lib', 'demo-privacy-notice.js'));
  const template = () => require(path.join(root, 'server', 'lib', 'legal')).standardText('privacy', 'demo');

  await check('privacy notice 1218: the demo notice passes the server\'s own notice check unchanged', async () => {
    const { NOTICE } = load();
    const { createPrivacy } = require(path.join(root, 'server', 'lib', 'privacy'));
    const svc = createPrivacy({ db: {}, settings: null, access: {} });
    const read = svc.readNotice({ audience: 'everyone', title: NOTICE.title, blocks: NOTICE.blocks });
    assert.deepEqual(read.title, NOTICE.title, 'the title was cut or changed by the check');
    assert.deepEqual(read.blocks, NOTICE.blocks, 'a block was cut or changed by the check');
    assert.ok(Array.from(NOTICE.title.en).length <= 160 && Array.from(NOTICE.title.th).length <= 160);
    assert.ok(NOTICE.blocks.length <= 200);
    for (const b of NOTICE.blocks) for (const lang of ['en', 'th']) assert.ok(Array.from(b.text[lang]).length <= 4000, `a ${lang} block is longer than 4000 characters`);
  });

  await check('privacy notice 1218: every block and the title have English and Thai text', async () => {
    const { NOTICE } = load();
    for (const t of textsOf(NOTICE)) {
      assert.equal(typeof t.en, 'string');
      assert.equal(typeof t.th, 'string');
      assert.ok(t.en.trim(), 'English text missing');
      assert.ok(t.th.trim(), 'Thai text missing');
      assert.ok(/[\u0E00-\u0E7F]/.test(t.th), `Thai text has no Thai: ${t.th.slice(0, 40)}`);
    }
    for (const b of NOTICE.blocks.filter((x) => x.kind === 'list')) {
      assert.equal(b.text.en.split('\n').length, b.text.th.split('\n').length, 'a list has a different number of items in English and Thai');
    }
  });

  await check('privacy notice 1218: the demo notice has the numbered sections in order, in both languages', async () => {
    const headsOf = (doc) => doc.blocks.filter((b) => b.kind === 'heading').map((b) => b.text);
    for (const [where, doc] of [['the template', template()], ['the notice of this demo', load().NOTICE]]) {
      assert.equal(doc.blocks[0].kind, 'heading', where);
      const heads = headsOf(doc);
      heads.forEach((h, i) => {
        for (const lang of ['en', 'th']) assert.ok(h[lang].startsWith(`${i + 1}. `), `${where}: ${lang} heading ${i + 1} is not numbered: ${h[lang]}`);
      });
      let at = -1;
      for (const words of SECTION_WORDS) {
        const next = heads.findIndex((h, i) => i > at && h.en.includes(words));
        assert.ok(next > at, `${where}: no section about "${words}" after "${at < 0 ? 'the start' : heads[at].en}"`);
        at = next;
      }
    }
    assert.equal(headsOf(template()).length, SECTION_WORDS.length);
  });

  await check('privacy notice 1218: the notice of a demo names the law, the regulator, the nightly deletion and the time to answer, and warns about real data; the template leaves the address of the operator to the site that uses it', async () => {
    for (const [where, doc] of [['the template', template()], ['the notice of this demo', load().NOTICE]]) {
      for (const lang of ['en', 'th']) {
        const all = textsOf(doc).map((t) => t[lang]).join('\n');
        assert.ok(all.includes('PDPC'), `${where}, ${lang}: no regulator`);
        assert.ok(all.includes('2562'), `${where}, ${lang}: no PDPA year`);
        assert.ok(all.includes('03:00'), `${where}, ${lang}: no nightly reset time`);
        assert.ok(all.includes('30'), `${where}, ${lang}: no answer period`);
      }
      assert.ok(/do not enter real personal data/i.test(textsOf(doc).map((t) => t.en).join('\n')), where);
    }
    const all = textsOf(template()).flatMap((t) => [t.en, t.th]).join('\n');
    assert.deepEqual(all.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || [], [], 'a visitor of someone else\'s demo must not be sent to another address');
    assert.match(all, /run by the institution, organisation or person that installed it/);
  });

  await check('privacy notice 1218: the notice that every installation gets for its demo names no person and links no personal profile', async () => {
    const all = textsOf(template()).flatMap((t) => [t.en, t.th]).join('\n').toLowerCase();
    const words = ownerWords(root);
    assert.ok(words.length, 'no owner name found in the copyright lines to compare with');
    for (const w of [...words, 'arkadianhaus']) assert.ok(!all.includes(w), 'the notice holds a word of the owner\'s name');
    for (const bad of ['github', 'linkedin', 'http://', 'https://']) assert.ok(!all.includes(bad), `the notice holds ${bad}`);
  });

  await check('privacy notice 1218: the demo data script publishes this notice', async () => {
    const src = fs.readFileSync(path.join(root, 'scripts', 'demo-privacy.js'), 'utf8');
    assert.ok(/require\('\.\/lib\/demo-privacy-notice'\)/.test(src), 'demo-privacy.js does not use scripts/lib/demo-privacy-notice.js');
    assert.ok(!/const NOTICE = \{/.test(src), 'demo-privacy.js still has its own notice');
  });
}

module.exports = { privacyNotice1218Checks };
