import { h } from '../../core/dom.js';
import { t } from '../../core/i18n.js';
import { same, empty, groupOf, groupTitle, valueText, otherLanguageText, showsRow, lookupsOf } from './format.js';
import { consentSplit, bucketNeedsConsent, changedPairs, lockedGroups } from './logic.js';
import { createInput, createAddressInput, isAddressBlock, addressFields } from './inputs.js';
import { staticRow } from './view.js';

const suffixOf = (key) => key.slice(key.lastIndexOf('.') + 1);
const prefixOf = (key) => key.slice(0, key.lastIndexOf('.'));
const PARENTS = ['father', 'mother'];
const FAMILY = ['father', 'mother', 'guardian'];
const THAI_ONLY = ['houseCode', 'number', 'building', 'moo', 'soi', 'road'];

export async function createEditor({ model, data, own, curricula = null }) {
  const ctx = {
    lists: data.lists, retired: data.retired || {}, otherAllowed: data.otherAllowed, own, curricula,
    yearEra: data.yearEra, phones: data.phoneCountries || [], defaultCountry: data.defaultCountry,
  };
  const locked = lockedGroups({ pending: data.pending, own, groups: model.groups });
  const consentKeys = consentSplit(model.fields).consent;
  const touched = new Set();
  const inputs = [];
  const byKey = new Map();
  const sensitive = { consent: null, body: null, keys: [] };
  const addressBlocks = [];
  const sections = [];

  const record = (key) => (data.record[key] === undefined ? null : data.record[key]);
  const valueOfKey = (key) => (byKey.has(key) ? byKey.get(key).get()[key] : record(key));
  const register = (input) => {
    inputs.push(input);
    for (const key of input.keys) byKey.set(key, input);
    const used = () => {
      touched.add(input);
      input.fail('');
    };
    input.el.addEventListener('input', used);
    input.el.addEventListener('change', used);
    return input;
  };

  async function staticOf(f) {
    const value = data.record[f.key];
    const text = await valueText(f, value, { ...lookupsOf(data), values: data.record });
    return staticRow(f, text, otherLanguageText(f, value), { waiting: data.pending.some((p) => p.fields.includes(f.key)) });
  }

  async function fill(groupId, fields, plainInto, consentInto = null) {
    const isLocked = locked.has(groupOf(fields[0]));
    const blockFields = isAddressBlock(fields) ? addressFields(fields) : [];
    const blockEditable = blockFields.length && !isLocked && blockFields.every((f) => data.editable[f.key]);
    let blockDone = false;
    let blockInput = null;
    for (const f of fields) {
      if (!showsRow(f, data, own)) continue;
      const into = consentInto && f.sensitive ? consentInto : plainInto;
      if (blockFields.includes(f)) {
        if (!blockEditable) {
          into.append(await staticOf(f));
        } else if (!blockDone) {
          blockDone = true;
          blockInput = register(createAddressInput(blockFields, ctx));
          into.append(blockInput.el);
          addressBlocks.push({ groupId, input: blockInput, prefix: prefixOf(f.key) });
        }
        continue;
      }
      const input = data.editable[f.key] && !isLocked ? createInput(f, ctx) : null;
      if (input) {
        register(input);
        into.append(input.el);
        if (f.sensitive) sensitive.keys.push(f.key);
      } else {
        into.append(await staticOf(f));
      }
    }
    if (blockInput) {
      const prefix = prefixOf(blockFields[0].key);
      blockInput.onMode((thai, byUser) => {
        for (const name of THAI_ONLY) {
          const other = byKey.get(`${prefix}.${name}`);
          if (!other) continue;
          other.el.hidden = !thai;
          if (byUser && !thai) {
            other.set({});
            touched.add(other);
          }
        }
      });
    }
    return { isLocked };
  }

  async function copyFrom(fromPrefix, toGroup) {
    for (const input of inputs) {
      if (!input.keys.every((k) => groupOf(model.byKey.get(k)) === toGroup)) continue;
      const values = {};
      for (const key of input.keys) {
        const source = `${fromPrefix}.${suffixOf(key)}`;
        if (model.byKey.has(source)) values[key] = valueOfKey(source);
      }
      if (Object.keys(values).length === input.keys.length) {
        await input.set(values);
        touched.add(input);
      }
    }
  }

  async function guardianIs(who) {
    const into = { 'guardian.name': valueOfKey(`${who}.name`), 'guardian.occupation': valueOfKey(`${who}.occupation`), 'guardian.relationship': who };
    for (const [key, value] of Object.entries(into)) {
      if (!byKey.has(key)) continue;
      await byKey.get(key).set({ [key]: value });
      touched.add(byKey.get(key));
    }
  }

  const extras = (groupId) => {
    const row = h('div', { class: 'rec-group__tools' });
    if (groupId === 'guardian' && byKey.size) {
      for (const who of PARENTS) {
        row.append(h('button', { type: 'button', class: 'btn btn--soft btn--sm', onclick: () => guardianIs(who) }, t(`recpage.guardianIs.${who}`)));
      }
    }
    const index = addressBlocks.findIndex((b) => b.groupId === groupId);
    if (index > 0) {
      const first = addressBlocks[0];
      row.append(h('button', { type: 'button', class: 'btn btn--soft btn--sm', onclick: () => copyFrom(first.prefix, groupId) }, t('recpage.sameAddress')));
    }
    return row.children.length ? row : null;
  };

  let familyNoted = false;
  for (const group of model.groups) {
    if (!group.fields.some((f) => showsRow(f, data, own))) continue;
    const body = h('div', { class: 'rec-fields' });
    const consentBody = group.id === 'sensitive' && own ? h('div', { class: 'rec-fields' }) : null;
    const { isLocked } = await fill(group.id, group.fields, body, consentBody);
    const id = `rec-edit-${group.id}`;
    const parts = [
      h('h2', { class: 'rec-group__title', id }, groupTitle(group.id)),
      isLocked ? h('p', { class: 'rec-group__note rec-group__note--wait', role: 'note' }, t('recpage.groupLocked')) : null,
    ];
    if (FAMILY.includes(group.id) && !isLocked && !familyNoted) {
      familyNoted = true;
      parts.push(h('p', { class: 'rec-group__note', role: 'note' }, t('recpage.familyNotice'), ' ', h('span', { class: 'status-tag rec-tag rec-tag--wait' }, t('recpage.familyNoticeReview'))));
    }
    if (consentBody && sensitive.keys.length) {
      const hasAny = data.consent ? data.consent.sensitive : group.fields.some((f) => f.sensitive && !empty(data.record[f.key]));
      const consent = h('input', { type: 'checkbox', id: 'rec-consent', checked: hasAny });
      sensitive.consent = consent;
      sensitive.body = consentBody;
      consentBody.hidden = !hasAny;
      consent.addEventListener('change', () => { consentBody.hidden = !consent.checked; });
      parts.push(
        h('p', { class: 'rec-group__note' }, t('recpage.sensitiveIntro')),
        h('div', { class: 'rec-consent field--check' },
          h('label', { class: 'check', for: 'rec-consent' }, consent, h('span', {}, t('recpage.consent')))),
        h('p', { class: 'rec-group__note', id: 'rec-consent-note' }, t('recpage.consentWithdraw')));
    }
    const tools = isLocked ? null : extras(group.id);
    sections.push(h('section', { class: `rec-group rec-group--edit${isLocked ? ' rec-group--locked' : ''}`, 'aria-labelledby': id }, ...parts, tools, consentBody, body));
  }

  const consentOff = () => Boolean(sensitive.consent) && !sensitive.consent.checked;
  const withdraws = () => Boolean(data.consent) && data.consent.sensitive && consentOff();
  const inSensitive = (input) => input.keys.every((k) => sensitive.keys.includes(k));
  const active = () => inputs.filter((input) => !(consentOff() && inSensitive(input)));
  const bucketOf = (f) => (own ? groupOf(f) : 'registry');

  function changes() {
    const buckets = new Map();
    const put = (key, now) => {
      const f = model.byKey.get(key);
      const id = bucketOf(f);
      if (!buckets.has(id)) buckets.set(id, { group: id, values: {}, before: {}, needsEvidence: false });
      const b = buckets.get(id);
      b.values[key] = now;
      b.before[key] = record(key);
      if (own && f.edit === 'D') b.needsEvidence = true;
      b.consent = false;
    };
    for (const [key, now] of changedPairs(active(), data.record, same, touched)) put(key, now);
    if (consentOff() && !data.consent) for (const key of sensitive.keys) if (!empty(record(key))) put(key, null);
    for (const b of buckets.values()) b.consent = bucketNeedsConsent(b, consentKeys, data.consent);
    const order = model.groups.map((g) => g.id);
    return [...buckets.values()].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  }

  function validate() {
    let first = null;
    for (const input of active()) {
      if (!touched.has(input)) continue;
      const code = input.validate();
      input.fail(code);
      if (code && !first) first = input;
    }
    if (first) first.focus();
    return !first;
  }

  function applyErrors(fields) {
    let first = null;
    for (const input of inputs) {
      const code = input.keys.map((k) => fields[k]).find(Boolean);
      if (code) {
        input.fail(code);
        if (!first) first = input;
      }
    }
    if (first) first.focus();
    return Boolean(first);
  }

  await Promise.all(inputs.filter((i) => i.ready).map((i) => i.ready));
  for (const input of inputs) await input.set(data.record);

  const el = h('div', { class: 'rec-editor' }, sections);
  return { el, changes, validate, applyErrors, withdraws, isDirty: () => changes().length > 0 || withdraws(), hasInputs: () => inputs.length > 0 };
}
