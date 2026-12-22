'use strict';

const { readIntSettings } = require('../exams/common');

const DEFAULTS = { maxActivePerUser: 10, maxLoanDays: 14 };
const LIMITS = { maxActivePerUser: [1, 50], maxLoanDays: [1, 60] };

function readSettings(given) {
  return readIntSettings(given, DEFAULTS, LIMITS, (fields) => {
    const err = new Error('invalid_fields');
    err.fields = fields;
    throw err;
  });
}

module.exports = { DEFAULTS, LIMITS, readSettings };
