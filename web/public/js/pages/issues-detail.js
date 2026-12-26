import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { field, say } from './office-tabs.js';
import { P, enc, fail, refuse, btn, when, statusBadge, priorityBadge, dueCell, photoLinks, photoPicker, timeline, timelineItems, nameOf, OPEN } from './issues-common.js';

const STAFF_STATUSES = ['in_progress', 'waiting', 'resolved', 'rejected'];
const NEEDS_NOTE = ['waiting', 'resolved', 'rejected'];

const needsNote = (err) => (err && err.code === 'note_required' ? Object.assign(err, { at: 'text' }) : err);
const call = (id, action, body) => api(`/issues/${enc(id)}/${action}`, { method: 'POST', body });

function facts(data) {
  const i = data.issue;
  const place = [i.building, i.room, i.place].filter(Boolean).join(' · ');
  const rows = [
    [t('issues.col.ref'), i.ref],
    [t('issues.col.category'), nameOf(data.category.name)],
    [t('issues.col.status'), statusBadge(i.status)],
    [t('issues.col.priority'), priorityBadge(i.priority)],
    [t('issues.col.place'), place || '-'],
    [t('issues.col.created'), when(i.createdAt)],
    OPEN.includes(i.status) ? [t('issues.col.due'), dueCell(i)] : null,
    i.assignee ? [t('issues.col.assignee'), i.assignee.name] : null,
    i.reporter ? [t('issues.col.reporter'), `${i.reporter.name}${i.reporter.email ? ` · ${i.reporter.email}` : ''}`] : null,
    i.rating ? [t('issues.col.rating'), t('issues.ratingValue', { n: String(i.rating) })] : null,
  ].filter(Boolean);
  return h('dl', { class: 'iss-facts' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));
}

function commentForm(data, reload) {
  const i = data.issue;
  const text = h('textarea', { rows: '4', maxlength: '2000' });
  const picker = photoPicker({ max: 3, onChange() {} });
  const internal = data.viewer.staff ? h('input', { type: 'checkbox', id: 'iss-internal' }) : null;
  const form = h('form', { class: 'iss-form' }, h('h3', { class: 'iss-subtitle' }, t('issues.addComment')), field(t('issues.commentText'), text), picker.box,
    internal ? h('label', { class: 'iss-check' }, internal, ' ', t('issues.internalNote')) : '',
    h('div', { class: 'iss-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('issues.send'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      await call(i.id, 'comment', { text: text.value, photoIds: picker.ids(), ...(internal ? { internal: internal.checked } : {}) });
      say(P, t('issues.commentSent'));
      reload();
    } catch (err) {
      refuse({ text }, needsNote(err));
    }
  });
  return form;
}

function reporterActions(data, reload) {
  const i = data.issue;
  const parts = [];
  let reopen = '';
  if (data.viewer.canReopen) {
    const note = h('textarea', { rows: '3', maxlength: '2000' });
    reopen = h('form', { class: 'iss-form' }, h('h3', { class: 'iss-subtitle' }, t('issues.notFixed')), field(t('issues.reopenText'), note),
      h('div', { class: 'iss-actions' }, h('button', { type: 'submit', class: 'btn btn--outline' }, t('issues.reopen'))));
    reopen.addEventListener('submit', async (event) => {
      event.preventDefault();
      try {
        await call(i.id, 'reopen', { version: i.version, text: note.value });
        say(P, t('issues.reopened'));
        reload();
      } catch (err) {
        refuse({ text: note }, needsNote(err));
      }
    });
  }
  if (i.status === 'resolved') {
    parts.push(h('div', { class: 'iss-panel' }, h('p', {}, t('issues.resolvedAsk', { days: String(data.viewer.reopenDays) })),
      h('div', { class: 'iss-actions' }, btn(t('issues.confirm'), async () => { await call(i.id, 'confirm', { version: i.version }); say(P, t('issues.confirmed')); reload(); }, 'btn--primary')), reopen));
  } else if (reopen) parts.push(h('div', { class: 'iss-panel' }, reopen));
  if (data.viewer.canRate) parts.push(ratingForm(data, reload));
  return parts;
}

function ratingForm(data, reload) {
  const i = data.issue;
  const name = `iss-rating-${i.id}`;
  const radios = [1, 2, 3, 4, 5].map((n) => {
    const input = h('input', { type: 'radio', name, value: String(n), id: `${name}-${n}` });
    return h('label', { class: 'iss-radio', for: `${name}-${n}` }, input, ' ', t(`issues.rate.${n}`));
  });
  const note = h('textarea', { rows: '3', maxlength: '500' });
  const form = h('form', { class: 'iss-form iss-panel' }, h('fieldset', { class: 'iss-fieldset' }, h('legend', { class: 'iss-subtitle' }, t('issues.rateTitle', { days: String(data.viewer.rateDays) })), ...radios),
    field(t('issues.rateNote'), note), h('div', { class: 'iss-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('issues.rateSend'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const picked = form.querySelector('input[type="radio"]:checked');
    if (!picked) {
      say(P, t('issues.ratePick'));
      return;
    }
    try {
      await call(i.id, 'rate', { version: i.version, rating: Number(picked.value), note: note.value });
      say(P, t('issues.rated'));
      reload();
    } catch (err) {
      fail(err);
    }
  });
  return form;
}

async function staffActions(data, reload, options) {
  const i = data.issue;
  const parts = [];
  if (!OPEN.includes(i.status) && i.status !== 'resolved') return parts;
  const open = OPEN.includes(i.status);
  const me = options.me;
  if (open) {
    const who = h('select', {});
    const fill = async (q) => {
      const found = (await api(`/issues/handlers?unitId=${enc(i.unitId)}&q=${enc(q)}`)).items;
      who.replaceChildren(h('option', { value: '' }, t('issues.pickHandler')), ...found.map((u) => h('option', { value: u.id, selected: i.assignee && i.assignee.id === u.id }, u.name)));
    };
    await fill('');
    const find = h('input', { type: 'search', maxlength: '60', autocomplete: 'off' });
    const assign = async (id) => { await call(i.id, 'assign', { version: i.version, assigneeId: id }); say(P, t('issues.assigned')); reload(); };
    parts.push(h('div', { class: 'iss-panel' }, h('h3', { class: 'iss-subtitle' }, t('issues.assignTitle')), field(t('issues.handlerSearch'), find),
      h('div', { class: 'iss-actions' }, btn(t('issues.handlerFind'), () => fill(find.value.trim()))), field(t('issues.col.assignee'), who),
      h('div', { class: 'iss-actions' }, btn(t('issues.assignTo'), async () => { if (who.value) await assign(who.value); }),
        me && data.viewer.handler ? btn(t('issues.takeIt'), () => assign(me.id)) : '')));
  }
  const status = h('select', {}, ...STAFF_STATUSES.filter((s) => s !== i.status && (open || s === 'in_progress')).map((s) => h('option', { value: s }, t(`issues.status.${s}`))));
  const text = h('textarea', { rows: '3', maxlength: '2000' });
  const form = h('form', { class: 'iss-form iss-panel' }, h('h3', { class: 'iss-subtitle' }, t('issues.statusTitle')), field(t('issues.col.status'), status), field(t('issues.statusNote'), text),
    h('p', { class: 'iss-hint' }, t('issues.statusNoteHint')), h('div', { class: 'iss-actions' }, h('button', { type: 'submit', class: 'btn btn--primary' }, t('issues.statusSave'))));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (NEEDS_NOTE.includes(status.value) && !text.value.trim()) {
      refuse({ text }, needsNote({ code: 'note_required' }));
      return;
    }
    try {
      await call(i.id, 'status', { version: i.version, status: status.value, text: text.value });
      say(P, t('issues.statusSaved'));
      reload();
    } catch (err) {
      refuse({ status, text }, needsNote(err));
    }
  });
  parts.push(form);
  if (data.viewer.manager && open) parts.push(managerActions(data, reload, options));
  return parts;
}

function managerActions(data, reload, options) {
  const i = data.issue;
  const priority = h('select', {}, ...['low', 'normal', 'high', 'urgent'].map((p) => h('option', { value: p, selected: p === i.priority }, t(`issues.priority.${p}`))));
  const units = h('select', {}, ...options.units.filter((u) => u.id !== i.unitId).map((u) => h('option', { value: u.id }, `${nameOf(u.name)} (${t(u.kind === 'faculty' && u.subtype && u.subtype !== 'faculty' ? `admin.org.subtype.${u.subtype}` : `issues.unitKind.${u.kind}`)})`)));
  const note = h('textarea', { rows: '3', maxlength: '2000' });
  return h('div', { class: 'iss-panel' }, h('h3', { class: 'iss-subtitle' }, t('issues.managerTitle')), field(t('issues.col.priority'), priority),
    h('div', { class: 'iss-actions' }, btn(t('issues.prioritySave'), async () => { await call(i.id, 'priority', { version: i.version, priority: priority.value }); say(P, t('issues.prioritySaved')); reload(); })),
    field(t('issues.reassignTo'), units), field(t('issues.reassignNote'), note), h('p', { class: 'iss-hint' }, t('issues.reassignHint')),
    h('div', { class: 'iss-actions' }, btn(t('issues.reassign'), async () => {
      await call(i.id, 'reassign', { version: i.version, unitId: units.value, text: note.value });
      const still = await api(`/issues/${enc(i.id)}`).then(() => true, (err) => {
        if (err && err.status === 404) return false;
        throw err;
      });
      if (still) reload();
      else options.gone();
      say(P, t('issues.reassigned'));
    })));
}

function history(i, data) {
  const list = timeline(i.id, data.events);
  let next = data.eventsNext;
  if (next === null || next === undefined) return [list];
  const more = btn(t('issues.moreEvents'), async () => {
    const page = await api(`/issues/${enc(i.id)}?offset=${enc(String(next))}`);
    list.append(...timelineItems(i.id, page.events));
    next = page.eventsNext;
    if (next === null || next === undefined) more.remove();
  });
  return [list, h('div', { class: 'iss-actions' }, more)];
}

export async function detailView(box, id, { back, options = null, me = null }) {
  const data = await api(`/issues/${enc(id)}`);
  const i = data.issue;
  const reload = () => detailView(box, id, { back, options, me }).catch(fail);
  const staff = data.viewer.staff;
  const backLink = () => h('p', {}, h('a', { class: 'btn btn--outline btn--sm', href: back }, icon('chevron-left'), h('span', {}, t('issues.back'))));
  const gone = () => box.replaceChildren(backLink(), h('p', { class: 'iss-message' }, t('issues.movedAway')));
  const ctx = staff ? { me, units: ((options || (await api('/issues/options'))).units) || [], gone } : null;
  const closed = i.status === 'closed' || i.status === 'rejected';
  const parts = staff ? await staffActions(data, reload, ctx) : [];
  box.replaceChildren(
    backLink(),
    h('h2', { class: 'iss-title' }, i.title),
    facts(data),
    i.description ? h('p', { class: 'iss-text' }, i.description) : '',
    photoLinks(i.id, data.photos),
    h('h3', { class: 'iss-subtitle' }, t('issues.timeline')),
    ...history(i, data),
    closed ? h('p', { class: 'iss-message' }, t(`issues.closedText.${i.status}`)) : commentForm(data, reload),
    ...(data.viewer.reporter ? reporterActions(data, reload) : []),
    ...parts,
  );
}
