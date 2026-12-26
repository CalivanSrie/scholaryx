import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick, getLang, formatDate, hasText } from '../core/i18n.js';
import { renderLangSwitch } from '../components/lang-switch.js';
import { mountBotCheck } from '../core/bot-check.js';
import { applyError, statusText, when, panel, warn, hint } from './apply-common.js';
import { renderForm } from './apply-form.js';
import { confirmBox } from '../components/confirm.js';

const ROUND = /^\/apply\/round\/([A-Za-z0-9_-]{1,40})$/;
const FORM = /^\/apply\/form\/(aa_[0-9a-f-]{36})$/;
const RESULT = /^\/apply\/result\/(aa_[0-9a-f-]{36})$/;
const TITLES = { list: 'apply.pageTitle', me: 'apply.meTitle', round: 'apply.roundTitle', form: 'apply.formTitle', result: 'apply.resultTitle' };

function where() {
  const p = location.pathname;
  if (p === '/apply/me') return { view: 'me' };
  let m = ROUND.exec(p);
  if (m) return { view: 'round', code: m[1] };
  m = FORM.exec(p);
  if (m) return { view: 'form', id: m[1] };
  m = RESULT.exec(p);
  if (m) return { view: 'result', id: m[1] };
  return { view: 'list' };
}

const body = () => $('#ap-body');

function show(...nodes) {
  body().replaceChildren(...nodes);
}

function setTitle(key, extra = '') {
  const el = $('#ap-title');
  el.textContent = extra ? `${t(key)}: ${extra}` : t(key);
}

function bar(me) {
  const box = $('#ap-bar');
  if (!me.signedIn) {
    box.hidden = true;
    return;
  }
  const out = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('apply.signOut'));
  out.addEventListener('click', async () => {
    out.setAttribute('aria-busy', 'true');
    try {
      await api('/apply/sign-out', { method: 'POST', body: {}, redirectOn401: false });
      location.assign('/apply');
    } catch (err) {
      out.removeAttribute('aria-busy');
      box.append(warn(applyError(err)));
    }
  });
  box.replaceChildren(
    h('span', { class: 'ap-who' }, t('apply.signedInAs', { email: me.applicant.email })),
    h('a', { class: 'btn btn--soft btn--sm', href: '/apply/me' }, t('apply.myApplications')),
    out,
  );
  box.hidden = false;
}

function signInBox(me, { lead = 'apply.signInLead' } = {}) {
  const box = h('form', { class: 'ap-panel ap-form', novalidate: true });
  const error = warn('');
  error.hidden = true;
  const email = h('input', { type: 'email', id: 'ap-email', class: 'field__input', autocomplete: 'email', maxlength: '254', required: true, inputmode: 'email' });
  const trap = h('input', { type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', class: 'ap-trap', 'aria-hidden': 'true' });
  const bot = h('div', { class: 'ap-bot', hidden: true });
  const codeBot = h('div', { class: 'ap-bot', hidden: true });
  const ask = h('button', { type: 'submit', class: 'btn btn--primary' }, t('apply.sendCode'));
  const code = h('input', { type: 'text', id: 'ap-code', class: 'field__input', autocomplete: 'one-time-code', inputmode: 'numeric', maxlength: '6', pattern: '[0-9]{6}' });
  const enter = h('button', { type: 'button', class: 'btn btn--primary' }, t('apply.signIn'));
  const again = h('button', { type: 'button', class: 'btn btn--outline' }, t('apply.otherEmail'));
  const step2 = h('div', { class: 'ap-step', hidden: true },
    hint(t('apply.codeSent')),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ap-code' }, t('apply.codeLabel')), code),
    codeBot,
    h('div', { class: 'ap-actions' }, enter, again));
  const step1 = h('div', { class: 'ap-step' },
    hint(t(lead)),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'ap-email' }, t('apply.emailLabel')), email),
    h('label', { class: 'ap-trap', 'aria-hidden': 'true' }, 'Website', trap),
    bot,
    h('div', { class: 'ap-actions' }, ask));
  box.append(h('h2', { class: 'ap-sub' }, t('apply.signInTitle')), step1, step2, error);
  const siteKey = me.form && me.form.turnstile;
  let check = null;
  let codeCheck = null;
  let codeCheckAsked = false;
  const askCodeCheck = () => {
    if (!siteKey || codeCheckAsked) return;
    codeCheckAsked = true;
    codeBot.hidden = false;
    mountBotCheck(codeBot, siteKey, getLang()).then((c) => {
      codeCheck = c;
      codeCheckAsked = Boolean(c);
    }).catch(() => { codeCheckAsked = false; });
  };
  if (siteKey) {
    bot.hidden = false;
    mountBotCheck(bot, siteKey, getLang()).then((c) => { check = c; }).catch(() => null);
  }
  const fail = (err) => {
    error.textContent = applyError(err);
    error.hidden = false;
  };
  const signIn = async () => {
    error.hidden = true;
    if (siteKey && !(codeCheck && codeCheck.token())) {
      askCodeCheck();
      fail({ code: 'bot_check' });
      return;
    }
    enter.setAttribute('aria-busy', 'true');
    try {
      await api('/apply/sign-in', { method: 'POST', redirectOn401: false, body: { email: email.value, code: code.value, ...(codeCheck ? { turnstile: codeCheck.token() } : {}) } });
      location.reload();
    } catch (err) {
      fail(err);
      if (codeCheck) codeCheck.reset();
      enter.removeAttribute('aria-busy');
    }
  };
  box.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!step2.hidden) {
      if (enter.getAttribute('aria-busy') !== 'true') await signIn();
      return;
    }
    error.hidden = true;
    email.removeAttribute('aria-invalid');
    if (!email.value.trim() || !email.checkValidity()) {
      email.setAttribute('aria-invalid', 'true');
      fail({ code: 'bad_email' });
      email.focus();
      return;
    }
    if (siteKey && !(check && check.token())) {
      fail({ code: 'bot_check' });
      return;
    }
    ask.setAttribute('aria-busy', 'true');
    try {
      await api('/apply/code', { method: 'POST', redirectOn401: false, body: { email: email.value, website: trap.value, _t: (me.form && me.form.token) || '', lang: getLang(), ...(check ? { turnstile: check.token() } : {}) } });
      step1.hidden = true;
      step2.hidden = false;
      askCodeCheck();
      code.focus();
    } catch (err) {
      fail(err);
    } finally {
      if (check) check.reset();
      ask.removeAttribute('aria-busy');
    }
  });
  enter.addEventListener('click', signIn);
  again.addEventListener('click', () => {
    step2.hidden = true;
    step1.hidden = false;
    code.value = '';
    email.focus();
  });
  return box;
}

function roundCard(r) {
  return h('li', { class: 'ap-card ap-card--open' },
    h('div', { class: 'ap-card__text' },
      h('a', { class: 'ap-card__name', href: `/apply/round/${encodeURIComponent(r.code)}` }, pick(r.name) || r.code),
      h('span', { class: 'ap-meta' }, t('apply.closes', { date: when(r.closesAt) }))),
    icon('chevron-right'));
}

async function listView(me) {
  setTitle(TITLES.list);
  const parts = [];
  if (!me.signedIn) parts.push(signInBox(me));
  try {
    const list = await api('/apply/rounds?limit=100', { redirectOn401: false });
    parts.push(panel(h('h2', { class: 'ap-sub' }, t('apply.openRounds')),
      list.items.length ? h('ul', { class: 'ap-list' }, list.items.map(roundCard)) : hint(t('apply.noRounds'))));
  } catch (err) {
    parts.push(panel(hint(err && err.status === 404 ? t('apply.byLinkOnly') : applyError(err))));
  }
  show(...parts);
}

async function roundView(me, code) {
  setTitle(TITLES.round);
  let round;
  try {
    round = (await api(`/apply/rounds/${encodeURIComponent(code)}`, { redirectOn401: false })).round;
  } catch (err) {
    show(panel(hint(err && err.status === 404 ? t('apply.roundGone') : applyError(err)), h('a', { href: '/apply' }, t('apply.backToRounds'))));
    return;
  }
  setTitle(TITLES.round, pick(round.name) || round.code);
  const facts = h('dl', { class: 'ap-facts' },
    h('dt', {}, t('apply.opens')), h('dd', {}, when(round.opensAt)),
    h('dt', {}, t('apply.closesLabel')), h('dd', {}, when(round.closesAt)),
    round.announceAt ? [h('dt', {}, t('apply.announce')), h('dd', {}, when(round.announceAt))] : null,
    h('dt', {}, t('apply.choicesLabel')), h('dd', {}, String(round.maxChoices)));
  const programmes = h('ul', { class: 'ap-list' }, round.programmes.map((p) => h('li', { class: 'ap-card' },
    h('span', { class: 'ap-card__name' }, pick(p.name) || p.code || t('apply.programme')),
    p.degree ? h('span', { class: 'ap-meta' }, pick(p.degree)) : null,
    p.seats ? h('span', { class: 'ap-meta' }, t('apply.seats', { n: p.seats })) : null)));
  const docs = h('ul', { class: 'ap-docs' }, round.documents.map((d) => h('li', {}, pick(d.name) || d.key, d.required ? h('span', { class: 'ap-need' }, ` ${t('apply.required')}`) : null)));
  const parts = [panel(facts),
    panel(h('h2', { class: 'ap-sub' }, t('apply.programmes')), round.programmes.length ? programmes : hint(t('apply.noProgrammes'))),
    panel(h('h2', { class: 'ap-sub' }, t('apply.documents')), round.documents.length ? docs : hint(t('apply.noDocuments')))];
  if (!me.signedIn) parts.push(signInBox(me, { lead: 'apply.signInToApply' }));
  else {
    const error = warn('');
    error.hidden = true;
    const go = h('button', { type: 'button', class: 'btn btn--primary' }, t('apply.start'));
    const key = sessionStorage.getItem(`apply:${round.code}`) || crypto.randomUUID();
    sessionStorage.setItem(`apply:${round.code}`, key);
    go.addEventListener('click', async () => {
      error.hidden = true;
      go.setAttribute('aria-busy', 'true');
      try {
        const out = await api('/apply/applications', { method: 'POST', redirectOn401: false, body: { round: round.code, idemKey: key } });
        location.assign(`/apply/form/${out.application.id}`);
      } catch (err) {
        if (err && err.code === 'already_applied' && err.data && err.data.detail && err.data.detail.id) {
          location.assign(`/apply/form/${err.data.detail.id}`);
          return;
        }
        error.textContent = applyError(err);
        error.hidden = false;
        go.removeAttribute('aria-busy');
      }
    });
    parts.push(panel(hint(t('apply.startLead')), error, h('div', { class: 'ap-actions' }, go)));
  }
  show(...parts);
}

function promotedLines(r) {
  if (!r || !r.promoted || r.status !== 'passed') return null;
  return [h('strong', { class: 'ap-ok' }, t('apply.promoted')),
    r.confirmBy && r.can && r.can.confirm ? h('span', { class: 'ap-meta' }, t('apply.confirmBy', { date: when(r.confirmBy) })) : null];
}

async function meView(me) {
  setTitle(TITLES.me);
  if (!me.signedIn) {
    show(signInBox(me));
    return;
  }
  const rows = me.items.map((a) => {
    const target = a.result ? `/apply/result/${a.id}` : `/apply/form/${a.id}`;
    return h('li', { class: 'ap-card' },
      h('a', { class: 'ap-card__name', href: target }, (a.round && pick(a.round.name)) || t('apply.application')),
      h('span', { class: 'ap-chip' }, statusText(a.status)),
      a.number ? h('span', { class: 'ap-meta' }, t('apply.numberIs', { number: a.number })) : null,
      a.sentAt ? h('span', { class: 'ap-meta' }, t('apply.sentOn', { date: formatDate(a.sentAt, { withTime: true }) })) : null,
      promotedLines(a.result),
      h('a', { class: 'ap-meta', href: `/apply/result/${a.id}` }, t('apply.seeResult')));
  });
  show(panel(h('h2', { class: 'ap-sub' }, t('apply.myApplications')),
    rows.length ? h('ul', { class: 'ap-list' }, rows) : hint(t('apply.noApplications')),
    h('a', { href: '/apply' }, t('apply.backToRounds'))));
}

async function load(id) {
  try {
    return await api(`/apply/applications/${id}`, { redirectOn401: false });
  } catch (err) {
    show(panel(hint(err && err.status === 404 ? t('apply.applicationGone') : applyError(err)), h('a', { href: '/apply/me' }, t('apply.myApplications'))));
    return null;
  }
}

async function formView(me, id) {
  setTitle(TITLES.form);
  if (!me.signedIn) {
    show(signInBox(me));
    return;
  }
  const data = await load(id);
  if (!data) return;
  if (data.round) setTitle(TITLES.form, pick(data.round.name) || data.round.code);
  show(renderForm(data, { reload: () => formView(me, id), email: me.applicant && me.applicant.email }));
}

async function resultView(me, id) {
  setTitle(TITLES.result);
  if (!me.signedIn) {
    show(signInBox(me));
    return;
  }
  const data = await load(id);
  if (!data) return;
  const a = data.application;
  const lines = [
    h('p', { class: 'ap-strong' }, (data.round && pick(data.round.name)) || ''),
    a.number ? h('p', {}, t('apply.numberIs', { number: a.number })) : null,
    h('p', {}, t('apply.statusIs', { status: statusText(a.status) })),
  ];
  if (data.result) lines.push(...resultLines(me, id, data.result));
  else lines.push(hint(data.round && data.round.announceAt ? t('apply.notYetOn', { date: when(data.round.announceAt) }) : t('apply.notYet')));
  show(panel(...lines, h('a', { href: '/apply/me' }, t('apply.myApplications'))));
}

function resultLines(me, id, r) {
  const out = [h('p', { class: 'ap-result', role: 'status' }, hasText(`apply.outcome.${r.status}`) ? t(`apply.outcome.${r.status}`) : statusText(r.status))];
  if (r.promoted && r.status === 'passed') out.push(h('p', { class: 'ap-strong' }, t('apply.promoted')));
  const name = r.programme && r.programme.name ? pick(r.programme.name) : '';
  if (name) out.push(h('p', {}, t('apply.programmeIs', { name })));
  if (r.confirmBy && r.can && r.can.confirm) out.push(hint(t('apply.confirmBy', { date: when(r.confirmBy) })));
  const can = r.can || {};
  if (!can.confirm && !can.decline) return out;
  const error = h('p', { class: 'ap-warn', role: 'alert', hidden: true });
  const act = async (button, what) => {
    if (what === 'decline' && !(await confirmBox(t('apply.declineAsk'), { title: t('apply.declineSeat'), confirmLabel: t('apply.declineSeat'), danger: true }))) return;
    button.setAttribute('aria-busy', 'true');
    error.hidden = true;
    try {
      await api(`/apply/applications/${id}/${what}`, { method: 'POST', body: {}, redirectOn401: false });
      await resultView(me, id);
    } catch (err) {
      error.textContent = applyError(err);
      error.hidden = false;
      button.removeAttribute('aria-busy');
    }
  };
  const buttons = [];
  if (can.confirm) {
    const yes = h('button', { type: 'button', class: 'btn btn--primary' }, t('apply.confirmSeat'));
    yes.addEventListener('click', () => act(yes, 'confirm'));
    buttons.push(yes);
  }
  if (can.decline) {
    const no = h('button', { type: 'button', class: 'btn btn--outline' }, t('apply.declineSeat'));
    no.addEventListener('click', () => act(no, 'decline'));
    buttons.push(no);
  }
  out.push(error, h('div', { class: 'ap-actions' }, ...buttons));
  return out;
}

start(async () => {
  const at = where();
  await boot({ page: 'apply', titleKey: TITLES[at.view], withNav: false });
  renderLangSwitch($('#lang-switch'));
  let me;
  try {
    me = await api('/apply/me', { redirectOn401: false });
  } catch (err) {
    show(panel(warn(applyError(err))));
    return;
  }
  bar(me);
  if (at.view === 'round') await roundView(me, at.code);
  else if (at.view === 'me') await meView(me);
  else if (at.view === 'form') await formView(me, at.id);
  else if (at.view === 'result') await resultView(me, at.id);
  else await listView(me);
});
