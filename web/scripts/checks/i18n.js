'use strict';

/**
 * Words on screen: Thai and English have the same keys and the same {placeholders}; every key the pages
 * and the server's own pages use exists; no key is left unused; Thai texts stay formal; every kind of change
 * the server writes to the change history has a name (otherwise the admin history shows
 * "admin.audit.message_read" instead of words).
 * Reads the files only; no server needed.
 */

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

function filesIn(dir, ext) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesIn(p, ext));
    else if (ext.test(entry.name)) out.push(p);
  }
  return out;
}

const varsOf = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');

async function i18nChecks({ check, root }) {
  const read = (lang) => JSON.parse(fs.readFileSync(path.join(root, 'public', 'i18n', `${lang}.json`), 'utf8'));
  const th = read('th');
  const en = read('en');

  await check('words: Thai and English have the same keys, none empty, same {placeholders}', async () => {
    assert.deepEqual(Object.keys(th).filter((k) => !(k in en)), [], 'keys only in th.json');
    assert.deepEqual(Object.keys(en).filter((k) => !(k in th)), [], 'keys only in en.json');
    assert.deepEqual(Object.keys(th).filter((k) => !th[k] || !en[k]), [], 'empty texts');
    assert.deepEqual(Object.keys(th).filter((k) => varsOf(th[k]) !== varsOf(en[k])), [], 'placeholders differ');
  });

  await check('words: every key written in the pages and scripts exists', async () => {
    const files = [...filesIn(path.join(root, 'public', 'js'), /\.js$/), ...filesIn(path.join(root, 'views'), /\.html$/)];
    const patterns = [
      /data-i18n(?:-placeholder|-label|-field)?="([^"$]+)"/g,
      /data-i18n-lines="([^"$]+)"/g,
      /\bt\(\s*'([^'$]+)'/g,
      /\bt\(\s*"([^"$]+)"/g,
      /\bt\(\s*`([^`$]+)`/g,
    ];
    const missing = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      for (const re of patterns) {
        for (const m of text.matchAll(re)) {
          if (!(m[1] in th)) missing.push(`${path.relative(root, file)}: ${m[1]}`);
        }
      }
    }
    assert.deepEqual([...new Set(missing)], []);
  });

  await check('words: every key the server writes into its own pages exists', async () => {
    const missing = [];
    let found = 0;
    for (const file of filesIn(path.join(root, 'server'), /\.js$/)) {
      const text = fs.readFileSync(file, 'utf8');
      for (const re of [/\bt\(\s*'([^'$]+)'/g, /\bt\(\s*"([^"$]+)"/g, /\bt\(\s*`([^`$]+)`/g]) {
        for (const m of text.matchAll(re)) {
          found += 1;
          if (!(m[1] in th)) missing.push(`${path.relative(root, file)}: ${m[1]}`);
        }
      }
    }
    assert.ok(found > 50, `found the server's keys (${found})`);
    assert.deepEqual([...new Set(missing)], []);
  });

  await check('words: Thai texts are formal (no เซ็น, หลังบ้าน or spoken particles)', async () => {
    // Particles are matched as whole Thai words, so "นะ" in สถานะ and "จ้า" in เจ้าหน้าที่ do not count.
    const segmenter = new Intl.Segmenter('th', { granularity: 'word' });
    const SPOKEN = new Set(['นะ', 'น้า', 'จ้า', 'จ้ะ', 'จ๊ะ', 'ค่ะ', 'คะ', 'ครับ', 'เดี๋ยว', 'ไหม']);
    const PHRASES = ['เซ็น', 'หลังบ้าน', 'ได้เลย', 'ครับ', 'ค่ะ', 'เดี๋ยว'];
    const bad = [];
    for (const [key, value] of Object.entries(th)) {
      const words = [...segmenter.segment(value)].filter((s) => s.isWordLike).map((s) => s.segment);
      const hits = [...new Set([...words.filter((w) => SPOKEN.has(w)), ...PHRASES.filter((p) => value.includes(p))])];
      if (hits.length) bad.push(`${key}: ${hits.join(', ')}`);
    }
    assert.deepEqual(bad, []);
  });

  await check('words: every key is used somewhere', async () => {
    const files = [
      ...filesIn(path.join(root, 'public', 'js'), /\.js$/),
      ...filesIn(path.join(root, 'views'), /\.html$/),
      ...filesIn(path.join(root, 'server'), /\.js$/),
    ];
    const text = files.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
    const NAME = String.raw`[A-Za-z][\w-]*(?:\.[\w-]+)*`;
    // Written out in full, or built from a fixed start: `error.code.${code}`, 'sso.error.' + code.
    const names = new Set(text.match(new RegExp(NAME, 'g')));
    const starts = new Set([...text.matchAll(new RegExp(String.raw`['"\`](${NAME}\.)(?:\$\{|['"]\s*\+)`, 'g'))].map((m) => m[1]));
    // A start handed to a helper that adds the rest: showErrors(form, fields, '#err', 'inbox.error').
    const quoted = new Set([...text.matchAll(new RegExp(String.raw`['"\`](${NAME})['"\`]`, 'g'))].map((m) => m[1]));
    // A fixed end after a variable start: t(`${kind}.privacy`) for each of the contact pages.
    const ends = [...text.matchAll(/\bt\(\s*`\$\{[^}`]+\}((?:\.[\w-]+)+)`/g)].map((m) => m[1]);
    const used = (key) => {
      if (names.has(key)) return true;
      const parts = key.split('.');
      for (let i = parts.length - 1; i > 0; i -= 1) {
        const start = parts.slice(0, i).join('.');
        if (starts.has(`${start}.`)) return true;
        if (i > 1 && quoted.has(start) && !(start in th)) return true;
      }
      return ends.some((end) => key.endsWith(end) && quoted.has(key.slice(0, -end.length)));
    };
    assert.deepEqual(Object.keys(th).filter((key) => !used(key)), []);
  });

  await check('words: every change the server records in the history has a name', async () => {
    const actions = new Set();
    for (const file of filesIn(path.join(root, 'server'), /\.js$/)) {
      const text = fs.readFileSync(file, 'utf8');
      // settings.audit({ action: … }) and the routes' own log(user, { action: … }). Both a plain action and
      // one picked by a condition (`decision === 'signed' ? 'request_signed' : 'request_declined'`).
      for (const m of text.matchAll(/\baction:\s*([^,}\n]+)/g)) {
        for (const q of m[1].matchAll(/(?<!===?\s*)'([a-z_]+)'/g)) actions.add(q[1]);
      }
    }
    assert.ok(actions.size > 30, `found the history entries (${actions.size})`);
    assert.deepEqual([...actions].filter((a) => !(`admin.audit.${a}` in th)).sort(), []);
  });

  await check('words: every refusal the server answers has words on the screens', async () => {
    // Refusals a page never causes (a request no screen sends, a step the screens hide or put first), and
    // ones the general message or a page's own fallback already says well; the contact pages are made on the server.
    const GENERAL = new Set([
      'bad_origin', 'bad_path', 'bad_request', 'form_required', 'invalid_json', 'json_required', 'method_not_allowed',
      'octet_stream_required', 'upload_header_missing', 'bad_passkey_data', 'passkey_expired', 'passkey_invalid',
      'already_on', 'setup_first', 'two_factor_required', 'current_session', 'no_password', 'not_waiting_for_you',
      'only_forms_have_files', 'unknown_item', 'unknown_term', 'invalid_faculty_site',
      'invalid_page', 'too_many', 'not_found', 'file_missing', 'invalid_message', 'too_many_messages',
      'bad_purpose', 'proof_header_removed', 'invalid_key', 'scope_missing',
    ]);
    const codes = new Set();
    for (const file of filesIn(path.join(root, 'server'), /\.js$/)) {
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/(?:new HttpError\(\d+,\s*|new RateLimited\(|fieldError\()'([a-z_]+)'/g)) codes.add(m[1]);
    }
    assert.ok(codes.size > 50, `found the server's refusals (${codes.size})`);
    const pages = filesIn(path.join(root, 'public', 'js'), /\.js$/).map((file) => fs.readFileSync(file, 'utf8')).join('\n');
    const named = (code) => pages.includes(`'${code}'`) || new RegExp(String.raw`\b${code}:`).test(pages) || `error.code.${code}` in th;
    assert.deepEqual([...codes].filter((code) => !GENERAL.has(code) && !named(code)).sort(), []);
    assert.deepEqual([...GENERAL].filter((code) => !codes.has(code)), [], 'codes the server no longer answers');
    assert.deepEqual([...GENERAL].filter(named), [], 'codes the screens now name');
  });
}

module.exports = { i18nChecks };
