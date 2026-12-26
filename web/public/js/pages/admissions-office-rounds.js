import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, formatDate, langLabel } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { showRefusal, clearRefusal } from '../core/field-errors.js';
import { pager as pagerBar } from '../components/pager.js';
import { cardTable } from '../components/table-cards.js';
import { confirmBox } from '../components/confirm.js';
import { yearToShown, yearFromShown } from '../components/record/logic.js';

const PAGE = 50;
const DATES = ['opensAt', 'closesAt', 'announceAt', 'confirmBy'];
const ERRORS = {
  round_locked: 'admissions.rounds.error.locked',
  round_changed: 'admissions.rounds.error.changed',
  code_taken: 'admissions.rounds.error.codeTaken',
  committee_not_allowed: 'admissions.rounds.error.committee',
  committee_missing: 'admissions.rounds.error.committeeMissing',
  programme_used: 'admissions.rounds.error.programmeUsed',
  programmes_missing: 'admissions.rounds.error.programmesMissing',
  curriculum_inactive: 'admissions.rounds.error.curriculum',
  no_seats: 'admissions.rounds.error.noSeats',
  score_items_missing: 'admissions.rounds.error.scoreItems',
  privacy_notice_missing: 'admissions.rounds.error.notice',
  dates_missing: 'admissions.rounds.error.dates',
  unit_inactive: 'admissions.rounds.error.unit',
  not_draft: 'admissions.rounds.error.notDraft',
  idempotency_mismatch: 'admissions.rounds.error.changed',
  counts_changed: 'admissions.rounds.error.countsChanged',
  not_open: 'admissions.rounds.error.notOpen',
  has_applications: 'admissions.rounds.error.hasApplications',
};
const filter = { status: '', unitId: '', offset: 0 };
let yearEra = 'CE';

export const ready = (me) => Boolean(me.admissions && me.admissions.manage);

const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-key`).replace(/[^A-Za-z0-9_-]/g, '');
const twoDigits = (n) => String(n).padStart(2, '0');
function localValue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return `${d.getFullYear()}-${twoDigits(d.getMonth() + 1)}-${twoDigits(d.getDate())}T${twoDigits(d.getHours())}:${twoDigits(d.getMinutes())}`;
}
const isoValue = (local) => (local ? new Date(local).toISOString() : null);
const when = (iso) => (iso ? formatDate(iso, { withTime: true }) : '-');

function field(label, input, hint = '') {
  const id = `ao-${Math.random().toString(36).slice(2, 10)}`;
  input.id = id;
  if (input.type !== 'checkbox') input.classList.add('field__input');
  return h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input, hint ? h('p', { class: 'field__hint' }, hint) : '');
}

function table(columns, rows, caption = '') {
  return h('div', { class: 'table-scroll ao-scroll', tabindex: '0' },
    cardTable(h('table', { class: 'data-table ao-table' },
      caption ? h('caption', { class: 'ao-caption' }, caption) : '',
      h('thead', {}, h('tr', {}, ...columns.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, ...r.map((cell) => h('td', {}, cell === null || cell === undefined || cell === '' ? '-' : cell))))))));
}

const must = (text) => `${text} ${t('apply.requiredMark')}`;
const group = (label, ...children) => h('div', { class: 'ao-panel', role: 'group', 'aria-label': label }, ...children);

function showError(box, err, inputs = {}) {
  if (err && err.code === 'invalid_fields') {
    showRefusal({ inputs, err, box, text: () => t('admissions.rounds.error.fields') });
    return;
  }
  if (err && ERRORS[err.code]) {
    let problems = [];
    try {
      problems = (JSON.parse((err.data && err.data.detail) || '{}').problems || []).filter((p) => ERRORS[p]);
    } catch {
      problems = [];
    }
    box.replaceChildren(problems.length > 1 ? h('ul', { class: 'ao-list' }, ...problems.map((p) => h('li', {}, t(ERRORS[p])))) : t(ERRORS[err.code]));
  } else box.textContent = errorText(err);
  box.hidden = false;
}

function select(options, value, { empty = '' } = {}) {
  return h('select', {}, empty ? h('option', { value: '' }, empty) : '', ...options.map((o) => h('option', { value: o.value, selected: o.value === value }, o.label)));
}
const listOptions = (list) => list.map((x) => ({ value: x.key, label: pick(x.name) }));

function pager(offset, total, go) {
  return pagerBar({ offset, size: PAGE, total, go, keys: { prev: 'admissions.rounds.prev', next: 'admissions.rounds.next', of: 'admissions.rounds.pageOf' } });
}

function rowList(title, items, makeRow, blank, locked) {
  const list = h('ol', { class: 'ao-rows' });
  const rows = [];
  const add = (item) => {
    const row = makeRow(item);
    const li = h('li', { class: 'ao-row' }, ...row.nodes);
    if (!locked) {
      const remove = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admissions.rounds.remove'));
      remove.addEventListener('click', () => {
        rows.splice(rows.indexOf(row), 1);
        li.remove();
      });
      li.append(h('div', { class: 'ao-actions' }, remove));
    }
    rows.push(row);
    list.append(li);
  };
  items.forEach(add);
  const more = h('button', { type: 'button', class: 'btn btn--outline btn--sm', hidden: locked }, t('admissions.rounds.add'));
  more.addEventListener('click', () => add(blank()));
  const inputsOf = (name) => Object.fromEntries(rows.flatMap((r, i) => Object.entries(r.inputs || {}).map(([key, el]) => [`${name}.${i}.${key}`, el])));
  const node = h('div', { class: 'ao-panel', role: 'group', 'aria-label': title }, h('h3', { class: 'ao-subtitle' }, title), list, h('div', { class: 'ao-actions' }, more));
  return { node, read: () => rows.map((r) => r.read()), inputs: (name) => ({ [name]: node, ...inputsOf(name) }) };
}

function pairFields(label, value, { max = 160, long = false, need = 'required', disabled = false } = {}) {
  const make = (v) => (long ? h('textarea', { rows: '6', maxlength: String(max), disabled }, v || '') : h('input', { type: 'text', maxlength: String(max), value: v || '', disabled }));
  const en = make(value && value.en);
  const th = make(value && value.th);
  const enLabel = langLabel(label, 'en', { need });
  return { nodes: [field(need === 'required' && !long ? must(enLabel) : enLabel, en), field(langLabel(label, 'th'), th)], read: () => ({ en: en.value, th: th.value }), first: en };
}

async function editor(box, say, data, units) {
  const creating = !data;
  const round = data ? data.round : { code: '', name: {}, kind: 'direct', committeeIds: [], scoreItems: [], passScore: null, privacyNotice: {}, status: 'draft' };
  const locked = Boolean(data && data.locked);
  const draft = round.status === 'draft';
  let options = data ? data.options : null;
  const idemKey = newKey();
  const error = h('p', { class: 'ao-warn', role: 'alert', hidden: true });
  const code = h('input', { type: 'text', maxlength: '20', value: round.code, autocomplete: 'off', spellcheck: 'false', disabled: locked || !draft });
  const unit = select(units.map((u) => ({ value: u.id, label: pick(u.name) })), round.unitId || '', { empty: t('admissions.rounds.chooseUnit') });
  unit.disabled = !creating;
  const kind = select(['quota', 'portfolio', 'exam', 'direct'].map((k) => ({ value: k, label: t(`admissions.rounds.kind.${k}`) })), round.kind);
  kind.disabled = locked;
  const year = h('input', { type: 'text', inputmode: 'numeric', maxlength: '4', autocomplete: 'off', value: yearToShown(round.academicYear, yearEra) });
  const yearRead = () => (year.value.trim() ? yearFromShown(year.value, yearEra) ?? year.value.trim() : null);
  const name = pairFields(t('admissions.rounds.name'), round.name);
  const dates = Object.fromEntries(DATES.map((k) => [k, h('input', { type: 'datetime-local', value: localValue(round[k]) })]));
  const notice = pairFields(t('admissions.rounds.notice'), round.privacyNotice, { max: 20000, long: true, disabled: locked });
  const pass = h('input', { type: 'number', min: '0', step: 'any', value: round.passScore === null || round.passScore === undefined ? '' : String(round.passScore) });

  const programmesBox = h('div');
  let programmes = null;
  const drawProgrammes = (list) => {
    const curricula = options ? options.curricula.map((c) => ({ value: c.id, label: `${c.code} ${pick(c.name)}${c.active ? '' : ` (${t('admissions.rounds.inactive')})`}` })) : [];
    const lists = options ? options.lists : { level: [], programType: [], qualification: [] };
    programmes = rowList(t('admissions.rounds.programmes'), list, (p) => {
      const cur = select(curricula, p.curriculumId || '', { empty: t('admissions.rounds.chooseCurriculum') });
      const major = h('input', { type: 'text', maxlength: '60', value: p.majorId || '' });
      const level = select(listOptions(lists.level), p.level || '', { empty: '-' });
      const type = select(listOptions(lists.programType), p.programType || '', { empty: '-' });
      const seats = h('input', { type: 'number', min: '0', max: '10000', step: '1', value: String(p.seats || 0) });
      const waitlist = h('input', { type: 'number', min: '0', max: '10000', step: '1', value: String(p.waitlist || 0) });
      const qual = select(listOptions(lists.qualification), p.minQualification || '', { empty: '-' });
      [cur, major, level, type, seats, waitlist, qual].forEach((x) => { x.disabled = locked; });
      return {
        nodes: [h('div', { class: 'ao-grid' }, field(must(t('admissions.rounds.curriculum')), cur), field(t('admissions.rounds.major'), major), field(t('admissions.rounds.level'), level),
          field(t('admissions.rounds.programType'), type), field(t('admissions.rounds.seats'), seats), field(t('admissions.rounds.waitlist'), waitlist), field(t('admissions.rounds.minQualification'), qual))],
        inputs: { curriculumId: cur, majorId: major, level, programType: type, seats, waitlist, minQualification: qual },
        read: () => ({
          ...(p.id ? { id: p.id } : {}), curriculumId: cur.value, majorId: major.value.trim() || null, level: level.value || null, programType: type.value || null,
          seats: Number(seats.value), waitlist: Number(waitlist.value), minQualification: qual.value || null,
        }),
      };
    }, () => ({ seats: 0, waitlist: 0 }), locked);
    const none = options && !options.curricula.some((c) => c.active);
    programmesBox.replaceChildren(...(options ? [none ? h('p', { class: 'ao-warn' }, t('admissions.rounds.noCurricula')) : '', programmes.node] : [h('p', { class: 'ao-hint' }, t('admissions.rounds.unitFirst'))]));
  };
  drawProgrammes(data ? data.programmes : []);
  unit.addEventListener('change', async () => {
    options = unit.value ? await api(`/admissions/options?unitId=${encodeURIComponent(unit.value)}`).catch(() => null) : null;
    drawProgrammes(programmes ? programmes.read() : []);
  });

  const documents = rowList(t('admissions.rounds.documents'), data ? data.documents : [], (d) => {
    const key = h('input', { type: 'text', maxlength: '30', value: d.key || '', autocomplete: 'off', spellcheck: 'false', disabled: locked });
    const dn = pairFields(t('admissions.rounds.docName'), d.name, { disabled: locked });
    const required = h('input', { type: 'checkbox', checked: d.required === true, disabled: locked });
    return { nodes: [field(must(t('admissions.rounds.key')), key, t('admissions.rounds.keyHint')), ...dn.nodes, h('label', { class: 'ao-check' }, required, t('admissions.rounds.required'))],
      inputs: { key, name: dn.first, required },
      read: () => ({ key: key.value.trim(), name: dn.read(), required: required.checked }) };
  }, () => ({}), locked);

  const items = rowList(t('admissions.rounds.scoreItems'), round.scoreItems, (x) => {
    const key = h('input', { type: 'text', maxlength: '30', value: x.key || '', autocomplete: 'off', spellcheck: 'false', disabled: locked });
    const xn = pairFields(t('admissions.rounds.itemName'), x.name, { disabled: locked });
    const max = h('input', { type: 'number', min: '1', max: '1000', step: 'any', value: x.max === undefined ? '100' : String(x.max), disabled: locked });
    const weight = h('input', { type: 'number', min: '0.01', max: '100', step: 'any', value: x.weight === undefined ? '1' : String(x.weight), disabled: locked });
    return { nodes: [h('div', { class: 'ao-grid' }, field(must(t('admissions.rounds.key')), key, t('admissions.rounds.keyHint')), field(must(t('admissions.rounds.max')), max), field(t('admissions.rounds.weight'), weight)), ...xn.nodes],
      inputs: { key, name: xn.first, max, weight },
      read: () => ({ key: key.value.trim(), name: xn.read(), max: Number(max.value), weight: Number(weight.value) }) };
  }, () => ({}), locked);

  const committee = new Map((data ? data.committee : []).map((m) => [m.id, m]));
  const memberList = h('ul', { class: 'ao-list' });
  const drawMembers = () => {
    memberList.replaceChildren(...[...committee.values()].map((m) => {
      const out = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admissions.rounds.remove'));
      out.addEventListener('click', () => {
        committee.delete(m.id);
        drawMembers();
      });
      return h('li', {}, m.name || m.id, m.live === false ? ` (${t('admissions.rounds.notLive')})` : '', ' ', out);
    }));
  };
  drawMembers();
  const search = h('input', { type: 'search', maxlength: '60', autocomplete: 'off' });
  const found = h('ul', { class: 'ao-list' });
  const find = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admissions.rounds.find'));
  find.addEventListener('click', async () => {
    const unitId = creating ? unit.value : round.unitId;
    if (!unitId) return;
    try {
      const r = await api(`/admissions/reviewers?unitId=${encodeURIComponent(unitId)}&q=${encodeURIComponent(search.value.trim())}`);
      found.replaceChildren(...r.items.map((u) => {
        const add = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admissions.rounds.add'));
        add.addEventListener('click', () => {
          committee.set(u.id, { ...u, live: true });
          drawMembers();
        });
        return h('li', {}, u.name, ' ', add);
      }));
      if (!r.items.length) found.replaceChildren(h('li', {}, t('admissions.rounds.noReviewers')));
    } catch (err) {
      showError(error, err);
    }
  });

  const back = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admissions.rounds.back'));
  back.addEventListener('click', () => listView(box, say).catch((err) => say(errorText(err))));
  const save = h('button', { type: 'submit', class: 'btn btn--primary' }, t('admissions.rounds.save'));
  const publish = h('button', { type: 'button', class: 'btn btn--outline', hidden: creating || !draft }, t('admissions.rounds.publish'));
  publish.addEventListener('click', async () => {
    error.hidden = true;
    try {
      const out = await api(`/admissions/rounds/${encodeURIComponent(round.id)}/publish`, { method: 'POST', body: { version: round.version } });
      say(t('admissions.rounds.published'));
      await editor(box, say, { ...out, options: out.options || options }, units);
    } catch (err) {
      showError(error, err);
    }
  });

  const step = (button, path, body, done) => async () => {
    error.hidden = true;
    button.setAttribute('aria-busy', 'true');
    try {
      await done(await api(`/admissions/rounds/${encodeURIComponent(round.id)}/${path}`, { method: 'POST', body }));
    } catch (err) {
      button.removeAttribute('aria-busy');
      showError(error, err);
    }
  };
  const closing = data && data.closing;
  const close = h('button', { type: 'button', class: 'btn btn--danger-soft', hidden: creating || round.status !== 'open' || !closing }, t('admissions.rounds.closeNow'));
  close.addEventListener('click', async () => {
    if (!(await confirmBox(t('admissions.rounds.closeAsk', closing), { title: t('admissions.rounds.closeNow'), confirmLabel: t('admissions.rounds.closeNow'), danger: true }))) return;
    await step(close, 'close', { version: round.version, ...closing }, async (out) => {
      say(t('admissions.rounds.closed'));
      await editor(box, say, { ...out, options }, units);
    })();
  });
  const remove = h('button', { type: 'button', class: 'btn btn--danger-soft', hidden: creating || !draft || data.sent > 0 }, t('admissions.rounds.delete'));
  remove.addEventListener('click', async () => {
    if (!(await confirmBox(t('admissions.rounds.deleteAsk', { code: round.code }), { title: t('admissions.rounds.delete'), confirmLabel: t('admissions.rounds.delete'), danger: true }))) return;
    await step(remove, 'delete', { version: round.version }, async () => {
      await listView(box, say);
      say(t('admissions.rounds.deleted'));
    })();
  });

  const committeeBox = group(t('admissions.rounds.committee'), h('h3', { class: 'ao-subtitle' }, t('admissions.rounds.committee')), h('p', { class: 'ao-hint' }, t('admissions.rounds.committeeHint')), memberList,
    h('div', { class: 'ao-bar' }, field(t('admissions.rounds.findReviewer'), search), find), found);
  const noticeBox = group(t('admissions.rounds.noticeTitle'), h('h3', { class: 'ao-subtitle' }, t('admissions.rounds.noticeTitle')), h('p', { class: 'ao-hint' }, t('admissions.rounds.noticeHint')), ...notice.nodes);
  const controls = () => ({
    code, unitId: unit, name: name.first, kind, academicYear: year, ...dates, passScore: pass, committeeIds: committeeBox, privacyNotice: noticeBox,
    ...(programmes && options ? programmes.inputs('programmes') : {}), ...documents.inputs('documents'), ...items.inputs('scoreItems'),
  });

  const form = h('form', { class: 'ao-panel', novalidate: true },
    h('div', { class: 'ao-actions' }, back),
    h('h2', { class: 'ao-title' }, creating ? t('admissions.rounds.new') : t('admissions.rounds.edit', { code: round.code })),
    creating ? '' : h('p', { class: 'ao-hint' }, t(`admissions.rounds.status.${round.status}`), ' · ', t('admissions.rounds.sent', { n: data.sent })),
    locked ? h('p', { class: 'ao-warn' }, t('admissions.rounds.lockedNote')) : '',
    h('div', { class: 'ao-grid' }, field(must(t('admissions.rounds.code')), code, t('admissions.rounds.codeHint')), field(must(t('admissions.rounds.unit')), unit), field(t('admissions.rounds.kindLabel'), kind),
      field(t('admissions.rounds.academicYear'), year, t('admissions.rounds.academicYearHint'))),
    ...name.nodes,
    h('div', { class: 'ao-grid' }, ...DATES.map((k) => field(t(`admissions.rounds.date.${k}`), dates[k]))),
    h('p', { class: 'ao-hint' }, t('admissions.rounds.datesHint')),
    programmesBox,
    documents.node,
    items.node,
    field(t('admissions.rounds.passScore'), pass, t('admissions.rounds.passHint')),
    committeeBox,
    noticeBox,
    error,
    h('div', { class: 'ao-actions' }, save, publish, close, remove));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearRefusal(controls(), error);
    const body = {
      name: name.read(), committeeIds: [...committee.keys()], passScore: pass.value === '' ? null : Number(pass.value), academicYear: yearRead(),
      ...Object.fromEntries(DATES.map((k) => [k, isoValue(dates[k].value)])),
    };
    if (!locked) Object.assign(body, { kind: kind.value, privacyNotice: notice.read(), scoreItems: items.read(), documents: documents.read(), ...(programmes && options ? { programmes: programmes.read() } : {}) });
    if (creating || draft) body.code = code.value.trim();
    try {
      const out = creating
        ? await api('/admissions/rounds', { method: 'POST', body: { ...body, unitId: unit.value, idemKey } })
        : await api(`/admissions/rounds/${encodeURIComponent(round.id)}`, { method: 'POST', body: { ...body, version: round.version } });
      say(t('admissions.rounds.saved'));
      await editor(box, say, { ...out, options: out.options || options }, units);
    } catch (err) {
      showError(error, err, controls());
    }
  });
  box.replaceChildren(form);
}

async function listView(box, say) {
  const qs = new URLSearchParams({ limit: String(PAGE), offset: String(filter.offset) });
  if (filter.status) qs.set('status', filter.status);
  if (filter.unitId) qs.set('unitId', filter.unitId);
  const data = await api(`/admissions/rounds?${qs}`);
  yearEra = data.yearEra || 'CE';
  const status = select(data.statuses.map((s) => ({ value: s, label: t(`admissions.rounds.status.${s}`) })), filter.status, { empty: t('admissions.rounds.allStatuses') });
  const unit = select(data.units.map((u) => ({ value: u.id, label: pick(u.name) })), filter.unitId, { empty: t('admissions.rounds.allUnits') });
  const bar = h('form', { class: 'ao-bar' }, field(t('admissions.rounds.statusLabel'), status), field(t('admissions.rounds.unit'), unit),
    h('button', { type: 'submit', class: 'btn btn--outline' }, t('admissions.rounds.show')));
  bar.addEventListener('submit', (event) => {
    event.preventDefault();
    Object.assign(filter, { status: status.value, unitId: unit.value, offset: 0 });
    listView(box, say).catch((err) => say(errorText(err)));
  });
  const add = h('button', { type: 'button', class: 'btn btn--primary' }, t('admissions.rounds.new'));
  add.addEventListener('click', () => editor(box, say, null, data.units).catch((err) => say(errorText(err))));
  const rows = data.items.map((r) => {
    const open = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('admissions.rounds.open'));
    open.addEventListener('click', async () => {
      try {
        await editor(box, say, await api(`/admissions/rounds/${encodeURIComponent(r.id)}`), data.units);
      } catch (err) {
        say(errorText(err));
      }
    });
    return [h('span', { class: 'ao-ref' }, r.code), pick(r.name), t(`admissions.rounds.kind.${r.kind}`), r.unit ? pick(r.unit) : '-', t(`admissions.rounds.status.${r.status}`),
      when(r.opensAt), when(r.closesAt), open];
  });
  box.replaceChildren(
    h('p', { class: 'ao-hint' }, t('admissions.rounds.intro')),
    h('div', { class: 'ao-actions' }, add),
    bar,
    data.items.length ? table([t('admissions.rounds.code'), t('admissions.rounds.name'), t('admissions.rounds.kindLabel'), t('admissions.rounds.unit'), t('admissions.rounds.statusLabel'),
      t('admissions.rounds.date.opensAt'), t('admissions.rounds.date.closesAt'), ''], rows, t('admissions.rounds.total', { n: data.total })) : h('p', { class: 'empty' }, t('admissions.rounds.none')),
    pager(filter.offset, data.total, (offset) => {
      filter.offset = offset;
      listView(box, say).catch((err) => say(errorText(err)));
    }));
}

export async function render(box, me, { say }) {
  await listView(box, say);
}
