export const FIRST_YEAR = 2026;

export function creditYears(now = new Date()) {
  const year = now.getFullYear();
  return year > FIRST_YEAR ? `${FIRST_YEAR}–${year}` : String(FIRST_YEAR);
}
