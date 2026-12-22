import { h } from '../../core/dom.js';
import { t, pick, getLang } from '../../core/i18n.js';
import { createThaiAddress } from '../thai-address.js';
import { isObj, eraOf, listNameOf, geoItems, dateIso } from './format.js';
import { normalPhone, splitPhone, phoneProblem, unknownChoice, yearToShown, yearFromShown } from './logic.js';

let seq = 0;
const nextId = () => `rf${++seq}`;

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const orNull = (s) => {
  const v = squash(s);
  return v === '' ? null : v;
};

const BLOCK = ['country', 'line1', 'line2', 'city', 'region', 'province', 'district', 'subdistrict', 'postcode'];
const CODES = new Set(['invalid', 'too_long', 'required', 'not_allowed', 'mixed_abroad', 'not_in_province', 'not_in_district', 'bad_date', 'consent_required']);

export const isAddressBlock = (fields) => fields.some((f) => f.type === 'district');
export const addressFields = (fields) => fields.filter((f) => BLOCK.includes(f.key.slice(f.key.lastIndexOf('.') + 1)));

const fillOf = (ctx, token) => (ctx && ctx.own && token) || 'off';

const tag = (text, cls) => h('span', { class: `status-tag rec-tag${cls ? ` rec-tag--${cls}` : ''}` }, text);

function frame(f, ctx, control, { composite = false, id }) {
  const tags = [
    f.sensitive || f.income ? tag(t('recpage.sensitiveTag'), 'warn') : null,
    ctx.own && f.edit === 'D' ? tag(t('recpage.needsEvidence')) : null,
  ].filter(Boolean);
  const error = h('p', { class: 'field__error', id: `${id}-err`, hidden: true });
  const name = pick(f.name);
  const head = composite
    ? h('legend', { class: 'field__label rec-label' }, name, tags)
    : h('label', { class: 'field__label rec-label', for: id }, name, tags);
  const el = composite
    ? h('fieldset', { class: 'rec-field rec-field--group' }, head, control, error)
    : h('div', { class: 'rec-field' }, head, control, error);
  return { el, error };
}

function showError(box, controls, code) {
  box.textContent = code ? t(`recpage.fieldError.${CODES.has(code) ? code : 'invalid'}`) : '';
  box.hidden = !code;
  for (const c of controls) {
    if (code) c.setAttribute('aria-invalid', 'true');
    else c.removeAttribute('aria-invalid');
  }
}

function textInput(f, ctx) {
  const id = nextId();
  const long = (f.max || 0) > 200;
  const control = h(long ? 'textarea' : 'input', {
    class: `field__input${long ? ' field__input--area' : ''}`, id, maxlength: f.max || 200, 'aria-describedby': `${id}-err`, autocomplete: fillOf(ctx, f.fill),
    ...(long ? { rows: 3 } : { type: 'text' }),
  });
  const { el, error } = frame(f, ctx, control, { id });
  return {
    keys: [f.key], el, focus: () => control.focus(),
    get: () => ({ [f.key]: orNull(control.value) }),
    set: (v) => { control.value = v[f.key] === null || v[f.key] === undefined ? '' : String(v[f.key]); },
    validate: () => '',
    fail: (code) => showError(error, [control], code),
  };
}

function bilingualInput(f, ctx) {
  const id = nextId();
  const part = (code) => {
    const input = h('input', { class: 'field__input', type: 'text', id: `${id}-${code}`, maxlength: f.max || 200, autocomplete: 'off', 'aria-describedby': `${id}-err` });
    return { input, row: h('div', { class: 'rec-pair__item' }, h('label', { class: 'rec-pair__label', for: `${id}-${code}` }, t(`recpage.lang.${code}`)), input) };
  };
  const th = part('th');
  const en = part('en');
  const { el, error } = frame(f, ctx, h('div', { class: 'rec-pair' }, th.row, en.row), { id, composite: true });
  return {
    keys: [f.key], el, focus: () => th.input.focus(),
    get: () => {
      const value = { th: squash(th.input.value), en: squash(en.input.value) };
      return { [f.key]: value.th || value.en ? value : null };
    },
    set: (v) => {
      const value = isObj(v[f.key]) ? v[f.key] : {};
      th.input.value = value.th || '';
      en.input.value = value.en || '';
    },
    validate: () => '',
    fail: (code) => showError(error, [th.input, en.input], code),
  };
}

const monthName = (m) => new Intl.DateTimeFormat(getLang() === 'th' ? 'th-TH' : 'en-GB', { month: 'long' }).format(new Date(2000, m - 1, 1));

function dateInput(f, ctx) {
  const id = nextId();
  const era = eraOf();
  const birth = f.fill === 'bday' && era === 'CE';
  const day = h('input', { class: 'field__input', type: 'text', inputmode: 'numeric', id: `${id}-d`, maxlength: 2, autocomplete: fillOf(ctx, birth && 'bday-day'), 'aria-describedby': `${id}-err` });
  const month = h('select', { class: 'field__input', id: `${id}-m`, autocomplete: fillOf(ctx, birth && 'bday-month'), 'aria-describedby': `${id}-err` },
    h('option', { value: '' }, t('recpage.month')),
    Array.from({ length: 12 }, (_, i) => h('option', { value: String(i + 1) }, monthName(i + 1))));
  const year = h('input', { class: 'field__input', type: 'text', inputmode: 'numeric', id: `${id}-y`, maxlength: 4, autocomplete: fillOf(ctx, birth && 'bday-year'), 'aria-describedby': `${id}-err` });
  const part = (label, control, cls) => h('div', { class: `rec-date__item ${cls}` }, h('label', { class: 'rec-pair__label', for: control.id }, label), control);
  const control = h('div', { class: 'rec-date' },
    part(t('recpage.day'), day, 'rec-date__item--day'),
    part(t('recpage.month'), month, 'rec-date__item--month'),
    part(t(era === 'BE' ? 'recpage.yearBe' : 'recpage.yearCe'), year, 'rec-date__item--year'));
  const { el, error } = frame(f, ctx, control, { id, composite: true });
  const iso = () => {
    const d = day.value.trim();
    const m = month.value;
    const y = year.value.trim();
    if (!d && !m && !y) return { value: null };
    if (!/^\d{1,2}$/.test(d) || !m || !/^\d{4}$/.test(y)) return { bad: true };
    const real = Number(y) - (era === 'BE' ? 543 : 0);
    const text = dateIso(real, Number(m), Number(d));
    const check = new Date(`${text}T00:00:00Z`);
    if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== text || real < 1900) return { bad: true };
    return { value: text };
  };
  return {
    keys: [f.key], el, focus: () => day.focus(),
    get: () => {
      const r = iso();
      return { [f.key]: r.bad ? '' : r.value };
    },
    set: (v) => {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v[f.key] || '');
      day.value = m ? String(Number(m[3])) : '';
      month.value = m ? String(Number(m[2])) : '';
      year.value = m ? String(Number(m[1]) + (era === 'BE' ? 543 : 0)) : '';
    },
    validate: () => (iso().bad ? 'bad_date' : ''),
    fail: (code) => showError(error, [day, month, year], code),
  };
}

function selectInput(f, ctx) {
  const id = nextId();
  const name = listNameOf(f);
  const list = ctx.lists[name] || [];
  const withOther = ctx.otherAllowed.includes(name);
  const select = h('select', { class: 'field__input', id, 'aria-describedby': `${id}-err` },
    h('option', { value: '' }, t('recpage.notStated')),
    list.map((x) => h('option', { value: x.key }, pick(x.name))),
    withOther ? h('option', { value: '__other' }, t('recpage.otherType')) : null);
  const other = h('input', { class: 'field__input rec-other', type: 'text', maxlength: 120, hidden: true, autocomplete: 'off', 'aria-label': t('recpage.otherLabel', { name: pick(f.name) }) });
  const kept = h('option', { value: '__kept', hidden: true });
  select.append(kept);
  const retired = (ctx.retired && ctx.retired[name]) || [];
  const sync = () => { other.hidden = select.value !== '__other'; };
  select.addEventListener('change', () => {
    sync();
    if (!other.hidden) other.focus();
  });
  const { el, error } = frame(f, ctx, h('div', { class: 'rec-select' }, select, other), { id });
  return {
    keys: [f.key], el, focus: () => select.focus(),
    get: () => {
      if (select.value === '__other') return { [f.key]: orNull(other.value) ? { other: squash(other.value) } : null };
      return { [f.key]: select.value || null };
    },
    set: (v) => {
      const value = v[f.key];
      if (isObj(value) && value.other !== undefined) {
        select.value = '__other';
        other.value = value.other;
      } else {
        const gone = unknownChoice(list, value);
        if (gone) {
          const known = retired.find((x) => x.key === gone);
          kept.value = gone;
          kept.textContent = known ? pick(known.name) : gone;
          kept.hidden = false;
          select.value = gone;
        } else {
          kept.hidden = true;
          select.value = list.some((x) => x.key === value) ? value : '';
        }
        other.value = '';
      }
      sync();
    },
    validate: () => (select.value === '__other' && !orNull(other.value) ? 'required' : ''),
    fail: (code) => showError(error, [select, other], code),
  };
}

function phoneInput(f, ctx) {
  const id = nextId();
  const countries = ctx.phones || [];
  const first = ctx.defaultCountry && countries.some((c) => c.key === ctx.defaultCountry) ? ctx.defaultCountry : (countries[0] || { key: 'TH' }).key;
  const dialOf = (iso) => (countries.find((c) => c.key === iso) || { dial: '66' }).dial;
  const country = h('select', { class: 'field__input rec-phone__country', id: `${id}-c`, 'aria-label': t('recpage.phoneCountry') },
    countries.map((c) => h('option', { value: c.key }, `+${c.dial} ${pick(c.name)}`)));
  const control = h('input', { class: 'field__input rec-phone__number', type: 'tel', id, inputmode: 'tel', autocomplete: fillOf(ctx, f.fill && `${f.fill}-national`), maxlength: 40, 'aria-describedby': `${id}-err` });
  country.value = first;
  const { el, error } = frame(f, ctx, h('div', { class: 'rec-phone' }, country, control), { id });
  const current = () => normalPhone(control.value, dialOf(country.value));
  return {
    keys: [f.key], el, focus: () => control.focus(),
    get: () => ({ [f.key]: current() }),
    set: (v) => {
      const value = v[f.key];
      if (value === null || value === undefined || value === '') {
        control.value = '';
        country.value = first;
        return;
      }
      const parts = splitPhone(value, countries);
      country.value = parts.iso || first;
      control.value = parts.iso === 'TH' ? `0${parts.national}` : parts.national;
    },
    validate: () => phoneProblem(current(), countries),
    fail: (code) => showError(error, [country, control], code),
  };
}

const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;

function emailInput(f, ctx) {
  const id = nextId();
  const control = h('input', { class: 'field__input', type: 'email', id, autocomplete: fillOf(ctx, f.fill), maxlength: 254, 'aria-describedby': `${id}-err` });
  const { el, error } = frame(f, ctx, control, { id });
  return {
    keys: [f.key], el, focus: () => control.focus(),
    get: () => {
      const v = orNull(control.value);
      return { [f.key]: v ? v.toLowerCase() : null };
    },
    set: (v) => { control.value = v[f.key] || ''; },
    validate: () => (orNull(control.value) && !EMAIL.test(squash(control.value)) ? 'invalid' : ''),
    fail: (code) => showError(error, [control], code),
  };
}

function numberInput(f, ctx) {
  const id = nextId();
  const era = ctx.yearEra || 'CE';
  const control = h('input', { class: 'field__input', type: 'text', inputmode: 'numeric', id, autocomplete: 'off', maxlength: 4, 'aria-describedby': `${id}-err` });
  const { el, error } = frame(f, ctx, control, { id });
  const read = () => {
    const text = control.value.trim();
    if (f.year) return yearFromShown(text, era);
    return /^\d{1,4}$/.test(text) ? Number(text) : null;
  };
  return {
    keys: [f.key], el, focus: () => control.focus(),
    get: () => ({ [f.key]: read() }),
    set: (v) => {
      const value = v[f.key];
      control.value = value === null || value === undefined ? '' : f.year ? yearToShown(value, era) : String(value);
    },
    validate: () => (control.value.trim() && read() === null ? 'invalid' : ''),
    fail: (code) => showError(error, [control], code),
  };
}

function provinceInput(f, ctx) {
  const id = nextId();
  const select = h('select', { class: 'field__input', id, 'aria-describedby': `${id}-err` }, h('option', { value: '' }, t('recpage.notStated')));
  const typed = h('input', { class: 'field__input rec-other', type: 'text', maxlength: 120, hidden: true, autocomplete: 'off', 'aria-label': t('geo.typeIt') });
  let wanted = null;
  const apply = (value) => {
    if (isObj(value) && value.abroad) {
      select.value = '__abroad';
      typed.value = value.typed || '';
    } else {
      select.value = value ? String(value) : '';
      typed.value = '';
    }
    typed.hidden = select.value !== '__abroad';
  };
  const ready = geoItems('/geo/th/provinces').then((items) => {
    select.append(...items.map((x) => h('option', { value: String(x.id) }, pick(x))), h('option', { value: '__abroad' }, t('recpage.abroad')));
    apply(wanted);
  });
  select.addEventListener('change', () => {
    typed.hidden = select.value !== '__abroad';
    if (!typed.hidden) typed.focus();
  });
  const { el, error } = frame(f, ctx, h('div', { class: 'rec-select' }, select, typed), { id });
  return {
    keys: [f.key], el, ready, focus: () => select.focus(),
    get: () => {
      if (select.value === '__abroad') return { [f.key]: orNull(typed.value) ? { abroad: true, typed: squash(typed.value) } : null };
      return { [f.key]: select.value ? Number(select.value) : null };
    },
    set: (v) => {
      wanted = v[f.key];
      if (select.options.length > 1) apply(wanted);
    },
    validate: () => (select.value === '__abroad' && !orNull(typed.value) ? 'required' : ''),
    fail: (code) => showError(error, [select, typed], code),
  };
}

const suffixOf = (key) => key.slice(key.lastIndexOf('.') + 1);
const INTL = ['line1', 'line2', 'city', 'region'];
const POSTCODE_FREE = /^[A-Za-z0-9](?:[A-Za-z0-9 -]{0,14}[A-Za-z0-9])?$/;

export function createAddressInput(fields, ctx) {
  const id = nextId();
  const byName = Object.fromEntries(fields.map((f) => [suffixOf(f.key), f]));
  const keyOf = Object.fromEntries(Object.entries(byName).map(([name, f]) => [name, f.key]));
  const countries = (ctx.lists && ctx.lists.country) || [];
  const home = ctx.defaultCountry || 'TH';
  const listeners = [];
  const country = h('select', { class: 'field__input', id: `${id}-country`, autocomplete: fillOf(ctx, byName.country && byName.country.fill), 'aria-describedby': `${id}-err` },
    h('option', { value: '' }, t('recpage.notStated')),
    countries.map((c) => h('option', { value: c.key }, pick(c.name))));
  const picker = createThaiAddress({ id, abroadOption: false });
  const text = (name) => h('input', { class: 'field__input', id: `${id}-${name}`, type: 'text', maxlength: 120, autocomplete: fillOf(ctx, byName[name] && byName[name].fill) });
  const intl = Object.fromEntries(INTL.filter((name) => byName[name]).map((name) => [name, text(name)]));
  const intlPostcode = h('input', { class: 'field__input', id: `${id}-intl-postcode`, type: 'text', maxlength: 16, autocomplete: fillOf(ctx, byName.postcode && byName.postcode.fill) });
  const row = (name, control) => h('div', { class: 'field' }, h('label', { class: 'field__label', for: control.id }, pick(byName[name].name)), control);
  const intlPart = h('div', { class: 'rec-intl' },
    INTL.filter((name) => byName[name]).map((name) => row(name, intl[name])),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: intlPostcode.id }, t('geo.postcode')), intlPostcode));
  const error = h('p', { class: 'field__error', id: `${id}-err`, hidden: true });
  const el = h('fieldset', { class: 'rec-field rec-field--group rec-field--wide' },
    h('legend', { class: 'field__label rec-label' }, t('recpage.addressArea'), ctx.own && fields[0].edit === 'D' ? tag(t('recpage.needsEvidence')) : null),
    h('div', { class: 'field' }, h('label', { class: 'field__label', for: country.id }, pick(byName.country.name)), country),
    picker.el, intlPart, error);
  const isThai = () => country.value === 'TH';
  const show = (byUser = false) => {
    picker.el.hidden = !isThai();
    intlPart.hidden = isThai();
    for (const fn of listeners) fn(isThai(), byUser);
  };
  country.addEventListener('change', () => show(true));
  const put = (out, name, value) => { if (keyOf[name]) out[keyOf[name]] = value; };
  return {
    keys: fields.map((f) => f.key), el, ready: picker.ready, focus: () => country.focus(),
    onMode: (fn) => { listeners.push(fn); },
    get: () => {
      const out = {};
      for (const name of ['province', 'district', 'subdistrict', 'postcode', 'country', ...INTL]) put(out, name, null);
      put(out, 'country', country.value || null);
      if (isThai()) {
        const p = picker.get();
        put(out, 'province', p.provinceId);
        put(out, 'district', p.districtId);
        put(out, 'subdistrict', p.subdistrictId);
        put(out, 'postcode', p.postcode || null);
        return out;
      }
      for (const name of INTL) put(out, name, intl[name] ? orNull(intl[name].value) : null);
      put(out, 'postcode', orNull(intlPostcode.value));
      return out;
    },
    set: async (v) => {
      const place = v[keyOf.province];
      const legacy = isObj(place) && place.abroad;
      country.value = v[keyOf.country] || (legacy ? '' : home);
      if (!countries.some((c) => c.key === country.value)) country.value = legacy ? '' : home;
      await picker.set(isThai() ? { provinceId: place || '', districtId: v[keyOf.district] || '', subdistrictId: v[keyOf.subdistrict] || '', postcode: v[keyOf.postcode] || '' } : {});
      for (const name of INTL) if (intl[name]) intl[name].value = v[keyOf[name]] || (legacy && name === 'line1' ? place.typed || '' : '');
      intlPostcode.value = isThai() ? '' : v[keyOf.postcode] || '';
      show();
    },
    validate: () => {
      if (!country.value) return 'required';
      if (isThai()) {
        const p = picker.get();
        return p.postcode && !/^\d{5}$/.test(p.postcode) ? 'invalid' : '';
      }
      const code = orNull(intlPostcode.value);
      return code && !POSTCODE_FREE.test(code) ? 'invalid' : '';
    },
    fail: (code) => showError(error, [country], code),
  };
}

function curriculumInput(f, ctx) {
  if (!ctx.curricula) return null;
  const id = nextId();
  const select = h('select', { class: 'field__input', id, 'aria-describedby': `${id}-err` },
    h('option', { value: '' }, t('recpage.notStated')),
    ctx.curricula.map((c) => h('option', { value: c.id }, pick(c.name))));
  const { el, error } = frame(f, ctx, select, { id });
  return {
    keys: [f.key], el, focus: () => select.focus(),
    get: () => ({ [f.key]: select.value || null }),
    set: (v) => { select.value = ctx.curricula.some((c) => c.id === v[f.key]) ? v[f.key] : ''; },
    validate: () => '',
    fail: (code) => showError(error, [select], code),
  };
}

const BUILDERS = {
  curriculum: curriculumInput,
  text: textInput, text2: bilingualInput, date: dateInput, phone: phoneInput, email: emailInput, number: numberInput, province: provinceInput, yesno: selectInput,
};

export function createInput(f, ctx) {
  if (f.type.startsWith('select:')) return selectInput(f, ctx);
  const build = BUILDERS[f.type];
  return build ? build(f, ctx) : null;
}
