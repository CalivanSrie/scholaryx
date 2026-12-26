import { api, uploadFile } from '../core/api.js';
import { h, redraw } from '../core/dom.js';
import { t, pick, formatDate } from '../core/i18n.js';
import { UPLOAD_RULES } from '../core/upload-rules.js';
import { confirmBox } from '../components/confirm.js';
import { applyError, statusText, when, panel, warn, hint, sizeText } from './apply-common.js';

const THAI_PARTS = ['current.number', 'current.building', 'current.moo', 'current.soi', 'current.road', 'current.province', 'current.district', 'current.subdistrict'];
const ABROAD_PARTS = ['current.line1', 'current.line2', 'current.city', 'current.region'];
const PLACES = ['current.province', 'current.district', 'current.subdistrict'];
const geoCache = new Map();

function geoList(path) {
  if (!geoCache.has(path)) {
    geoCache.set(path, api(`/apply/geo/th${path}`, { redirectOn401: false }).then((r) => r.items).catch((err) => {
      geoCache.delete(path);
      throw err;
    }));
  }
  return geoCache.get(path);
}

const ERROR_ID = 'ap-form-error';

const idOf = (key) => `ap-f-${key.replace(/\./g, '-')}`;

function fillSelect(sel, items, current, label = (x) => pick(x.name || x)) {
  sel.replaceChildren(h('option', { value: '' }, t('apply.choose')), ...items.map((x) => h('option', { value: String(x.id !== undefined ? x.id : x.key) }, label(x))));
  sel.value = items.some((x) => String(x.id !== undefined ? x.id : x.key) === String(current ?? '')) ? String(current) : '';
}

function detailsPart(data, locked, email = '') {
  const values = { ...data.details };
  if (!locked && !values['email.personal'] && email) values['email.personal'] = email;
  const inputs = new Map();
  const rows = new Map();
  const byKey = new Map(data.form.fields.map((f) => [f.key, f]));

  const label = (f) => `${pick(f.name)}${f.needed ? ` ${t('apply.requiredMark')}` : ''}`;
  const wrap = (f, input) => {
    const row = h('div', { class: 'field' }, h('label', { class: 'field__label', for: idOf(f.key) }, label(f)), input);
    rows.set(f.key, row);
    return row;
  };

  function control(f) {
    const v = values[f.key];
    if (f.type === 'text2') {
      const th = h('input', { type: 'text', id: idOf(f.key), class: 'field__input', maxlength: String(f.max || 200), lang: 'th', placeholder: t('apply.inThai') });
      const en = h('input', { type: 'text', class: 'field__input', maxlength: String(f.max || 200), lang: 'en', placeholder: t('apply.inEnglish'), 'aria-label': `${pick(f.name)} (${t('apply.inEnglish')})` });
      th.value = (v && v.th) || '';
      en.value = (v && v.en) || '';
      inputs.set(f.key, { read: () => (th.value.trim() || en.value.trim() ? { th: th.value, en: en.value } : null), els: [th, en] });
      return h('div', { class: 'ap-pair' }, th, en);
    }
    if (f.type.startsWith('select:')) {
      const sel = h('select', { id: idOf(f.key), class: 'field__input', ...(f.fill ? { autocomplete: f.fill } : {}) });
      fillSelect(sel, data.form.lists[f.type.slice(7)] || [], v);
      inputs.set(f.key, { read: () => sel.value || null, els: [sel] });
      return sel;
    }
    if (PLACES.includes(f.key)) {
      const sel = h('select', { id: idOf(f.key), class: 'field__input', disabled: true });
      inputs.set(f.key, { read: () => (sel.value ? Number(sel.value) : null), els: [sel] });
      return sel;
    }
    const type = f.type === 'date' ? 'date' : f.type === 'phone' ? 'tel' : f.type === 'email' ? 'email' : 'text';
    const input = h('input', { type, id: idOf(f.key), class: 'field__input', ...(f.max ? { maxlength: String(f.max) } : {}),
      ...(f.fill ? { autocomplete: f.fill } : {}),
      ...(f.type === 'phone' ? { autocomplete: 'tel', inputmode: 'tel' } : {}), ...(f.type === 'postcode' ? { inputmode: 'numeric', maxlength: '16', autocomplete: 'postal-code' } : {}) });
    input.value = v == null ? '' : String(v);
    inputs.set(f.key, { read: () => input.value.trim() || null, els: [input] });
    return input;
  }

  const groups = [
    ['apply.groupPersonal', ['name.th', 'name.en', 'birth.date', 'nationality', 'mobile', 'email.personal']],
    ['apply.groupAddress', ['current.country', ...THAI_PARTS, ...ABROAD_PARTS, 'current.postcode']],
    ['apply.groupEducation', ['previous.qualification', 'previous.institution']],
  ];
  const box = h('div', { class: 'ap-details' }, groups.map(([title, keys]) => h('fieldset', { class: 'ap-group' },
    h('legend', { class: 'ap-sub' }, t(title)),
    keys.includes('name.th') ? h('p', { class: 'ap-hint' }, `${t('apply.nameEither')} ${t('apply.requiredMark')}`) : null,
    keys.filter((k) => byKey.has(k)).map((k) => wrap(byKey.get(k), control(byKey.get(k)))))));

  const country = inputs.get('current.country').els[0];
  const [province, district, subdistrict] = PLACES.map((k) => inputs.get(k).els[0]);
  const postcode = inputs.get('current.postcode').els[0];
  let subs = [];
  const thai = () => country.value === 'TH' || country.value === '';
  const layout = () => {
    for (const k of THAI_PARTS) rows.get(k).hidden = !thai();
    for (const k of ABROAD_PARTS) rows.get(k).hidden = thai();
  };
  const loadDistricts = async (current) => {
    const want = province.value;
    const items = want ? await geoList(`/provinces/${want}/districts`).catch(() => []) : [];
    if (want !== province.value) return;
    fillSelect(district, items, current);
    district.disabled = locked || !items.length;
  };
  const loadSubs = async (current) => {
    const want = district.value;
    const items = want ? await geoList(`/districts/${want}/subdistricts`).catch(() => []) : [];
    if (want !== district.value) return;
    subs = items;
    fillSelect(subdistrict, subs, current);
    subdistrict.disabled = locked || !subs.length;
  };
  const ready = (async () => {
    layout();
    fillSelect(province, await geoList('/provinces'), values['current.province']);
    province.disabled = locked;
    await loadDistricts(values['current.district']);
    await loadSubs(values['current.subdistrict']);
  })().catch(() => null);
  country.addEventListener('change', layout);
  province.addEventListener('change', async () => {
    await loadDistricts('');
    await loadSubs('');
  });
  district.addEventListener('change', () => loadSubs(''));
  subdistrict.addEventListener('change', () => {
    const hit = subs.find((s) => String(s.id) === subdistrict.value);
    if (hit && hit.postcodes && hit.postcodes.length) postcode.value = hit.postcodes[0];
  });
  if (locked) for (const { els } of inputs.values()) for (const el of els) el.disabled = true;

  function read() {
    const out = {};
    for (const [key, { read: get }] of inputs) out[key] = get();
    const hide = thai() ? ABROAD_PARTS : THAI_PARTS;
    for (const k of hide) out[k] = null;
    return out;
  }
  function mark(fields) {
    for (const { els } of inputs.values()) {
      for (const el of els) {
        el.removeAttribute('aria-invalid');
        el.removeAttribute('aria-describedby');
      }
    }
    const names = [];
    for (const key of Object.keys(fields || {})) {
      const either = key === 'name.en' && fields[key] === 'required';
      for (const k of either ? ['name.th', 'name.en'] : [key]) {
        for (const el of (inputs.get(k) || { els: [] }).els) {
          el.setAttribute('aria-invalid', 'true');
          el.setAttribute('aria-describedby', ERROR_ID);
        }
      }
      if (byKey.has(key)) names.push(either ? t('apply.nameEither') : pick(byKey.get(key).name));
    }
    return names;
  }
  return { node: box, read, mark, ready };
}

function choicesPart(data, locked) {
  const programmes = (data.round && data.round.programmes) || [];
  const max = Math.max(1, Math.min(5, data.form.maxChoices || 1, programmes.length || 1));
  const current = data.application.programmeIds;
  const name = (p) => pick(p.name) || p.code || t('apply.programme');
  const sels = Array.from({ length: max }, (_, i) => {
    const sel = h('select', { id: `ap-choice-${i}`, class: 'field__input', disabled: locked });
    fillSelect(sel, programmes, current[i] || '', name);
    return sel;
  });
  const node = h('div', { class: 'ap-choices' }, sels.map((sel, i) => h('div', { class: 'field' },
    h('label', { class: 'field__label', for: sel.id }, max === 1 ? t('apply.programme') : t('apply.choiceN', { n: i + 1 })), sel)));
  const read = () => {
    const out = [];
    for (const sel of sels) if (sel.value && !out.includes(sel.value)) out.push(sel.value);
    return out;
  };
  const chosen = () => read().map((id) => name(programmes.find((p) => p.id === id) || {}));
  return { node, read, chosen };
}

function documentsPart(data, { editable, onChange, onError }) {
  const docs = (data.round && data.round.documents) || [];
  const have = new Map(data.files.map((f) => [f.docKey, f]));
  const rule = UPLOAD_RULES.student;
  const list = h('ul', { class: 'ap-docs' });
  const row = (d, got) => {
    const state = got ? t('apply.uploaded', { size: sizeText(got.size), date: formatDate(got.at, { withTime: true }) }) : t('apply.notUploaded');
    const pickFile = h('input', { type: 'file', accept: rule.accept, class: 'ap-file', id: `ap-doc-${d.key}`, dataset: { focus: `ap-doc-${d.key}` } });
    const btn = h('label', { class: 'btn btn--outline btn--sm', for: pickFile.id }, got ? t('apply.replaceFile') : t('apply.chooseFile'));
    const line = h('li', { class: 'ap-doc' },
      h('span', { class: 'ap-strong' }, pick(d.name) || d.key, d.required ? ` ${t('apply.requiredMark')}` : ''),
      h('span', { class: got ? 'ap-meta ap-ok' : 'ap-meta' }, state),
      editable ? h('span', { class: 'ap-actions' }, pickFile, btn) : null);
    pickFile.addEventListener('change', async () => {
      const file = pickFile.files && pickFile.files[0];
      if (!file) return;
      btn.setAttribute('aria-busy', 'true');
      try {
        const out = await uploadFile(`/apply/applications/${data.application.id}/files?doc=${encodeURIComponent(d.key)}`, file, 'student');
        redraw(list, () => line.replaceWith(row(d, out.file)));
        onChange();
      } catch (err) {
        onError(err);
        btn.removeAttribute('aria-busy');
        pickFile.value = '';
      }
    });
    return line;
  };
  list.append(...docs.map((d) => row(d, have.get(d.key))));
  return list;
}

export function renderForm(data, { reload, email = '' }) {
  const a = data.application;
  const round = data.round || {};
  const draft = a.status === 'draft';
  const editable = draft && Boolean(round.open);
  const error = warn('');
  error.id = ERROR_ID;
  error.hidden = true;
  const fail = (err, extra = '') => {
    error.textContent = extra ? `${applyError(err)} ${extra}` : applyError(err);
    error.hidden = false;
    error.scrollIntoView({ block: 'nearest' });
  };

  const head = panel(
    h('dl', { class: 'ap-facts' },
      h('dt', {}, t('apply.statusLabel')), h('dd', {}, h('span', { class: 'ap-chip' }, statusText(a.status))),
      a.number ? [h('dt', {}, t('apply.numberLabel')), h('dd', { class: 'ap-strong' }, a.number)] : null,
      round.closesAt ? [h('dt', {}, t('apply.closesLabel')), h('dd', {}, when(round.closesAt))] : null),
    draft && !round.open ? hint(t('apply.roundClosed')) : null,
    !draft && a.status !== 'withdrawn' ? hint(t('apply.sentLead')) : null);

  const lockDetails = !editable || data.detailsLocked;
  const details = detailsPart(data, lockDetails, email);
  const choices = choicesPart(data, !editable);
  const parts = [head,
    panel(h('h2', { class: 'ap-sub' }, t('apply.detailsTitle')), data.detailsLocked && editable ? hint(t('apply.detailsLocked')) : hint(t('apply.detailsLead')), details.node),
    panel(h('h2', { class: 'ap-sub' }, t('apply.choicesTitle')), choices.node),
    panel(h('h2', { class: 'ap-sub' }, t('apply.documents')), hint(t('apply.documentsLead')),
      documentsPart(data, { editable, onChange: () => { error.hidden = true; }, onError: (err) => fail(err) }))];

  const payload = () => ({ version: a.version, programmeIds: choices.read(), ...(lockDetails ? {} : { details: details.read() }) });
  const save = async () => {
    try {
      const out = await api(`/apply/applications/${a.id}`, { method: 'POST', redirectOn401: false, body: payload() });
      Object.assign(a, out.application);
      return out;
    } catch (err) {
      const names = err && err.data && err.data.fields ? details.mark(err.data.fields) : [];
      fail(err, names.length ? t('apply.checkFields', { fields: names.join(', ') }) : '');
      return null;
    }
  };

  const actions = h('div', { class: 'ap-actions' });
  if (editable) {
    const notice = round.privacyNotice && pick(round.privacyNotice);
    const consent = h('input', { type: 'checkbox', id: 'ap-consent' });
    const saveBtn = h('button', { type: 'button', class: 'btn btn--outline' }, t('apply.save'));
    const sendBtn = h('button', { type: 'button', class: 'btn btn--primary' }, t('apply.send'));
    saveBtn.addEventListener('click', async () => {
      error.hidden = true;
      saveBtn.setAttribute('aria-busy', 'true');
      const out = await save();
      saveBtn.removeAttribute('aria-busy');
      if (out) await reload();
    });
    sendBtn.addEventListener('click', async () => {
      error.hidden = true;
      if (!consent.checked) {
        fail({ code: 'consent_needed' });
        return;
      }
      const picked = choices.chosen();
      if (picked.length && !(await confirmBox(t('apply.sendAsk', { programmes: picked.join(' · ') }), { title: t('apply.send'), confirmLabel: t('apply.send') }))) return;
      sendBtn.setAttribute('aria-busy', 'true');
      const saved = await save();
      if (!saved) {
        sendBtn.removeAttribute('aria-busy');
        return;
      }
      try {
        await api(`/apply/applications/${a.id}/send`, { method: 'POST', redirectOn401: false, body: { version: saved.application.version, consent: true } });
        await reload();
      } catch (err) {
        let extra = '';
        if (err && err.data && err.data.fields) extra = t('apply.checkFields', { fields: details.mark(err.data.fields).join(', ') });
        if (err && err.data && err.data.detail && Array.isArray(err.data.detail.documents)) {
          const names = (round.documents || []).filter((d) => err.data.detail.documents.includes(d.key)).map((d) => pick(d.name) || d.key);
          extra = names.join(', ');
        }
        fail(err, extra);
        sendBtn.removeAttribute('aria-busy');
      }
    });
    parts.push(panel(h('h2', { class: 'ap-sub' }, t('apply.consentTitle')),
      notice ? h('p', { class: 'ap-notice' }, notice) : hint(t('apply.consentLead')),
      h('div', { class: 'field field--check' }, h('label', { class: 'check', for: 'ap-consent' }, consent, h('span', {}, t('apply.consent'))))));
    actions.append(saveBtn, sendBtn);
  }
  if (['draft', 'sent', 'reviewing'].includes(a.status)) {
    const out = h('button', { type: 'button', class: 'btn btn--danger-soft' }, t('apply.withdraw'));
    const sure = h('button', { type: 'button', class: 'btn btn--danger', hidden: true }, t('apply.withdrawSure'));
    out.addEventListener('click', () => {
      out.hidden = true;
      sure.hidden = false;
      sure.focus();
    });
    sure.addEventListener('click', async () => {
      sure.setAttribute('aria-busy', 'true');
      try {
        await api(`/apply/applications/${a.id}/withdraw`, { method: 'POST', redirectOn401: false, body: { version: a.version } });
        await reload();
      } catch (err) {
        fail(err);
        sure.removeAttribute('aria-busy');
      }
    });
    actions.append(out, sure);
  }
  parts.push(panel(error, actions, h('a', { href: '/apply/me' }, t('apply.myApplications'))));
  return h('div', { class: 'ap-stack' }, parts);
}
