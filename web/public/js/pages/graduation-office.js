import { api } from '../core/api.js';
import { $, h, debounce } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { toast } from '../core/toast.js';
import { withProof } from '../components/proof-dialog.js';
import { openCaseDialog } from './grade-staff-common.js';
import { cardTable } from '../components/table-cards.js';

const STATUSES = ['pending', 'approved', 'returned', 'rejected', 'withdrawn'];
const fail = (root, err) => root.replaceChildren(h('p', { class: 'gd-note', role: 'alert' }, errorText(err)));
const studentText = (s) => [s.studentId, s.name].filter(Boolean).join(' · ');
export const curriculumText = (c) => (c ? [c.code, pick(c.name)].filter(Boolean).join(' · ') : '-');

function table(head, rows) {
  return h('div', { class: 'table-scroll gd-scroll', tabindex: '0', role: 'region', 'aria-label': head.join(', ') },
    cardTable(h('table', { class: 'data-table gd-table' }, h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: head.length }, t('common.empty')))))));
}

const link = (text, onClick) => {
  const b = h('button', { type: 'button', class: 'gd-link' }, text);
  b.addEventListener('click', onClick);
  return b;
};

async function mayExport(type) {
  try {
    return (await api('/imports/types', { background: true })).types.some((x) => x.key === type);
  } catch {
    return false;
  }
}

const OPEN_BATCH = ['draft', 'returned', 'stale'];

export function hasUnsent({ items, counts, batches }) {
  const all = Object.values(counts).reduce((a, n) => a + n, 0);
  if (items.length < all) return true;
  const sent = new Set(batches.filter((b) => !OPEN_BATCH.includes(b.status)).map((b) => b.id));
  return items.some((r) => !r.published && !sent.has(r.batchId));
}

function applications() {
  const root = $('#gd-view-applications');
  const status = h('select', { class: 'field__input', id: 'gd-app-status' }, h('option', { value: '' }, t('common.all')), STATUSES.map((s) => h('option', { value: s }, t(`graduation.status.${s}`))));
  const list = h('div', { class: 'gd-check' });
  const exportLink = h('a', { class: 'btn btn--outline btn--sm', href: '/api/imports/graduation-candidates/export?format=xlsx', hidden: true }, t('graduation.office.export'));
  mayExport('graduation-candidates').then((yes) => { exportLink.hidden = !yes; });
  root.replaceChildren(h('div', { class: 'gd-bar' }, h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'gd-app-status' }, t('graduation.office.status')), status), exportLink), list);
  const load = async () => {
    list.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
    try {
      const data = await api(`/graduation/office${status.value ? `?status=${encodeURIComponent(status.value)}` : ''}`);
      list.replaceChildren(table(
        [t('graduation.col.student'), t('graduation.col.curriculum'), t('graduation.col.term'), t('graduation.col.status'), t('graduation.col.honours'), t('graduation.col.date')],
        data.items.map((a) => h('tr', {}, h('td', {}, a.caseId ? link(studentText(a.student), () => openCaseDialog(a.caseId, { done: load })) : studentText(a.student)),
          h('td', {}, curriculumText(a.curriculum)), h('td', {}, a.termId), h('td', {}, t(`graduation.status.${a.status}`)),
          h('td', {}, a.honours ? t(`graduation.honours.${a.honours}`) : '-'), h('td', {}, formatDate(a.createdAt))))),
      ...(data.total ? [h('p', { class: 'gd-note' }, t('graduation.office.total', { n: data.total }))] : []));
    } catch (err) {
      fail(list, err);
    }
  };
  status.addEventListener('change', load);
  return load;
}

function student(renderCheck) {
  const root = $('#gd-view-student');
  const input = h('input', { class: 'field__input', id: 'gd-find', type: 'search', maxlength: 80, autocomplete: 'off', 'aria-describedby': 'gd-find-hint' });
  const found = h('ul', { class: 'gd-found', 'aria-live': 'polite' });
  const out = h('div', { class: 'gd-check' });
  let latest = 0;
  root.replaceChildren(h('div', { class: 'field gd-picker' }, h('label', { class: 'field__label', for: 'gd-find' }, t('graduation.office.find')), input,
    h('p', { class: 'field__hint', id: 'gd-find-hint' }, t('recpage.findHint'))), found, out);
  const openOne = async (id) => {
    out.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
    try {
      const data = await api(`/graduation/students/${encodeURIComponent(id)}`);
      out.replaceChildren(h('h2', { class: 'gd-card__title' }, studentText(data.student)), renderCheck(data));
    } catch (err) {
      fail(out, err);
    }
  };
  input.addEventListener('input', debounce(async () => {
    const q = input.value.trim();
    const mine = ++latest;
    if (q.length < 2) {
      found.replaceChildren();
      return;
    }
    try {
      const data = await api(`/graduation/students?q=${encodeURIComponent(q)}`);
      if (mine !== latest) return;
      found.replaceChildren(...(data.students.length ? data.students.map((s) => {
        const b = h('button', { type: 'button', class: 'btn btn--soft btn--sm' }, studentText(s));
        b.addEventListener('click', () => openOne(s.id));
        return h('li', {}, b);
      }) : [h('li', { class: 'gd-note' }, t('recpage.findNone'))]));
    } catch (err) {
      if (mine === latest) found.replaceChildren(h('li', { class: 'gd-note', role: 'alert' }, errorText(err)));
    }
  }, 300));
  return async () => {};
}

function rules() {
  const root = $('#gd-view-rules');
  const pickBox = h('select', { class: 'field__input', id: 'gd-rules-curriculum' });
  const form = h('div', { class: 'gd-check' });
  root.replaceChildren(h('div', { class: 'field gd-picker' }, h('label', { class: 'field__label', for: 'gd-rules-curriculum' }, t('graduation.picker')), pickBox), form);
  const open = async () => {
    if (!pickBox.value) return;
    form.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
    let data;
    try {
      data = await api(`/graduation/rules/${encodeURIComponent(pickBox.value)}`);
    } catch (err) {
      fail(form, err);
      return;
    }
    const r = data.rules;
    const cats = data.curriculum.categories || [];
    const rowsOf = cats.map((c) => {
      const cur = r.categories[c.key] || {};
      const parent = h('select', { class: 'field__input', 'aria-label': t('graduation.rules.parent') }, h('option', { value: '' }, t('graduation.rules.noParent')),
        cats.filter((x) => x.key !== c.key).map((x) => h('option', { value: x.key, selected: x.key === cur.parentKey }, pick(x.name))));
      const order = h('input', { class: 'field__input', type: 'number', min: 1, max: 99, step: 1, value: cur.order || 1, 'aria-label': t('graduation.rules.order') });
      const free = h('input', { type: 'checkbox', checked: cur.free === true, 'aria-label': t('graduation.free') });
      const minGpa = h('input', { class: 'field__input', type: 'number', min: 0, step: 0.01, value: cur.minGpa == null ? '' : cur.minGpa, 'aria-label': t('graduation.rules.minGpa') });
      const outside = h('input', { type: 'checkbox', checked: (r.outsideMajor || []).includes(c.key), 'aria-label': t('graduation.rules.outside') });
      return { key: c.key, el: h('tr', {}, h('td', {}, pick(c.name)), h('td', {}, parent), h('td', {}, order), h('td', { class: 'gd-center' }, free), h('td', {}, minGpa), h('td', { class: 'gd-center' }, outside)), parent, order, free, minGpa, outside };
    });
    const numberField = (id, label, value, step = 1) => {
      const input = h('input', { class: 'field__input', id, type: 'number', step, value });
      return { input, el: h('div', { class: 'field' }, h('label', { class: 'field__label', for: id }, label), input) };
    };
    const minGpax = numberField('gd-r-gpax', t('graduation.rules.minGpax'), r.minGpax, 0.01);
    const normal = numberField('gd-r-normal', t('graduation.rules.normalYears'), r.normalYears);
    const max = numberField('gd-r-max', t('graduation.rules.maxYears'), r.maxYears);
    const hours = numberField('gd-r-hours', t('graduation.rules.activityHours'), r.activityHours);
    const tests = data.tests.map((x) => {
      const box = h('input', { type: 'checkbox', id: `gd-r-test-${x.key}`, checked: r.tests.includes(x.key) });
      return { key: x.key, box, el: h('label', { class: 'gd-check-line', for: `gd-r-test-${x.key}` }, box, h('span', {}, pick(x.name))) };
    });
    const eq = h('textarea', { class: 'field__input field__input--area', id: 'gd-r-eq', rows: 4 });
    eq.value = (r.equivalents || []).map((e) => `${e.courseCode} = ${e.equals.join(', ')}`).join('\n');
    const save = h('button', { type: 'button', class: 'btn btn--primary', disabled: !data.canEdit }, t('graduation.rules.save'));
    save.addEventListener('click', async () => {
      const categories = {};
      for (const x of rowsOf) categories[x.key] = { parentKey: x.parent.value || null, order: Number(x.order.value), free: x.free.checked, minGpa: x.minGpa.value === '' ? null : Number(x.minGpa.value) };
      const equivalents = eq.value.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
        const [code, rest = ''] = l.split('=');
        return { courseCode: code.trim().toUpperCase(), equals: rest.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean) };
      });
      const body = {
        version: r.version, categories, minGpax: Number(minGpax.input.value), normalYears: Number(normal.input.value), maxYears: Number(max.input.value), activityHours: Number(hours.input.value),
        tests: tests.filter((x) => x.box.checked).map((x) => x.key), equivalents, outsideMajor: rowsOf.filter((x) => x.outside.checked).map((x) => x.key),
      };
      save.setAttribute('aria-busy', 'true');
      try {
        await withProof((proof) => api(`/graduation/rules/${encodeURIComponent(pickBox.value)}`, { method: 'POST', body: { ...body, ...proof } }));
        toast(t('graduation.rules.saved'));
        await open();
      } catch (err) {
        if (err && err.code !== 'cancelled') toast(errorText(err), { tone: 'error' });
        save.removeAttribute('aria-busy');
      }
    });
    form.replaceChildren(...[
      h('div', { class: 'table-scroll gd-scroll', tabindex: '0', role: 'region', 'aria-label': t('graduation.rules.categories') },
        cardTable(h('table', { class: 'data-table gd-table' }, h('thead', {}, h('tr', {}, ['graduation.col.category', 'graduation.rules.parent', 'graduation.rules.order', 'graduation.free', 'graduation.rules.minGpa', 'graduation.rules.outside'].map((k) => h('th', { scope: 'col' }, t(k))))),
          h('tbody', {}, rowsOf.map((x) => x.el))))),
      h('div', { class: 'gd-grid' }, minGpax.el, normal.el, max.el, hours.el),
      tests.length ? h('fieldset', { class: 'gd-fieldset' }, h('legend', {}, t('graduation.rules.tests')), tests.map((x) => x.el)) : null,
      h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'gd-r-eq' }, t('graduation.rules.equivalents')), eq, h('p', { class: 'gd-note' }, t('graduation.rules.equivalentsHint'))),
      data.canEdit ? save : h('p', { class: 'gd-note' }, t('graduation.rules.readOnly'))].filter(Boolean));
  };
  pickBox.addEventListener('change', open);
  return async () => {
    try {
      const list = (await api('/graduation/curricula')).items || [];
      pickBox.replaceChildren(...list.map((c) => h('option', { value: c.id }, `${c.code} : ${pick(c.name)}`)));
      await open();
    } catch (err) {
      fail(form, err);
    }
  };
}

export function statusList(root, path, { canAsk, want }) {
  const load = async () => {
    root.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
    try {
      const data = await api(path);
      root.replaceChildren(h('p', { class: 'gd-note' }, t('graduation.follow.intro')), table(
        [t('graduation.col.student'), t('graduation.col.current'), t('graduation.col.want'), ''],
        data.items.map((x) => {
          const ask = canAsk ? h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('graduation.follow.ask')) : null;
          if (ask) {
            ask.addEventListener('click', async () => {
              ask.setAttribute('aria-busy', 'true');
              try {
                await withProof((proof) => api(`/records/${encodeURIComponent(x.userId)}/registry`, { method: 'POST', body: { values: { status: want }, ...proof } }));
                toast(t('graduation.follow.asked'));
                ask.disabled = true;
              } catch (err) {
                if (err && err.code !== 'cancelled') toast(errorText(err), { tone: 'error' });
              } finally {
                ask.removeAttribute('aria-busy');
              }
            });
          }
          return h('tr', {}, h('td', {}, studentText(x)), h('td', {}, x.current || '-'), h('td', {}, want), h('td', {}, ask || ''));
        })));
    } catch (err) {
      fail(root, err);
    }
  };
  return load;
}

export function setUpOffice({ renderCheck, canAskStatus, office }) {
  if (!office) return { student: student(renderCheck) };
  return {
    applications: applications(),
    student: student(renderCheck),
    rules: rules(),
    status: statusList($('#gd-view-status'), '/graduation/office/record-status', { canAsk: canAskStatus, want: 'graduated' }),
  };
}
