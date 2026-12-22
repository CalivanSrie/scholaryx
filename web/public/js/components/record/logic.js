const BE_OFFSET = 543;
const ROWS_PAGE = 500;

export const yearToShown = (year, era) => {
  if (year === null || year === undefined || year === '' || !Number.isFinite(Number(year))) return '';
  return String(Number(year) + (era === 'BE' ? BE_OFFSET : 0));
};

export const yearFromShown = (text, era) => {
  const s = String(text === null || text === undefined ? '' : text).trim();
  if (!/^\d{4}$/.test(s)) return null;
  return Number(s) - (era === 'BE' ? BE_OFFSET : 0);
};

const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();

const DEFAULT_TABLE = [{ key: 'TH', dial: '66', min: 8, max: 9 }];
const byLongestDial = (countries) => [...countries].sort((x, y) => y.dial.length - x.dial.length);

export function normalPhone(raw, dial = '66') {
  const s = squash(raw).replace(/[\s().-]/g, '');
  if (!s) return null;
  if (s.startsWith('+')) {
    const doubled = /^\+660(\d{8,9})$/.exec(s);
    return doubled ? `+66${doubled[1]}` : s;
  }
  if (!/^\d+$/.test(s)) return s;
  return `+${dial}${s.replace(/^0/, '')}`;
}

export function splitPhone(value, countries = DEFAULT_TABLE) {
  const m = typeof value === 'string' ? /^\+(\d+)$/.exec(value) : null;
  if (!m) return { iso: '', national: typeof value === 'string' ? value : '', dial: '' };
  const hit = byLongestDial(countries).find((c) => m[1].startsWith(c.dial));
  if (!hit) return { iso: '', national: `+${m[1]}`, dial: '' };
  let national = m[1].slice(hit.dial.length);
  if (hit.key === 'TH' && /^0\d{8,9}$/.test(national)) national = national.slice(1);
  return { iso: hit.key, national, dial: hit.dial };
}

export function phoneProblem(value, countries = DEFAULT_TABLE) {
  if (value === null || value === '') return '';
  const m = /^\+(\d+)$/.exec(value);
  if (!m) return 'invalid';
  const { iso, national } = splitPhone(value, countries);
  if (!iso) return /^[1-9]\d{6,14}$/.test(m[1]) ? '' : 'invalid';
  const c = countries.find((x) => x.key === iso);
  return national.length >= c.min && national.length <= c.max ? '' : 'invalid';
}

const grouped = (digits) => {
  const parts = digits.match(/\d{1,3}/g) || [];
  if (parts.length > 1 && parts[parts.length - 1].length === 1) parts.splice(-2, 2, parts[parts.length - 2] + parts[parts.length - 1]);
  return parts.join(' ');
};

export function shownPhone(value, countries = DEFAULT_TABLE) {
  if (typeof value !== 'string') return '';
  const { iso, national, dial } = splitPhone(value, countries);
  if (!iso) return value;
  return `+${dial} ${grouped(national)}`;
}

export const unknownChoice = (list, value) => (typeof value === 'string' && value !== '' && !list.some((x) => x.key === value) ? value : null);

export const consentSplit = (fields) => ({
  consent: fields.filter((f) => f.sensitive).map((f) => f.key),
  plain: fields.filter((f) => !f.sensitive).map((f) => f.key),
});

export const bucketNeedsConsent = (bucket, consentKeys, consent) => Boolean(consent) && !consent.sensitive && bucket.group === 'sensitive'
  && Object.entries(bucket.values).some(([key, value]) => consentKeys.includes(key) && value !== null);

export function changedPairs(inputs, record, same, touched) {
  const out = [];
  for (const input of inputs) {
    if (!touched.has(input)) continue;
    const values = input.get();
    for (const key of input.keys) {
      const now = values[key] === undefined ? null : values[key];
      const was = record[key] === undefined ? null : record[key];
      if (!same(now, was)) out.push([key, now]);
    }
  }
  return out;
}

export function lockedGroups({ pending, own, groups }) {
  const out = new Set();
  if (own) {
    const held = new Set(pending.filter((p) => p.kind === 'change').map((p) => p.group));
    for (const g of groups) if (held.has(g.id)) out.add(g.id);
    return out;
  }
  const held = new Set(pending.filter((p) => p.kind === 'registry').map((p) => p.group));
  for (const g of groups) if (held.has(g.id === 'sensitive' ? 'sensitive' : 'registry')) out.add(g.id);
  return out;
}

export function unsentChanges(changes, sent) {
  return changes.filter((c) => !sent.has(c.group));
}

export async function loadAllRows(first, page) {
  const rows = [...(first.rows || [])];
  const total = Number(first.rowsTotal) || rows.length;
  while (rows.length < total) {
    const next = await page(rows.length);
    if (!next || !Array.isArray(next.rows) || !next.rows.length) break;
    rows.push(...next.rows);
  }
  return rows;
}

export const rowsTotalOf = (change) => (change.rows ? Math.max(Number(change.rowsTotal) || 0, change.rows.length) + 1 : 1);

export { ROWS_PAGE };
