// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const NOTICE_LINK = /<p class="auth__forgot" id="privacy-notice-link" hidden>([\s\S]*?)<\/p>/;
const ID_LABEL = 'data-i18n="profile.studentId" data-i18n-staff="announcements.col.number"';
const ACCOUNT_LABEL = 'data-i18n="announcements.col.number"';

function refusesNonStudent(page, user, access) {
  return Boolean(page && page.students) && !(user && access.is.student(user));
}

function withNoticeLink(html, live) {
  return html.replace(NOTICE_LINK, (all, inner) => (live ? `<p class="auth__forgot" id="privacy-notice-link">${inner}</p>` : ''));
}

const LEGAL_LINKS = /<p class="auth__forgot auth__legal" id="legal-links" hidden>([\s\S]*?)<\/p>/;

function withLegalLinks(html, live = []) {
  return html.replace(LEGAL_LINKS, (all, inner) => {
    const kept = inner.replace(/<a href="\/(terms|cookies)"[^>]*><\/a>/g, (link, kind) => (live.includes(kind) ? link : ''));
    return /<a /.test(kept) ? `<p class="auth__forgot auth__legal" id="legal-links">${kept}</p>` : '';
  });
}

function withIdLabel(html, student) {
  return student ? html : html.replace(ID_LABEL, ACCOUNT_LABEL);
}

module.exports = { refusesNonStudent, withNoticeLink, withLegalLinks, withIdLabel };
