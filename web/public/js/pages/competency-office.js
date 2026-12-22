import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { toast } from '../core/toast.js';
import { withProof } from '../components/proof-dialog.js';
import { openCaseDialog, loadScope } from './grade-staff-common.js';
import { addImportButton } from '../components/import-panel.js';

const fail = (root, err) => root.replaceChildren(h('p', { class: 'gd-note', role: 'alert' }, errorText(err)));
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

function table(head, rows) {
  return h('div', { class: 'table-scroll gd-scroll', tabindex: '0', role: 'region', 'aria-label': head.filter(Boolean).join(', ') },
    h('table', { class: 'data-table gd-table cp-entry' }, h('thead', {}, h('tr', {}, head.map((x) => h('th', { scope: 'col' }, x)))),
      h('tbody', {}, rows.length ? rows : h('tr', {}, h('td', { colspan: head.length }, t('common.empty'))))));
}

function batchEditor(root, id, back) {
  const load = async () => {
    root.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
    let b;
    try {
      b = (await api(`/competency/batches/${encodeURIComponent(id)}`)).batch;
    } catch (err) {
      fail(root, err);
      return;
    }
    const editable = b.status === 'open' || b.status === 'returned';
    const parts = (b.currentType || b.type).parts;
    const rows = b.items.map((r) => h('tr', {}, h('td', {}, [r.studentId, r.name].filter(Boolean).join(' · ')), h('td', {}, formatDate(r.takenOn)),
      ...parts.map((p) => h('td', {}, r.parts[p.key] == null ? '-' : String(r.parts[p.key]))), h('td', {}, r.total == null ? '-' : String(r.total)),
      h('td', {}, r.passed == null ? '-' : t(r.passed ? 'competency.passed' : 'competency.failed'))));
    const out = [back(), h('h2', { class: 'gd-card__title' }, `${pick(b.type.name)} · ${t(`competency.status.${b.status}`)}`),
      table([t('graduation.col.student'), t('competency.col.date'), ...parts.map((p) => `${pick(p.name)} (${p.max})`), t('competency.col.total'), t('competency.col.result')], rows)];
    if (editable) {
      const student = h('input', { class: 'field__input', id: 'cp-student', maxlength: 32, autocomplete: 'off' });
      const taken = h('input', { class: 'field__input', id: 'cp-taken', type: 'date', max: today(), value: today() });
      const inputs = parts.map((p) => h('input', { class: 'field__input', id: `cp-part-${p.key}`, type: 'number', min: 0, max: p.max, step: 0.01 }));
      const add = h('button', { type: 'button', class: 'btn btn--outline' }, t('competency.add'));
      add.addEventListener('click', async () => {
        const values = {};
        parts.forEach((p, i) => { values[p.key] = inputs[i].value === '' ? null : Number(inputs[i].value); });
        try {
          await api(`/competency/batches/${encodeURIComponent(b.id)}/results`, { method: 'PUT', body: { version: b.version, items: [{ studentId: student.value.trim(), takenOn: taken.value, parts: values }] } });
          await load();
        } catch (err) {
          toast(errorText(err), { tone: 'error' });
        }
      });
      const submit = h('button', { type: 'button', class: 'btn btn--primary', disabled: !b.items.length }, t('competency.submit'));
      submit.addEventListener('click', async () => {
        submit.setAttribute('aria-busy', 'true');
        try {
          await withProof((proof) => api(`/competency/batches/${encodeURIComponent(b.id)}/submit`, { method: 'POST', body: { version: b.version, digest: b.currentDigest, ...proof } }));
          toast(t('competency.submitted'));
          await load();
        } catch (err) {
          if (err && err.code !== 'cancelled') toast(errorText(err), { tone: 'error' });
          submit.removeAttribute('aria-busy');
        }
      });
      out.push(h('section', { class: 'gd-card' }, h('h3', { class: 'gd-card__title' }, t('competency.entry')),
        h('div', { class: 'gd-grid' },
          h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'cp-student' }, t('competency.studentId')), student),
          h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'cp-taken' }, t('competency.col.date')), taken),
          ...parts.map((p, i) => h('div', { class: 'field' }, h('label', { class: 'field__label', for: inputs[i].id }, `${pick(p.name)} (${p.max})`), inputs[i]))),
        add), submit);
    }
    if (b.caseId) {
      const open = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('graduation.office.open'));
      open.addEventListener('click', () => openCaseDialog(b.caseId, { done: load }));
      out.push(open);
    }
    if (['open', 'returned', 'pending'].includes(b.status)) {
      const withdraw = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('competency.withdraw'));
      withdraw.addEventListener('click', async () => {
        try {
          await api(`/competency/batches/${encodeURIComponent(b.id)}/withdraw`, { method: 'POST', body: {} });
          await load();
        } catch (err) {
          toast(errorText(err), { tone: 'error' });
        }
      });
      out.push(withdraw);
    }
    root.replaceChildren(...out);
  };
  return load;
}

export function setUpOffice(root) {
  const list = async () => {
    root.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
    let data;
    let types;
    try {
      data = await api('/competency/batches');
      types = (await api('/competency/types')).types.filter((x) => x.active);
    } catch (err) {
      fail(root, err);
      return;
    }
    const scope = await loadScope('/competency/scope');
    const type = h('select', { class: 'field__input', id: 'cp-type' }, types.map((x) => h('option', { value: x.key }, pick(x.name))));
    const unit = h('select', { class: 'field__input', id: 'cp-unit' }, scope.units.map((u) => h('option', { value: u.id }, pick(u.name))));
    const create = h('button', { type: 'button', class: 'btn btn--primary btn--sm' }, t('competency.newBatch'));
    const back = () => {
      const b = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('common.back'));
      b.addEventListener('click', list);
      return b;
    };
    const openBatch = (id) => batchEditor(root, id, back)();
    create.addEventListener('click', async () => {
      try {
        const out = await api('/competency/batches', { method: 'POST', body: { typeKey: type.value, unitId: unit.value } });
        await openBatch(out.batch.id);
      } catch (err) {
        toast(errorText(err), { tone: 'error' });
      }
    });
    const bar = h('div', { class: 'gd-bar' },
        h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'cp-type' }, t('competency.type')), type),
        scope.units.length ? h('div', { class: 'field' }, h('label', { class: 'field__label', for: 'cp-unit' }, t('standing.unit')), unit) : null, create,
        h('a', { class: 'btn btn--outline btn--sm', href: '/api/imports/competency-results/export?format=xlsx' }, t('competency.export')));
    addImportButton({ type: 'competency-results', place: (b) => bar.append(b), onDone: list });
    root.replaceChildren(bar,
      table([t('competency.type'), t('competency.col.status'), t('competency.col.count'), t('graduation.col.date'), ''], data.items.map((b) => {
        const open = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('graduation.office.open'));
        open.addEventListener('click', () => openBatch(b.id));
        return h('tr', {}, h('td', {}, pick(b.type.name)), h('td', {}, t(`competency.status.${b.status}`)), h('td', {}, String(b.count)), h('td', {}, formatDate(b.createdAt)), h('td', {}, open));
      })));
  };
  return list;
}

export function setUpTypes(root) {
  const load = async () => {
    root.replaceChildren(h('p', { class: 'gd-note' }, t('common.loading')));
    let data;
    try {
      data = await api('/competency/types');
    } catch (err) {
      fail(root, err);
      return;
    }
    const rows = data.types.map((x) => {
      const active = h('input', { type: 'checkbox', checked: x.active, disabled: !data.canEdit, 'aria-label': t('competency.active') });
      active.addEventListener('change', async () => {
        try {
          await withProof((proof) => api('/competency/types', { method: 'POST', body: { key: x.key, name: x.name, parts: x.parts, pass: x.pass, certificate: x.certificate, active: active.checked, version: x.version, ...proof } }));
          toast(t('competency.typeSaved'));
          await load();
        } catch (err) {
          if (err && err.code !== 'cancelled') toast(errorText(err), { tone: 'error' });
          active.checked = !active.checked;
        }
      });
      const rule = x.pass.mode === 'each' ? t('competency.passEach') : t(`competency.pass.${x.pass.mode}`, { total: x.pass.total });
      return h('tr', {}, h('td', {}, x.key), h('td', {}, pick(x.name)), h('td', {}, x.parts.map((p) => `${pick(p.name)} (${p.max})`).join(', ')), h('td', {}, rule),
        h('td', {}, x.certificate ? t('standing.yes') : t('standing.no')), h('td', { class: 'gd-center' }, active));
    });
    root.replaceChildren(h('p', { class: 'gd-note' }, t('competency.typesIntro')),
      table([t('competency.col.key'), t('competency.type'), t('competency.col.parts'), t('competency.col.pass'), t('competency.col.certificate'), t('competency.active')], rows));
  };
  return load;
}
