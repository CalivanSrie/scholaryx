'use strict';

const KEY = /^[a-z][a-z0-9_]{1,29}$/;
const CHANNELS = new Map();

function registerChannel({ key, staff = false, student = false, needsReference = false, needsSlip = false } = {}) {
  if (!KEY.test(String(key || ''))) throw new Error(`fee channel ${key}: bad key`);
  CHANNELS.set(key, Object.freeze({ key, staff: staff === true, student: student === true, needsReference: needsReference === true, needsSlip: needsSlip === true }));
}

registerChannel({ key: 'cash', staff: true });
registerChannel({ key: 'bank_transfer', staff: true, needsReference: true });
registerChannel({ key: 'promptpay', staff: true, needsReference: true });
registerChannel({ key: 'cheque', staff: true, needsReference: true });
registerChannel({ key: 'bank_file', staff: true, needsReference: true });
registerChannel({ key: 'slip', student: true, needsSlip: true });

const channel = (key) => CHANNELS.get(key) || null;
const keys = () => [...CHANNELS.keys()];

module.exports = { registerChannel, channel, keys };
