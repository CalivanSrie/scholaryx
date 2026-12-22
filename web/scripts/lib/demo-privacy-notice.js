// Copyright 2026 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { privacyNotice, SECTIONS, CONTACT_EMAIL } = require('../../server/lib/legal/privacy');

module.exports = { NOTICE: privacyNotice('demo'), SECTIONS, CONTACT_EMAIL };
