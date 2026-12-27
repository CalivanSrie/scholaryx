import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick, hasText } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { errorText } from '../core/errors.js';
import { nothingHere } from '../components/states.js';
import { field, say } from './office-tabs.js';

const P = 'fbk';
const SUBJECT_MAX = 120;
const TEXT_MAX = 3000;
const PAGE = 50;

const show = (name, on) => { $(`#${P}-view-${name}`).hidden = !on; };
const words = (err) => (err && err.code && hasText(`feedback.error.${err.code}`) ? t(`feedback.error.${err.code}`) : errorText(err));
const status = (s) => t(`feedback.status.${s}`);
const nameOf = (list, key) => {
  const found = list.find((x) => x.key === key || x.id === key);
  return found ? pick(found.name) || key : key;
};

function fieldError(box, err) {
  const fields = err && err.data && err.data.fields;
  if (fields && typeof fields === 'object') {
    const keys = Object.keys(fields);
    box.textContent = keys.map((k) => `${hasText(`feedback.field.${k}`) ? t(`feedback.field.${k}`) : k}: ${hasText(`feedback.fieldError.${fields[k]}`) ? t(`feedback.fieldError.${fields[k]}`) : fields[k]}`).join(' · ');
  } else box.textContent = words(err);
  box.hidden = false;
}

function repliesBlock(replies) {
  if (!replies.length) return h('p', { class: 'fbk-hint' }, t('feedback.noReplies'));
  return h('ul', { class: 'fbk-replies' }, ...replies.map((r) => h('li', { class: 'fbk-reply' },
    h('span', { class: 'fbk-reply__on' }, t('feedback.answerOf', { date: formatDate(r.on) })), h('p', { class: 'fbk-text' }, r.text))));
}

function codeScreen(code, onDone) {
  const box = $(`#${P}-view-code`);
  const input = h('input', { type: 'text', class: 'fbk-code', value: code, readonly: true, 'aria-label': t('feedback.code.label'), spellcheck: 'false', autocomplete: 'off' });
  const copy = h('button', { type: 'button', class: 'btn btn--outline' }, t('feedback.code.copy'));
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code);
      say(P, t('feedback.code.copied'));
    } catch {
      input.select();
      say(P, t('feedback.code.copyFailed'));
    }
  });
  const done = h('button', { type: 'button', class: 'btn btn--primary' }, t('feedback.code.done'));
  done.addEventListener('click', () => {
    input.value = '';
    box.replaceChildren();
    show('code', false);
    say(P, '');
    onDone();
  });
  box.replaceChildren(
    h('h2', { class: 'fbk-title' }, t('feedback.code.title')),
    h('p', { class: 'fbk-note' }, t('feedback.code.text')),
    input,
    h('p', { class: 'fbk-warn' }, t('feedback.code.keep')),
    h('div', { class: 'fbk-actions' }, copy, done),
  );
  show('code', true);
  done.focus();
}

function sendView(box, options, onSent) {
  const topic = h('select', {}, ...options.topics.map((x) => h('option', { value: x.key }, pick(x.name) || x.key)));
  const unit = h('select', {}, ...options.units.map((u) => h('option', { value: u.id, selected: u.id === options.rootId }, pick(u.name) || u.id)));
  const subject = h('input', { type: 'text', maxlength: String(SUBJECT_MAX), required: true, autocomplete: 'off' });
  const text = h('textarea', { class: 'fbk-textarea', rows: '7', maxlength: String(TEXT_MAX), required: true });
  const counter = h('p', { class: 'fbk-hint', 'aria-live': 'polite' });
  const count = () => { counter.textContent = t('feedback.counter', { n: Array.from(text.value).length, max: TEXT_MAX }); };
  text.addEventListener('input', count);
  count();
  const anon = h('input', { type: 'checkbox', role: 'switch', id: `${P}-anon` });
  const anonBlock = options.allowAnonymous
    ? h('div', { class: 'fbk-anon' },
      h('label', { class: 'fbk-switch', for: `${P}-anon` }, anon, h('span', {}, t('feedback.anonymous'))),
      h('p', { class: 'fbk-note' }, t('feedback.anonymousHelp')))
    : '';
  const error = h('p', { class: 'fbk-warn', role: 'alert', hidden: true });
  const submit = h('button', { type: 'submit', class: 'btn btn--primary' }, t('feedback.send'));
  const form = h('form', { class: 'fbk-form', novalidate: true },
    field(t('feedback.topic'), topic), field(t('feedback.unit'), unit), field(t('feedback.subject'), subject), field(t('feedback.text'), text), counter, anonBlock, error,
    h('div', { class: 'fbk-actions' }, submit));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    submit.setAttribute('aria-busy', 'true');
    try {
      const out = await api('/feedback', { method: 'POST', body: { topic: topic.value, unitId: unit.value, subject: subject.value, text: text.value, anonymous: anon.checked } });
      subject.value = '';
      text.value = '';
      anon.checked = false;
      count();
      if (out.followCode) {
        show('send', false);
        codeScreen(out.followCode, () => { show('send', true); onSent(); });
      } else {
        say(P, t('feedback.sentNamed'));
        onSent();
      }
    } catch (err) {
      fieldError(error, err);
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });
  box.replaceChildren(h('h2', { class: 'fbk-title', id: `${P}-send-title` }, t('feedback.send.title')), h('p', { class: 'fbk-note' }, t('feedback.send.intro')), form);
}

function followView(box) {
  const code = h('input', { type: 'text', maxlength: '40', autocomplete: 'off', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX' });
  const result = h('div', { class: 'fbk-result', 'aria-live': 'polite' });
  const error = h('p', { class: 'fbk-warn', role: 'alert', hidden: true });
  const form = h('form', { class: 'fbk-form' }, field(t('feedback.follow.code'), code), error, h('div', { class: 'fbk-actions' }, h('button', { type: 'submit', class: 'btn btn--outline' }, t('feedback.follow.look'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    result.replaceChildren();
    try {
      const out = await api('/feedback/follow', { method: 'POST', body: { code: code.value } });
      result.replaceChildren(h('div', { class: 'fbk-card' },
        h('h3', { class: 'fbk-card__title' }, out.subject),
        h('p', { class: 'fbk-hint' }, `${formatDate(out.createdOn)} · ${status(out.status)}`),
        repliesBlock(out.replies)));
    } catch (err) {
      error.textContent = err && err.status === 404 ? t('feedback.follow.notFound') : words(err);
      error.hidden = false;
    }
  });
  box.replaceChildren(h('h2', { class: 'fbk-title', id: `${P}-follow-title` }, t('feedback.follow.title')), h('p', { class: 'fbk-note' }, t('feedback.follow.hint')), form, result);
}

async function mineView(box, focusId) {
  const items = [];
  let topics = [];
  const list = h('ul', { class: 'fbk-list' });
  const more = h('button', { type: 'button', class: 'btn btn--outline' }, t('feedback.mine.more'));
  const empty = h('p', { class: 'empty' }, t('feedback.mine.none'));
  const load = async (reset) => {
    if (reset) items.length = 0;
    const data = await api(`/feedback/me?limit=${PAGE}&offset=${items.length}`);
    items.push(...data.items);
    topics = data.topics || [];
    list.replaceChildren(...items.map((i) => {
      const card = h('details', { class: 'fbk-card', id: `fb-${i.id}` },
        h('summary', { class: 'fbk-card__title' }, i.subject),
        h('p', { class: 'fbk-hint' }, `${nameOf(topics, i.topic)} · ${formatDate(i.createdOn)} · ${status(i.status)}`),
        repliesBlock(i.replies));
      if (i.id === focusId) card.open = true;
      return h('li', {}, card);
    }));
    empty.hidden = items.length > 0;
    more.hidden = items.length >= data.total;
    if (focusId) {
      const target = document.getElementById(`fb-${focusId}`);
      if (target) target.scrollIntoView({ block: 'center' });
    }
  };
  more.addEventListener('click', () => load(false).catch((err) => say(P, words(err))));
  box.replaceChildren(h('h2', { class: 'fbk-title', id: `${P}-mine-title` }, t('feedback.mine.title')), empty, list, more);
  await load(true);
  return () => load(true);
}

start(async () => {
  const { me } = await boot({ page: 'feedback', titleKey: 'feedback.pageTitle' });
  if (!(me && me.feedback && me.feedback.send)) {
    $(`.${P}-page`).replaceChildren(nothingHere());
    return;
  }
  const options = await api('/feedback/options');
  const params = new URLSearchParams(location.search);
  followView($(`#${P}-view-follow`));
  show('follow', true);
  show('mine', true);
  const reload = await mineView($(`#${P}-view-mine`), params.get('id') || '');
  sendView($(`#${P}-view-send`), options, () => reload().catch((err) => say(P, words(err))));
  show('send', true);
});
