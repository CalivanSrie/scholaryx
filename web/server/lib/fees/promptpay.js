'use strict';

const money = require('../money');

const AID = 'A000000677010111';

function crc16(text) {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

const tlv = (id, value) => `${id}${String(value.length).padStart(2, '0')}${value}`;

function target(kind, id) {
  if (kind === 'phone' && /^\+66\d{9}$/.test(id)) return tlv('01', `0066${id.slice(3)}`);
  if (kind === 'tax_id' && /^\d{13}$/.test(id)) return tlv('02', id);
  if (kind === 'ewallet' && /^\d{15}$/.test(id)) return tlv('03', id);
  throw new RangeError('promptpay: bad id');
}

function payload({ kind, id, amountSatang }) {
  if (!money.isAmount(amountSatang) || amountSatang <= 0) throw new RangeError('promptpay: bad amount');
  const body = tlv('00', '01') + tlv('01', '12') + tlv('29', tlv('00', AID) + target(kind, id)) + tlv('53', '764') + tlv('54', money.plain(amountSatang)) + tlv('58', 'TH') + '6304';
  return body + crc16(body);
}

module.exports = { payload, crc16 };
