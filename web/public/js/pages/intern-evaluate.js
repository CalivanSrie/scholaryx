import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick, getLang } from '../core/i18n.js';
import { renderLangSwitch } from '../components/lang-switch.js';
import { mountBotCheck } from '../core/bot-check.js';
import { inError, facts, span, scoreForm, counter } from './internships-common.js';

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

function gone() {
  $('#ie-form').hidden = true;
  $('#ie-gone').hidden = false;
}

start(async () => {
  const raw = location.hash.slice(1);
  if (raw) history.replaceState(null, '', location.pathname);
  const { branding } = await boot({ page: 'intern-evaluate', titleKey: 'internships.evaluateTitle', withNav: false });
  let sent = false;
  renderLangSwitch($('#lang-switch'), {
    onPick: (code) => {
      if (code !== getLang() && !sent && TOKEN.test(raw)) history.replaceState(null, '', `${location.pathname}#${raw}`);
    },
  });
  if (!TOKEN.test(raw)) {
    gone();
    return;
  }
  let form;
  try {
    form = (await api('/internships/evaluate/open', { method: 'POST', body: { token: raw }, redirectOn401: false })).form;
  } catch {
    gone();
    return;
  }
  const box = $('#ie-form');
  const scores = scoreForm(form.criteria);
  const name = h('input', { type: 'text', maxlength: '120', required: true, autocomplete: 'name', class: 'field__input', id: 'ie-name' });
  const comment = h('textarea', { rows: '4', maxlength: '1000', class: 'field__input', id: 'ie-comment' });
  const error = h('p', { class: 'in-warn', role: 'alert', hidden: true });
  const bot = h('div', { class: 'ie-bot', id: 'ie-bot', hidden: true });
  const submit = h('button', { type: 'submit', class: 'btn btn--primary' }, t('internships.sendEvaluation'));
  box.replaceChildren(
    facts([
      [t('internships.student'), form.student.name],
      form.student.faculty ? [t('internships.faculty'), pick(form.student.faculty)] : null,
      [t('internships.company'), pick(form.company.name)],
      [t('internships.role'), form.role],
      [t('internships.dates'), span(form.fromDate, form.toDate)],
    ]),
    h('p', { class: 'in-hint' }, t('internships.evaluateIntro')),
    scores.node,
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ie-name' }, t('internships.evaluatorName')), name),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ie-comment' }, t('internships.evaluatorComment')), comment, counter(comment, 1000)),
    bot, error, h('div', { class: 'in-actions' }, submit),
  );
  box.hidden = false;
  const siteKey = branding.auth && branding.auth.turnstile;
  const check = siteKey ? await mountBotCheck(bot, siteKey, getLang()) : null;
  box.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.hidden = true;
    const given = scores.read();
    if (!given || !name.value.trim()) {
      error.textContent = t('internships.scoreAll');
      error.hidden = false;
      return;
    }
    if (siteKey && !(check && check.token())) {
      error.textContent = t('common.botCheck');
      error.hidden = false;
      return;
    }
    submit.setAttribute('aria-busy', 'true');
    try {
      await api('/internships/evaluate', { method: 'POST', redirectOn401: false, body: { token: raw, name: name.value, scores: given, comment: comment.value, ...(check ? { turnstile: check.token() } : {}) } });
      sent = true;
      box.hidden = true;
      $('#ie-done').hidden = false;
    } catch (err) {
      if (err && err.status === 404) gone();
      else {
        error.textContent = inError(err);
        error.hidden = false;
        if (check) check.reset();
      }
    } finally {
      submit.removeAttribute('aria-busy');
    }
  });
});
