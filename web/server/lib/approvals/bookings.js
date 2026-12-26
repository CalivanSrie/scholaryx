'use strict';

const { createBookings, TYPE } = require('../bookings');
const F = require('./facts');

const STEPS = [{
  id: 'manager', name: { en: 'Person in charge of the room or equipment', th: 'ผู้รับผิดชอบห้องหรืออุปกรณ์' }, approvers: [{ kind: 'context', key: 'managers' }],
  mode: 'any', parallel: false, slaHours: 48, escalateTo: null, requireProof: false,
}];

function registerTypes(registry, flowFor) {
  const x = (db) => flowFor(db).bookings;
  registry.registerType(TYPE, {
    feature: 'bookings',
    name: { en: 'Room or equipment booking', th: 'การจองห้องหรืออุปกรณ์' },
    defaultSteps: STEPS,
    describe: (c) => [
      { key: 'bookingId', label: { en: 'Booking', th: 'การจอง' }, value: String((c.payload || {}).bookingId || '') },
      { label: { en: 'Room or equipment', th: 'ห้องหรืออุปกรณ์' }, value: String((c.payload || {}).code || '') },
      { label: { en: 'Date', th: 'วันที่' }, value: String((c.payload || {}).when || '') },
    ],
    facts: F.booking,
    href: (c, user) => (user && user.id === c.subjectUserId ? '/bookings' : `/bookings-office?case=${encodeURIComponent(c.id)}`),
    actions: ['approve', 'reject'],
    requiredSteps: ['manager'],
    guard: (c, opts) => x(opts.db).guard(c, opts),
    eligible: (c, user, { db, step = null }) => x(db).eligible(c, user, step),
    personal: () => true,
    cancellable: (c, user) => Boolean(user) && user.id === c.subjectUserId && c.status === 'pending',
    hiddenFrom: (c, user, { db }) => x(db).hiddenFrom(c, user),
    onDecided: (c, { db }) => x(db).onDecided(c),
  });
}

const createBookingFlow = (deps) => createBookings(deps);

module.exports = { registerTypes, createBookingFlow, TYPE, STEPS };
