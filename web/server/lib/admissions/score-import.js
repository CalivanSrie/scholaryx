'use strict';

const { registerType } = require('../imports');
const { HttpError } = require('../http');
const review = require('./review');

const norm = (s) => String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim();
const serviceOf = (ctx) => review.byDb(ctx.db);
function on(ctx) {
  try {
    const svc = serviceOf(ctx);
    return Boolean(svc) && svc.on();
  } catch {
    return false;
  }
}

const NUMBER = { key: 'application_number', required: true, type: 'text', max: 60, name: { en: 'Application number', th: 'เลขที่ใบสมัคร' }, help: { en: 'The number shown on the application, for example R1-00001.', th: 'เลขที่ที่แสดงบนใบสมัคร เช่น R1-00001' }, example: 'R1-00001' };
const ITEM = { key: 'item', required: true, type: 'text', max: 40, name: { en: 'Score item', th: 'รายการคะแนน' }, help: { en: 'The key of a score item of the round.', th: 'รหัสรายการคะแนนของรอบ' }, example: 'exam' };
const SCORE = { key: 'score', required: true, type: 'number', name: { en: 'Score', th: 'คะแนน' }, help: { en: 'From 0 to the most the item allows, at most two decimals.', th: 'ตั้งแต่ 0 ถึงคะแนนเต็มของรายการ ทศนิยมไม่เกินสองตำแหน่ง' }, example: '72.5' };

registerType('admission-scores', {
  feature: 'admissions',
  enabled: on,
  permission: 'admissions.manage',
  name: { en: 'Admission scores from an outside exam', th: 'คะแนนสอบจากภายนอกสำหรับการรับสมัคร' },
  maxRows: 20000,
  columns: [NUMBER, ITEM, SCORE],
  hiddenIds: ['application_number'],
  async prepare(ctx) {
    ctx.state.apps = new Map();
    ctx.state.rounds = new Map();
  },
  async parseRow(typed, ctx) {
    const svc = serviceOf(ctx);
    const adb = svc.adb();
    const number = norm(typed.application_number);
    if (!ctx.state.apps.has(number)) ctx.state.apps.set(number, await adb.getApplicationByNumber(number));
    const app = ctx.state.apps.get(number);
    if (!app) return { errors: [{ column: 'application_number', code: 'unknown_reference' }] };
    if (!ctx.state.rounds.has(app.roundId)) ctx.state.rounds.set(app.roundId, await adb.getRound(app.roundId));
    const round = ctx.state.rounds.get(app.roundId);
    if (!round || !svc.manages(ctx.user, round)) return { errors: [{ column: 'application_number', code: 'out_of_scope' }] };
    if (!svc.RANKED.includes(app.status)) return { errors: [{ column: 'application_number', code: 'unknown_reference', own: true }] };
    const item = (round.scoreItems || []).find((x) => x.key === norm(typed.item));
    if (!item) return { errors: [{ column: 'item', code: 'unknown_reference' }] };
    const v = Number(typed.score);
    if (!Number.isFinite(v) || v < 0 || v > Number(item.max) || Math.abs(Math.round(v * 100) - v * 100) > 1e-7) return { errors: [{ column: 'score', code: 'invalid' }] };
    return { value: { applicationId: app.id, roundId: round.id, item: item.key, score: v } };
  },
  checkAll(items, ctx) {
    const out = [];
    const seen = new Set();
    const byApp = new Map();
    for (const { line, value } of items) {
      const key = `${value.applicationId}|${value.item}`;
      if (seen.has(key)) out.push({ line, column: 'item', code: 'duplicate_in_file' });
      seen.add(key);
      if (!byApp.has(value.applicationId)) byApp.set(value.applicationId, []);
      byApp.get(value.applicationId).push({ line, value });
    }
    for (const list of byApp.values()) {
      const round = ctx.state.rounds.get(list[0].value.roundId);
      const given = new Set(list.map((x) => x.value.item));
      if ((round.scoreItems || []).some((it) => !given.has(it.key))) out.push({ line: list[0].line, column: 'item', code: 'required' });
    }
    return out;
  },
  summarize: (values) => ({ create: new Set(values.map((v) => v.applicationId)).size, update: 0 }),
  async commit(items, ctx) {
    const svc = serviceOf(ctx);
    if (!svc || !svc.on()) throw new HttpError(404, 'not_found');
    const byApp = new Map();
    for (const { value } of items) {
      if (!byApp.has(value.applicationId)) byApp.set(value.applicationId, { roundId: value.roundId, items: {} });
      byApp.get(value.applicationId).items[value.item] = value.score;
    }
    let made = 0;
    for (const [applicationId, got] of byApp) {
      const round = await svc.adb().getRound(got.roundId);
      if (!round || !svc.manages(ctx.user, round)) throw new HttpError(403, 'forbidden');
      await svc.importScore(ctx.user, round, applicationId, got.items);
      made += 1;
    }
    return { created: made, updated: 0 };
  },
  async exportRows(ctx, query) {
    const svc = serviceOf(ctx);
    const id = query && typeof query.get === 'function' ? query.get('roundId') || '' : '';
    const round = svc ? await svc.roundOf(id) : null;
    if (!round || !svc.manages(ctx.user, round)) return [];
    return svc.importedRows(round);
  },
});

module.exports = {};
