'use strict';

const { readIntSettings } = require('../exams/common');

const DEFAULTS = { maxAudienceItems: 20, ackReminderDays: 3, defaultExpiryDays: 60, postsPerDay: 20 };
const LIMITS = { maxAudienceItems: [1, 50], ackReminderDays: [1, 14], defaultExpiryDays: [7, 365], postsPerDay: [1, 100] };

function readSettings(given) {
  return readIntSettings(given, DEFAULTS, LIMITS, (fields) => {
    const err = new Error('invalid_fields');
    err.fields = fields;
    throw err;
  });
}

module.exports = { DEFAULTS, LIMITS, readSettings };
