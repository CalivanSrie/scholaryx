import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { confirmBox } from '../components/confirm.js';
import { enc, schError, amountText, dayText, momentText, statusBadge, eligibilityText, callFacts, facts, openApplyForm } from './scholarships-apply.js';
import { pager as pagerBar } from '../components/pager.js';

const PAGE = 20;

function say(text) {
  const box = $('#sch-message');
  box.textContent = text || '';
  box.hidden = !text;
}

function pager(box, total, offset, go) {
  box.replaceChildren(pagerBar({ offset, size: PAGE, total, go, keys: { prev: 'scholarships.prev', next: 'scholarships.next', of: 'scholarships.pageOf' } }));
}

async function reloadAll() {
  await Promise.all([loadCalls(0), loadMine(0)]);
}

async function loadCalls(offset = 0) {
  const q = $('#sch-q').value.trim();
  const data = await api(`/scholarships/calls?limit=${PAGE}&offset=${offset}${q ? `&q=${enc(q)}` : ''}`);
  const list = $('#sch-call-list');
  list.replaceChildren(...data.items.map((c) => {
    const open = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, c.mine ? t('scholarships.openMine') : t('scholarships.details'));
    open.addEventListener('click', () => showCall(c.id, c.mine ? c.mine.id : null).catch((err) => say(schError(err))));
    return h('li', { class: 'sch-card' },
      h('div', { class: 'sch-card__head' }, h('strong', { class: 'sch-card__name' }, pick(c.name)), c.mine ? statusBadge(c.mine.status) : null),
      h('p', { class: 'sch-hint' }, [c.code, c.sponsor, amountText(c.amountSatang, c.currency), t('scholarships.awardsN', { n: c.awards })].filter(Boolean).join(' · ')),
      h('p', { class: 'sch-hint' }, t('scholarships.closes', { date: dayText(c.closesOn) })),
      h('p', { class: c.eligible ? 'sch-ok' : 'sch-hint' }, c.eligible ? t('scholarships.canApply') : t(`scholarships.reason.${c.reason}`)),
      h('div', { class: 'sch-actions' }, open));
  }));
  if (!data.items.length) list.append(h('li', { class: 'sch-hint' }, t('scholarships.noCalls')));
  pager($('#sch-call-pager'), data.total, offset, (o) => loadCalls(o).catch((err) => say(schError(err))));
}

async function showCall(id, appId = null) {
  const { call } = await api(`/scholarships/calls/${enc(id)}`);
  const panel = $('#sch-detail');
  panel.hidden = false;
  $('#sch-detail-title').textContent = pick(call.name);
  const form = h('div', { class: 'sch-apply' });
  let app = null;
  if (appId) {
    const mine = await api('/scholarships/me?limit=200');
    app = mine.items.find((a) => a.id === appId) || null;
  }
  const close = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.close'));
  close.addEventListener('click', () => { panel.hidden = true; });
  const docs = (call.documents || []).map((d) => h('li', {}, `${pick(d.name)}${d.required ? ` (${t('scholarships.required')})` : ''}`));
  $('#sch-detail-body').replaceChildren(...[
    callFacts(call),
    pick(call.description) ? h('p', { class: 'sch-text' }, pick(call.description)) : null,
    h('h3', { class: 'sch-subtitle' }, t('scholarships.eligibility')),
    h('ul', { class: 'sch-bullets' }, ...eligibilityText(call).map((x) => h('li', {}, x))),
    docs.length ? h('h3', { class: 'sch-subtitle' }, t('scholarships.documents')) : null,
    docs.length ? h('ul', { class: 'sch-bullets' }, ...docs) : null,
    form,
    h('div', { class: 'sch-actions' }, close),
  ].filter(Boolean));
  const editable = !app || ['draft', 'returned'].includes(app.status);
  if (editable && (call.eligible || app)) openApplyForm(form, { call, app, say, onDone: async () => { panel.hidden = true; await reloadAll(); } });
  else if (!call.eligible && !app) form.replaceChildren(h('p', { class: 'sch-hint' }, t(`scholarships.reason.${call.reason || 'not_eligible'}`)));
  panel.scrollIntoView({ block: 'start' });
}

function awardBlock(a, reload) {
  const w = a.award;
  if (!w) return null;
  const rows = facts([
    [t('scholarships.amount'), amountText(w.amountSatang, w.currency)],
    [t('scholarships.term'), w.termId || ''],
    [t('scholarships.payoutLabel'), t(`scholarships.payout.${w.payout}`)],
    [t('scholarships.creditLabel'), w.creditStatus ? t(`scholarships.credit.${w.creditStatus}`) : ''],
    [t('scholarships.awardStatus'), t(`scholarships.awardState.${w.status}`)],
  ]);
  const out = [rows];
  if (w.status === 'active' && w.declineUntil) {
    const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.decline'));
    b.addEventListener('click', async () => {
      if (!(await confirmBox(t('scholarships.declineConfirm'), { danger: true }))) return;
      try {
        await api(`/scholarships/awards/${enc(w.id)}/decline`, { method: 'POST', body: { version: w.version } });
        await reload();
      } catch (err) {
        say(schError(err));
      }
    });
    out.push(h('p', { class: 'sch-hint' }, t('scholarships.declineUntil', { date: dayText(w.declineUntil) })), h('div', { class: 'sch-actions' }, b));
  }
  return out;
}

async function loadMine(offset = 0) {
  const data = await api(`/scholarships/me?limit=${PAGE}&offset=${offset}`);
  const focus = new URLSearchParams(location.search).get('id');
  const list = $('#sch-mine-list');
  const reload = () => loadMine(offset);
  list.replaceChildren(...data.items.map((a) => {
    const actions = [];
    if (['draft', 'returned'].includes(a.status) && a.call) {
      const edit = h('button', { type: 'button', class: 'btn btn--primary btn--sm' }, t('scholarships.edit'));
      edit.addEventListener('click', () => showCall(a.call.id, a.id).catch((err) => say(schError(err))));
      actions.push(edit);
    }
    if (['draft', 'submitted', 'returned'].includes(a.status)) {
      const wd = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('scholarships.withdraw'));
      wd.addEventListener('click', async () => {
        if (!(await confirmBox(t('scholarships.withdrawConfirm'), { danger: true }))) return;
        try {
          await api(`/scholarships/applications/${enc(a.id)}/withdraw`, { method: 'POST', body: { version: a.version } });
          await reloadAll();
        } catch (err) {
          say(schError(err));
        }
      });
      actions.push(wd);
    }
    return h('li', { class: `sch-card${focus === a.id ? ' sch-card--focus' : ''}`, id: `sch-app-${a.id}` },
      h('div', { class: 'sch-card__head' }, h('strong', { class: 'sch-card__name' }, a.call ? `${a.call.code} ${pick(a.call.name)}` : a.callId), statusBadge(a.status)),
      h('p', { class: 'sch-hint' }, a.submittedAt ? t('scholarships.sentOn', { date: formatSent(a.submittedAt) }) : t('scholarships.notSent')),
      a.status === 'returned' ? h('p', { class: 'sch-warn' }, t('scholarships.returnedHint')) : null,
      awardBlock(a, reload),
      actions.length ? h('div', { class: 'sch-actions' }, ...actions) : null);
  }));
  if (!data.items.length) list.append(h('li', { class: 'sch-hint' }, t('scholarships.noApplications')));
  pager($('#sch-mine-pager'), data.total, offset, (o) => loadMine(o).catch((err) => say(schError(err))));
  if (focus) {
    const el = document.getElementById(`sch-app-${focus}`);
    if (el) el.scrollIntoView({ block: 'center' });
  }
}

const formatSent = (iso) => momentText(iso);

start(async () => {
  const { me } = await boot({ page: 'scholarships', titleKey: 'scholarships.pageTitle' });
  const s = (me && me.scholarships) || {};
  $('#sch-search').addEventListener('submit', (event) => {
    event.preventDefault();
    loadCalls(0).catch((err) => say(schError(err)));
  });
  if (!s.apply && !s.own) $('#sch-calls').hidden = true;
  await reloadAll().catch((err) => say(schError(err)));
});
