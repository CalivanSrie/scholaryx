// Back office → inbox (/site): messages visitors sent from /contact, /qa and /feedback, and the contact pages'
// settings (intro, map, Q&A topics). Only for people who edit the university pages (site.edit).
// Everything a visitor wrote is shown with textContent (core/dom.js h()), never as HTML.
import { api } from '../core/api.js';
import { $, h, mailHref } from '../core/dom.js';
import { t, pick, textLine, readLines } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { formatDateTime } from '../core/format.js';
import { confirmBox } from './confirm.js';

const KINDS = ['contact', 'qa', 'feedback'];
const STATUSES = ['new', 'read', 'answered', 'closed'];
const filter = { kind: '', status: '', page: 1 };
let open = null; // the message in the detail form
let mailOn = false;

export async function startInbox() {
  $('#inbox').hidden = false;
  const options = (list, prefix) => [h('option', { value: '' }, t('inbox.all')), ...list.map((v) => h('option', { value: v }, t(`${prefix}.${v}`)))];
  $('#mb-kind').replaceChildren(...options(KINDS, 'inbox.kind'));
  $('#mb-status').replaceChildren(...options(STATUSES, 'inbox.status'));
  $('#mb-set-status').replaceChildren(...STATUSES.map((v) => h('option', { value: v }, t(`inbox.status.${v}`))));
  $('#mb-kind').addEventListener('change', (e) => { filter.kind = e.target.value; filter.page = 1; load(); });
  $('#mb-status').addEventListener('change', (e) => { filter.status = e.target.value; filter.page = 1; load(); });
  $('#mb-prev').addEventListener('click', () => { filter.page -= 1; load(); });
  $('#mb-next').addEventListener('click', () => { filter.page += 1; load(); });
  $('#mb-close').addEventListener('click', closeDetail);
  $('#mb-detail').addEventListener('submit', saveMessage);
  $('#mb-delete').addEventListener('click', removeMessage);
  $('#mb-settings').addEventListener('submit', saveSettings);
  const first = await load();
  if (first) {
    fillSettings(first.contact);
    // New messages are sent on by email only when email is set up: the hint says so only then.
    $('#mb-settings-intro').textContent = t(first.mail ? 'contactSettings.intro' : 'contactSettings.introNoMail');
    $('#mb-settings').hidden = false;
  }
}

async function load() {
  const q = new URLSearchParams();
  if (filter.kind) q.set('kind', filter.kind);
  if (filter.status) q.set('status', filter.status);
  if (filter.page > 1) q.set('page', String(filter.page));
  let r;
  try {
    r = await api(`/site/messages${q.toString() ? `?${q}` : ''}`);
  } catch (err) {
    toast(errorText(err), { tone: 'error' });
    return null;
  }
  mailOn = r.mail;
  if (r.contact) shownCategories = r.contact.categories;
  filter.page = r.page;
  $('#mb-list').replaceChildren(...(r.messages.length ? r.messages.map(row) : [h('li', { class: 'se-empty' }, t('inbox.empty'))]));
  $('#mb-pager').hidden = r.pages <= 1;
  $('#mb-at').textContent = t('inbox.pageOf', { n: r.page, total: r.pages });
  $('#mb-prev').disabled = r.page <= 1;
  $('#mb-next').disabled = r.page >= r.pages;
  // The "new" count beside the status choice, so waiting messages are seen at once.
  const all = $('#mb-status').options[0];
  all.textContent = r.counts.new ? `${t('inbox.all')} (${t('inbox.status.new')} ${r.counts.new})` : t('inbox.all');
  return r;
}

/** What a message is about, in one line: its subject, else its topic, else the start of what was written. */
const about = (m) => m.subject || topic(m) || m.body.slice(0, 80) || t('inbox.noBody');
const topic = (m) => {
  if (!m.category) return '';
  if (m.kind === 'feedback') return t(`feedback.type.${m.category}`);
  const known = shownCategories.find((c) => c.th === m.category || c.en === m.category);
  return known ? pick(known) : m.category;
};

function row(m) {
  return h('li', { class: `se-item mb-item${m.status === 'new' ? ' mb-item--new' : ''}` },
    h('span', { class: 'se-item__text' },
      h('strong', {}, about(m)),
      h('small', {}, [t(`inbox.kind.${m.kind}`), m.name || t('inbox.anonymous'), formatDateTime(m.createdAt)].join(' · ')),
      h('span', { class: 'mb-tags' },
        h('span', { class: `mb-tag mb-tag--${m.status}` }, t(`inbox.status.${m.status}`)),
        m.published ? h('span', { class: 'mb-tag mb-tag--answered' }, t('inbox.onQa')) : null)),
    h('span', { class: 'se-item__actions' },
      h('button', { type: 'button', class: 'btn btn--soft btn--sm', onclick: () => openMessage(m.id) }, t('inbox.open'))));
}

async function openMessage(id) {
  try {
    const r = await api(`/site/messages/${encodeURIComponent(id)}`);
    mailOn = r.mail;
    fillDetail(r.message);
    load();
  } catch (err) {
    toast(errorText(err), { tone: 'error' });
  }
}

function fillDetail(m) {
  open = m;
  const form = $('#mb-detail');
  clearErrors(form);
  $('#mb-detail-title').textContent = `${t(`inbox.kind.${m.kind}`)}: ${about(m)}`;
  const fact = (label, ...value) => [h('dt', {}, label), h('dd', {}, ...value)];
  $('#mb-facts').replaceChildren(...[
    fact(t('inbox.from'), m.name || t('inbox.anonymous')),
    m.email ? fact(t('contact.email'), h('a', { href: mailHref(m.email) }, m.email)) : null,
    m.phone ? fact(t('contact.phone'), h('a', { href: `tel:${m.phone.replace(/[^\d+]/g, '')}` }, m.phone)) : null,
    fact(t('inbox.sentAt'), formatDateTime(m.createdAt)),
    topic(m) ? fact(t('inbox.topic'), topic(m)) : null,
    m.subject ? fact(t('inbox.subject'), m.subject) : null,
    fact(t('inbox.body'), h('span', { class: 'mb-body' }, m.body || t('inbox.noBody'))),
  ].filter(Boolean).flat());
  $('#mb-set-status').value = m.status;
  $('#mb-answer').value = m.answer;
  $('#mb-answered').hidden = !m.answeredAt;
  $('#mb-answered').textContent = m.answeredAt ? t('inbox.answeredBy', { name: m.answeredBy, date: formatDateTime(m.answeredAt) }) : '';
  // "Email the answer" only when email is set up and the sender gave an address.
  $('#mb-notify').checked = false;
  $('#mb-notify-row').hidden = !(mailOn && m.email);
  $('#mb-publish-row').hidden = m.kind !== 'qa';
  $('#mb-published').checked = m.published;
  form.hidden = false;
  form.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function closeDetail() {
  $('#mb-detail').hidden = true;
  open = null;
}

async function saveMessage(event) {
  event.preventDefault();
  if (!open) return;
  const form = $('#mb-detail');
  clearErrors(form);
  const button = $('#mb-save');
  button.setAttribute('aria-busy', 'true');
  try {
    const r = await api(`/site/messages/${encodeURIComponent(open.id)}`, {
      method: 'POST',
      body: {
        status: $('#mb-set-status').value,
        answer: $('#mb-answer').value,
        ...(open.kind === 'qa' ? { published: $('#mb-published').checked } : {}),
        notify: $('#mb-notify').checked,
      },
    });
    mailOn = r.mail;
    fillDetail(r.message);
    toast(t(r.emailed ? 'inbox.emailed' : 'inbox.saved'));
    load();
  } catch (err) {
    if (err.data && err.data.fields) showErrors(form, err.data.fields, '#mb-error', 'inbox.error');
    else toast(errorText(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function removeMessage() {
  if (!open || !(await confirmBox(t('inbox.deleteConfirm'), { danger: true }))) return;
  try {
    await api(`/site/messages/${encodeURIComponent(open.id)}/delete`, { method: 'POST', body: {} });
    closeDetail();
    toast(t('inbox.deleted'));
    load();
  } catch (err) {
    toast(errorText(err), { tone: 'error' });
  }
}

// ---------- Contact pages' settings ----------

let shownCategories = [];

function fillSettings(contact) {
  $('#mb-intro-th').value = contact.intro.th;
  $('#mb-intro-en').value = contact.intro.en;
  $('#mb-map').value = contact.map;
  $('#mb-map-link').value = contact.mapLink;
  shownCategories = contact.categories;
  $('#mb-categories').placeholder = textLine({ th: 'ทุนการศึกษา', en: 'Scholarships' });
  $('#mb-categories').value = contact.categories.map((c) => textLine(c)).join('\n');
}

async function saveSettings(event) {
  event.preventDefault();
  const form = $('#mb-settings');
  clearErrors(form);
  const button = $('#mb-settings-save');
  button.setAttribute('aria-busy', 'true');
  try {
    const r = await api('/site/contact', {
      method: 'POST',
      body: {
        intro: { th: $('#mb-intro-th').value, en: $('#mb-intro-en').value },
        map: $('#mb-map').value.trim(),
        mapLink: $('#mb-map-link').value.trim(),
        categories: readLines($('#mb-categories').value.split(/\r?\n/).filter((l) => l.trim()), shownCategories.map((name) => ({ name }))).map((line) => line.text),
      },
    });
    fillSettings(r.contact);
    toast(t('contactSettings.saved'));
  } catch (err) {
    if (err.data && err.data.fields) showErrors(form, err.data.fields, '#mb-settings-error', 'siteEdit.error');
    else toast(errorText(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

function clearErrors(form) {
  form.querySelectorAll('[data-error-for]').forEach((p) => { p.hidden = true; p.textContent = ''; });
  form.querySelectorAll('.form-error').forEach((p) => { p.hidden = true; });
}

function showErrors(form, fields, boxSel, prefix) {
  for (const [path, code] of Object.entries(fields)) {
    const box = form.querySelector(`[data-error-for="${path}"]`);
    if (box) {
      box.textContent = t(`${prefix}.${code}`);
      box.hidden = false;
    }
  }
  const all = $(boxSel);
  all.textContent = t('admin.saveInvalid');
  all.hidden = false;
}
