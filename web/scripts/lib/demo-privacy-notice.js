// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { documentOf } = require('../../server/lib/legal');

const { title, blocks } = documentOf('privacy', 'demo');

module.exports = { NOTICE: { title, blocks } };
