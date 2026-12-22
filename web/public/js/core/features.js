let known = null;

export const ADMIN_TABS = { timetable: ['timetable'], landing: ['landing'], translator: ['translations'], dirSync: ['dirsync'], studentRecords: ['reclists'] };

export function useFeatures(list) {
  known = Array.isArray(list) ? new Set(list) : null;
}

export const featureOn = (key) => !known || (Array.isArray(key) ? key.some((k) => known.has(k)) : known.has(key));

export const featureList = () => (known ? [...known] : null);

export function hideUnless(key, ...elements) {
  const on = featureOn(key);
  for (const el of elements) if (el) el.hidden = el.hidden || !on;
  return on;
}
