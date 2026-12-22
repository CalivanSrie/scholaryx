'use strict';

const money = require('./money');

const IDEM_KEY = /^[a-z]{2,8}\|[A-Za-z0-9_|-]{8,120}$/;
const REF = /^[A-Za-z0-9._:-]{1,80}$/;
const REASON = /^[a-z][a-z0-9_]{1,39}$/;
const SOURCES = ['scholarship'];
const STATUSES = ['waiting', 'applied', 'withdrawn'];
let SINK = null;

function invalid(field) {
  const err = new TypeError(`fee credit: ${field} is not valid`);
  err.code = 'invalid_credit';
  err.field = field;
  return err;
}

function badAnswer() {
  const err = new Error('fee credit: the sink gave a bad answer');
  err.code = 'credit_sink_invalid';
  return err;
}

function useCreditSink({ grant, withdraw, status } = {}) {
  if (typeof grant !== 'function' || typeof withdraw !== 'function' || typeof status !== 'function') throw new Error('fee credit sink: grant(), withdraw() and status() needed');
  SINK = { grant, withdraw, status };
}

function dropCreditSink() {
  SINK = null;
}

function sinkFor(ctx) {
  const features = ctx && ctx.features;
  if (!SINK || !features || typeof features.on !== 'function' || !features.on('fees')) return null;
  return SINK;
}

function keyOf(idemKey) {
  if (typeof idemKey !== 'string' || !IDEM_KEY.test(idemKey)) throw invalid('idemKey');
  return idemKey;
}

const refOf = (value, field) => {
  if (typeof value !== 'string' || !REF.test(value)) throw invalid(field);
  return value;
};

function stateOf(answer) {
  if (answer === null || answer === undefined) return null;
  if (typeof answer !== 'object' || typeof answer.creditId !== 'string' || !answer.creditId || !STATUSES.includes(answer.status) || !money.isAmount(answer.appliedSatang)) throw badAnswer();
  return { creditId: answer.creditId, status: answer.status, appliedSatang: answer.appliedSatang };
}

async function grantCredit(ctx, { idemKey, studentId, termId, amountSatang, source, sourceRef, by } = {}) {
  const args = {
    idemKey: keyOf(idemKey), studentId: refOf(studentId, 'studentId'), termId: refOf(termId, 'termId'), amountSatang, source, sourceRef: refOf(sourceRef, 'sourceRef'), by: refOf(by, 'by'),
  };
  if (!money.isAmount(amountSatang) || amountSatang <= 0) throw invalid('amountSatang');
  if (!SOURCES.includes(source)) throw invalid('source');
  const sink = sinkFor(ctx);
  if (!sink) return null;
  const state = stateOf(await sink.grant(ctx, args));
  if (!state || state.appliedSatang > amountSatang) throw badAnswer();
  return state;
}

async function withdrawCredit(ctx, { idemKey, by, reason } = {}) {
  const args = { idemKey: keyOf(idemKey), by: refOf(by, 'by'), reason };
  if (typeof reason !== 'string' || !REASON.test(reason)) throw invalid('reason');
  const sink = sinkFor(ctx);
  if (!sink) return null;
  const answer = await sink.withdraw(ctx, args);
  if (answer === null || answer === undefined) return null;
  if (typeof answer !== 'object' || typeof answer.creditId !== 'string' || !answer.creditId || answer.status !== 'withdrawn') throw badAnswer();
  return { creditId: answer.creditId, status: 'withdrawn' };
}

async function creditStatus(ctx, idemKey) {
  const key = keyOf(idemKey);
  const sink = sinkFor(ctx);
  if (!sink) return null;
  return stateOf(await sink.status(ctx, key));
}

module.exports = { useCreditSink, dropCreditSink, grantCredit, withdrawCredit, creditStatus, IDEM_KEY };
