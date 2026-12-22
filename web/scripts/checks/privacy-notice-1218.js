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
    const { NOTICE } = load();
    const heads = NOTICE.blocks.filter((b) => b.kind === 'heading');
    assert.equal(heads.length, SECTION_WORDS.length);
    SECTION_WORDS.forEach((words, i) => {
      assert.ok(heads[i].text.en.startsWith(`${i + 1}. `) && heads[i].text.en.includes(words), `section ${i + 1} should be about "${words}": ${heads[i].text.en}`);
      assert.ok(heads[i].text.th.startsWith(`${i + 1}. `), `Thai heading ${i + 1} is not numbered`);
    });
    assert.equal(NOTICE.blocks[0].kind, 'heading');
  });

  await check('privacy notice 1218: the demo notice names the operator, the contact address, the law and the regulator, and warns about real data', async () => {
    const { NOTICE } = load();
    for (const lang of ['en', 'th']) {
      const all = textsOf(NOTICE).map((t) => t[lang]).join('\n');
      assert.ok(all.includes('edu@arkadianhaus.com'), `${lang}: no contact e-mail`);
      assert.ok(all.includes('"Privacy"'), `${lang}: no "Privacy" subject`);
      assert.ok(all.includes('ArkadianHaus'), `${lang}: no operator`);
      assert.ok(all.includes('PDPC'), `${lang}: no regulator`);
      assert.ok(all.includes('2562'), `${lang}: no PDPA year`);
      assert.ok(all.includes('03:00'), `${lang}: no nightly reset time`);
      assert.ok(all.includes('30'), `${lang}: no answer period`);
      const emails = all.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || [];
      assert.deepEqual([...new Set(emails)], ['edu@arkadianhaus.com'], `${lang}: an e-mail address other than the contact address`);
    }
    assert.ok(/do not enter real personal data/i.test(textsOf(NOTICE).map((t) => t.en).join('\n')));
  });

  await check('privacy notice 1218: the demo notice names no person and links no personal profile', async () => {
    const { NOTICE } = load();
    const all = textsOf(NOTICE).flatMap((t) => [t.en, t.th]).join('\n').toLowerCase();
    const words = ownerWords(root);
    assert.ok(words.length, 'no owner name found in the copyright lines to compare with');
    for (const w of words) if (w !== 'arkadianhaus') assert.ok(!all.includes(w), 'the notice holds a word of the owner\'s name');
    for (const bad of ['github', 'linkedin', 'http://', 'https://']) assert.ok(!all.includes(bad), `the notice holds ${bad}`);
  });

  await check('privacy notice 1218: the demo data script publishes this notice', async () => {
    const src = fs.readFileSync(path.join(root, 'scripts', 'demo-privacy.js'), 'utf8');
    assert.ok(/require\('\.\/lib\/demo-privacy-notice'\)/.test(src), 'demo-privacy.js does not use scripts/lib/demo-privacy-notice.js');
    assert.ok(!/const NOTICE = \{/.test(src), 'demo-privacy.js still has its own notice');
  });
}

module.exports = { privacyNotice1218Checks };
