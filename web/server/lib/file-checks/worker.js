// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const { serve } = require('./channel');
const { inspect, UploadRejected } = require('../uploads');
const { readXlsx, Broken } = require('../imports/xlsx');

const TASKS = {
  inspect: (buf, { purpose }) => inspect(buf, purpose),
  sheet: (buf, { maxRows }) => readXlsx(buf, { maxRows }),
};

function answer({ task, buf, options }) {
  try {
    return { value: TASKS[task](buf, options) };
  } catch (err) {
    if (err instanceof UploadRejected) return { rejected: { status: err.status, code: err.code, reason: err.detail } };
    if (err instanceof Broken) return { broken: err.reason };
    throw err;
  }
}

serve(answer);
