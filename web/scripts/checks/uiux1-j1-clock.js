// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const shift = Date.parse(process.env.SCX_TEST_NOW || '') - Number(process.env.SCX_TEST_FROM || '');
if (Number.isFinite(shift)) {
  const Real = Date;
  global.Date = class extends Real {
    constructor(...args) {
      if (args.length) super(...args);
      else super(Real.now() + shift);
    }

    static now() {
      return Real.now() + shift;
    }
  };
}
