'use strict';

const { readIntSettings } = require('../exams/common');

const DEFAULTS = { warnPercent: 15, limitPercent: 20, latesPerAbsence: 3, weeksPerTerm: 15, defaultMinutes: 15, lateAfterMinutes: 15, correctionDays: 14 };
const LIMITS = {
  warnPercent: [1, 100], limitPercent: [1, 100], latesPerAbsence: [0, 10], weeksPerTerm: [1, 30], defaultMinutes: [1, 180], lateAfterMinutes: [0, 180], correctionDays: [1, 60],
};

function readSettings(given) {
  const fail = (fields) => {
    const err = new Error('invalid_fields');
    err.fields = fields;
    return err;
  };
  const out = readIntSettings(given, DEFAULTS, LIMITS, (fields) => { throw fail(fields); });
  if (out.warnPercent > out.limitPercent) throw fail({ warnPercent: 'above_limit' });
  return out;
}

module.exports = { DEFAULTS, LIMITS, readSettings };
