import { h } from '../core/dom.js';
import { api } from '../core/api.js';
import { t, pick } from '../core/i18n.js';

const listCache = new Map();

async function load(path) {
  if (!listCache.has(path)) {
    listCache.set(path, api(path).then((r) => r.items).catch((err) => {
      listCache.delete(path);
      throw err;
    }));
  }
  return listCache.get(path);
}

export function createThaiAddress({ value = {}, id = 'addr', onChange = () => {}, abroadOption = true } = {}) {
  const state = {
    abroad: abroadOption && Boolean(value.abroad),
    typed: value.typed || '',
    provinceId: value.provinceId || '',
    districtId: value.districtId || '',
    subdistrictId: value.subdistrictId || '',
    postcode: value.postcode || '',
  };
  let subdistricts = [];

  const select = (key) => h('select', { class: 'field__input', id: `${id}-${key}` });
  const province = select('province');
  const district = select('district');
  const subdistrict = select('subdistrict');
  const postcode = h('input', { class: 'field__input', id: `${id}-postcode`, inputmode: 'numeric', maxlength: '5', autocomplete: 'postal-code' });
  const typed = h('input', { class: 'field__input', id: `${id}-typed`, type: 'text', maxlength: '200' });
  const abroad = h('input', { type: 'checkbox', id: `${id}-abroad` });

  const field = (key, label, input) => h('div', { class: 'field' }, h('label', { class: 'field__label', for: `${id}-${key}` }, label), input);
  const thaiPart = h('div', {},
    field('province', t('geo.province'), province),
    field('district', t('geo.district'), district),
    field('subdistrict', t('geo.subdistrict'), subdistrict),
    field('postcode', t('geo.postcode'), postcode));
  const typedPart = field('typed', t('geo.typeIt'), typed);
  const el = h('div', { class: 'thai-address' },
    thaiPart,
    abroadOption ? typedPart : null,
    abroadOption ? h('div', { class: 'field field--check' }, h('label', { class: 'check', for: `${id}-abroad` }, abroad, h('span', {}, t('geo.other')))) : null);

  const fill = (sel, items, current) => {
    sel.replaceChildren(h('option', { value: '' }, t('geo.choose')), ...items.map((x) => h('option', { value: String(x.id) }, pick(x))));
    sel.value = items.some((x) => String(x.id) === String(current)) ? String(current) : '';
    sel.disabled = items.length === 0;
    return sel.value;
  };

  const emit = () => onChange(get());

  async function loadDistricts() {
    const want = state.provinceId;
    const items = want ? await load(`/geo/th/provinces/${want}/districts`).catch(() => []) : [];
    if (want !== state.provinceId) return;
    state.districtId = fill(district, items, state.districtId);
  }

  async function loadSubdistricts() {
    const want = state.districtId;
    const items = want ? await load(`/geo/th/districts/${want}/subdistricts`).catch(() => []) : [];
    if (want !== state.districtId) return;
    subdistricts = items;
    state.subdistrictId = fill(subdistrict, subdistricts, state.subdistrictId);
  }

  function show() {
    thaiPart.hidden = state.abroad;
    typedPart.hidden = !state.abroad;
    abroad.checked = state.abroad;
    typed.value = state.typed;
    postcode.value = state.postcode;
  }

  province.addEventListener('change', async () => {
    state.provinceId = province.value;
    state.districtId = '';
    state.subdistrictId = '';
    state.postcode = '';
    postcode.value = '';
    await loadDistricts();
    await loadSubdistricts();
    emit();
  });

  district.addEventListener('change', async () => {
    state.districtId = district.value;
    state.subdistrictId = '';
    state.postcode = '';
    postcode.value = '';
    await loadSubdistricts();
    emit();
  });

  subdistrict.addEventListener('change', () => {
    state.subdistrictId = subdistrict.value;
    const chosen = subdistricts.find((s) => String(s.id) === state.subdistrictId);
    state.postcode = chosen && chosen.postcodes.length ? chosen.postcodes[0] : '';
    postcode.value = state.postcode;
    emit();
  });

  postcode.addEventListener('input', () => {
    state.postcode = postcode.value.replace(/\D/g, '').slice(0, 5);
    emit();
  });

  typed.addEventListener('input', () => {
    state.typed = typed.value;
    emit();
  });

  abroad.addEventListener('change', () => {
    state.abroad = abroad.checked;
    show();
    emit();
  });

  function get() {
    if (state.abroad) return { abroad: true, typed: state.typed.trim() };
    return {
      abroad: false,
      provinceId: state.provinceId ? Number(state.provinceId) : null,
      districtId: state.districtId ? Number(state.districtId) : null,
      subdistrictId: state.subdistrictId ? Number(state.subdistrictId) : null,
      postcode: state.postcode,
    };
  }

  const ready = (async () => {
    show();
    fill(province, await load('/geo/th/provinces'), state.provinceId);
    state.provinceId = province.value;
    await loadDistricts();
    await loadSubdistricts();
  })();

  async function set(next = {}) {
    await ready;
    state.abroad = abroadOption && Boolean(next.abroad);
    state.typed = next.typed || '';
    state.provinceId = next.provinceId ? String(next.provinceId) : '';
    state.districtId = next.districtId ? String(next.districtId) : '';
    state.subdistrictId = next.subdistrictId ? String(next.subdistrictId) : '';
    state.postcode = next.postcode || '';
    show();
    state.provinceId = fill(province, await load('/geo/th/provinces'), state.provinceId);
    await loadDistricts();
    await loadSubdistricts();
  }

  return { el, get, set, ready };
}
