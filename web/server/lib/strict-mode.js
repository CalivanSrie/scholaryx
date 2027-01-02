// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const isStrict = (env = process.env) => Boolean(env) && env.SCX_STRICT === '1';

module.exports = { isStrict };
