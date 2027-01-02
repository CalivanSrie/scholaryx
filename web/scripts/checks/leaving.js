// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { onSite } = require('./sign-in-rules');
const { stage, run } = require('./uiux1-a1');

async function leavingChecks({ check, root }) {
  await check('strict mode asvs3 3.7.3: every page asks before it leads to another site, in the language of the page; as installed no page does', async () => {
    const words = (lang) => JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
    const look = async (site, page, lang) => (await site.browser().call('GET', `${page}?lang=${lang}`, { headers: { Accept: 'text/html' } })).data;
    await onSite(root, { env: { SCX_STRICT: '1' } }, async (site) => {
      for (const page of ['/login', '/', '/contact', '/nope']) {
        for (const lang of ['th', 'en']) {
          const html = await look(site, page, lang);
          const dict = words(lang);
          assert.match(html, /<script type="module" src="\/js\/core\/leaving\.js[^"]*"><\/script>/, `${page} ${lang}`);
          assert.equal(html.match(/href="\/css\/components\/dialog\.css/g).length, 1, `${page} ${lang}: the box has its looks`);
          for (const [name, key] of [['leave', 'leaving.text'], ['leave-university', 'leaving.university'], ['leave-title', 'leaving.title'], ['leave-go', 'leaving.go'], ['leave-stay', 'common.cancel']]) assert.ok(html.includes(` data-${name}="${dict[key]}"`), `${page} ${lang} ${key}`);
        }
      }
    });
    await onSite(root, {}, async (site) => {
      for (const page of ['/login', '/']) assert.ok(!(await look(site, page, 'th')).includes('leaving.js'), page);
    });
  });

  await check('strict mode asvs3 3.7.3: links to other sites and the university sign-in wait for a yes in a box of the site, and links of this site, mail addresses and the right button do not ask', () => {
    const dir = stage(root);
    try {
      const out = run(dir, `globalThis.MouseEvent ??= Event;
        Object.assign(document.documentElement.dataset, { leave: 'To {host}', leaveUniversity: 'To the university', leaveTitle: 'Leave?', leaveGo: 'Go', leaveStay: 'Stay' });
        await js('core/leaving.js');
        const gone = [];
        const link = (href, id) => { const a = h(id ? 'button' : 'a', id ? { id, type: 'button' } : { href }); a.addEventListener('click', (e) => gone.push([id || href, Boolean(e.ctrlKey)])); room.append(a); return a; };
        const box = () => document.querySelector('dialog[open]');
        const turn = async (el, yes, type = 'click', more = {}) => {
          const e = new Event(type, { bubbles: true, cancelable: true });
          Object.assign(e, { button: 0, ...more });
          el.dispatchEvent(e);
          await tick(5);
          const asked = box() && box().querySelector('.confirm__text').textContent;
          if (box()) { const b = [...box().querySelectorAll('button')].find((x) => x.textContent === (yes ? 'Go' : 'Stay')); press(b); if (box()) box().close(); }
          await tick(20);
          return asked;
        };
        const out = { no: await turn(link('https://maps.example.com/a'), false), afterNo: gone.splice(0) };
        out.yes = await turn(link('https://maps.example.com/b'), true);
        out.afterYes = gone.splice(0);
        out.middle = await turn(link('https://maps.example.com/c'), true, 'auxclick', { button: 1 });
        out.afterMiddle = gone.splice(0);
        out.right = await turn(link('https://maps.example.com/d'), false, 'auxclick', { button: 2 });
        out.university = await turn(link('', 'btn-university'), true);
        out.afterUniversity = gone.splice(0);
        out.own = await turn(link(location.origin + '/login'), false);
        out.mail = await turn(link('mailto:a@example.com'), false);
        out.afterOwn = gone.splice(0).length;
        return out;`);
      assert.deepEqual(out, {
        no: 'To maps.example.com', afterNo: [], yes: 'To maps.example.com', afterYes: [['https://maps.example.com/b', false]], middle: 'To maps.example.com', afterMiddle: [['https://maps.example.com/c', true]], right: null,
        university: 'To the university', afterUniversity: [['btn-university', false]], own: null, mail: null, afterOwn: 2,
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

module.exports = { leavingChecks };
