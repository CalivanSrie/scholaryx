'use strict';

const FIRST_YEAR = 2026;
const CREDIT = 'Scholaryx · Powered by ArkadianHaus';
const CREDIT_HTML = 'Scholaryx · Powered by <strong>ArkadianHaus</strong>';

function creditYears(now = new Date()) {
  const year = now.getFullYear();
  return year > FIRST_YEAR ? `${FIRST_YEAR}–${year}` : String(FIRST_YEAR);
}

const creditText = (now) => `© ${creditYears(now)} ${CREDIT}`;
const creditHtml = (now) => `© ${creditYears(now)} ${CREDIT_HTML}`;
const withCreditYears = (html, now) => html.split(CREDIT_HTML).join(creditHtml(now));

module.exports = { FIRST_YEAR, CREDIT_HTML, creditYears, creditText, creditHtml, withCreditYears };
