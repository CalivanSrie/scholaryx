// VRF — check a document the university issued: its code (from the QR on the copy), then optionally the
// PDF itself, compared by SHA-256 fingerprint in this browser (the file never leaves the computer).
import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { formatDateTime } from '../core/format.js';
import { renderLangSwitch } from '../components/lang-switch.js';
import { facultyNode } from '../core/faculty.js';

const CODE = /^[0-9a-f-]{16,64}$/i;
const DOC_CODE = /^[2-9A-HJ-NP-Z]{4}-?[2-9A-HJ-NP-Z]{4}-?[2-9A-HJ-NP-Z]{4}$/i;

start(async () => {
  await boot({ page: 'verify', titleKey: 'verify.pageTitle', withNav: false });
  renderLangSwitch($('#lang-switch'));

  const form = $('#verify-form');
  const input = $('#code');
  const error = $('#verify-error');
  const submit = $('#verify-submit');
  const result = $('#verify-result');

  const given = new URLSearchParams(location.search).get('code');
  if (given) input.value = given.trim();

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    check();
  });
  if (given) check();

  async function check() {
    error.hidden = true;
    result.hidden = true;
    const code = input.value.trim();
    if (!CODE.test(code) && !DOC_CODE.test(code)) {
      error.textContent = t(code ? 'verify.badCode' : 'verify.noCode');
      error.hidden = false;
      input.focus();
      return;
    }
    submit.setAttribute('aria-busy', 'true');
    try {
      const doc = await api(`/verify/${encodeURIComponent(code)}`, { redirectOn401: false });
      const url = new URL(location.href);
      url.searchParams.set('code', code);
      history.replaceState(null, '', url);
      show(doc);
    } catch (err) {
      result.replaceChildren(...[
        h('div', { class: 'vf-badge vf-badge--bad' }, icon('x'), h('span', {}, t(err.status === 404 ? 'verify.notFound' : 'common.error'))),
        err.status === 404 ? h('p', { class: 'vf-note' }, t('verify.notFoundHelp')) : null,
      ].filter(Boolean));
      result.hidden = false;
    } finally {
      submit.removeAttribute('aria-busy');
    }
  }

  function showIssued(doc) {
    const row = (label, value) => [h('dt', {}, label), h('dd', {}, value)];
    const revoked = doc.status === 'revoked';
    const bad = revoked || doc.demo === true;
    const badge = doc.demo === true ? t('verify.demo') : revoked ? t('docgen.verify.revoked', { date: formatDate(doc.revokedAt) }) : t('verify.valid');
    result.replaceChildren(...[
      h('div', { class: `vf-badge ${bad ? 'vf-badge--bad' : 'vf-badge--ok'}` }, icon(bad ? 'x' : 'shield'), h('span', {}, badge)),
      h('dl', { class: 'vf-facts' },
        ...row(t('verify.document'), pick(doc.document)),
        ...row(t('verify.student'), `${doc.student.name} · ${doc.student.number}`),
        ...row(t('docgen.verify.code'), doc.reference),
        ...row(t('verify.issuedAt'), formatDate(doc.issuedAt)),
        ...row(t('docgen.verify.fingerprint'), h('code', { class: 'vf-hash' }, doc.fingerprint))),
      doc.demo === true ? h('p', { class: 'vf-note' }, t('verify.demoHelp')) : revoked ? h('p', { class: 'vf-note' }, t('docgen.verify.revokedHelp')) : null,
    ].filter(Boolean));
    result.hidden = false;
  }

  function show(doc) {
    if (doc.kind === 'template') return showIssued(doc);
    const row = (label, value) => [h('dt', {}, label), h('dd', {}, value)];
    const compare = h('input', { type: 'file', id: 'vf-file', class: 'vf-file__input', accept: 'application/pdf,.pdf' });
    const outcome = h('p', { class: 'vf-compare', 'aria-live': 'polite', hidden: true });
    compare.addEventListener('change', async () => {
      const file = compare.files[0];
      if (!file) return;
      outcome.hidden = false;
      outcome.className = 'vf-compare';
      outcome.textContent = t('verify.comparing');
      const sum = await sha256Hex(file);
      const same = Boolean(doc.sha256) && sum === doc.sha256;
      outcome.className = `vf-compare ${same ? 'vf-compare--ok' : 'vf-compare--bad'}`;
      outcome.replaceChildren(icon(same ? 'check' : 'alert'), h('span', {}, t(same ? 'verify.same' : 'verify.different')));
      compare.value = '';
    });

    const demo = doc.demo === true;
    result.replaceChildren(...[
      h('div', { class: `vf-badge ${demo ? 'vf-badge--bad' : 'vf-badge--ok'}` }, icon(demo ? 'x' : 'shield'), h('span', {}, t(demo ? 'verify.demo' : 'verify.valid'))),
      demo ? h('p', { class: 'vf-note' }, t('verify.demoHelp')) : null,
      h('dl', { class: 'vf-facts' },
        ...row(t('verify.document'), doc.document ? pick(doc.document) : doc.fileName),
        ...row(t('verify.student'), `${doc.student.name} · ${doc.student.number}`),
        facultyNode(doc.student) ? row(t('verify.faculty'), facultyNode(doc.student)) : [],
        ...row(t('verify.reference'), doc.reference),
        ...row(t('verify.issuedAt'), formatDateTime(doc.issuedAt)),
        doc.sha256 ? row(t('verify.fingerprint'), h('code', { class: 'vf-hash' }, doc.sha256)) : []),
      doc.sha256 ? compare : null,
      doc.sha256 ? h('label', { class: 'vf-file', for: 'vf-file' },
        icon('docs'),
        h('span', {}, h('strong', {}, t('verify.compare')), h('small', {}, t('verify.compareHint')))) : null,
      outcome,
    ].filter(Boolean));
    result.hidden = false;
  }
});

async function sha256Hex(file) {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
