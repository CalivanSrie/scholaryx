'use strict';

const R = require('./rules');

const SETUP_KEY = 'evaluationSetup';
const FORM_KEYS = new Set(['name', 'questions', 'active', 'version']);
const QUESTION_KEYS = new Set(['key', 'kind', 'text', 'required']);
const KINDS = ['scale', 'comment'];

const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v, max) => (typeof v === 'string' ? Array.from(v.normalize('NFC').replace(/\s+/g, ' ').trim()).slice(0, max).join('') : '');
const scale = (key, en, th) => ({ key, kind: 'scale', text: { en, th }, required: true });

const STANDARD = {
  key: 'standard',
  name: { en: 'Standard teaching evaluation', th: 'แบบประเมินการสอนมาตรฐาน' },
  active: true,
  questions: [
    scale('preparation', 'The teacher came to class well prepared.', 'อาจารย์เตรียมการสอนมาอย่างดี'),
    scale('clarity', 'The teacher explained the content clearly.', 'อาจารย์อธิบายเนื้อหาได้ชัดเจน'),
    scale('materials', 'The teaching materials helped me learn.', 'สื่อและเอกสารประกอบการสอนช่วยให้เข้าใจเนื้อหา'),
    scale('fairness', 'Assessment and grading were fair and matched what was taught.', 'การวัดผลและการให้คะแนนเป็นธรรมและสอดคล้องกับเนื้อหาที่สอน'),
    scale('feedback', 'The teacher gave useful feedback on my work.', 'อาจารย์ให้ข้อเสนอแนะต่องานของนักศึกษาที่เป็นประโยชน์'),
    scale('punctuality', 'Classes started and ended on time.', 'อาจารย์เข้าสอนและเลิกสอนตรงเวลา'),
    scale('respect', 'The teacher treated students with respect.', 'อาจารย์ให้เกียรติและเคารพนักศึกษา'),
    scale('questions', 'The teacher encouraged questions and discussion.', 'อาจารย์เปิดโอกาสให้ซักถามและแสดงความคิดเห็น'),
    scale('class_time', 'Class time was used well.', 'ใช้เวลาในชั้นเรียนได้อย่างคุ้มค่า'),
    scale('overall', 'Overall, the teaching in this course was good.', 'โดยรวมการสอนในรายวิชานี้ดี'),
    { key: 'comment', kind: 'comment', text: { en: 'Other comments (please do not write anyone\'s name)', th: 'ข้อเสนอแนะอื่น ๆ (โปรดอย่าระบุชื่อบุคคล)' }, required: false },
  ],
};

function readForm(body, key) {
  const fields = {};
  if (!isPlain(body)) return { fields: { body: 'invalid' } };
  for (const k of Object.keys(body)) if (!FORM_KEYS.has(k)) fields[k] = 'unknown_setting';
  if (!R.FORM_KEY.test(key)) fields.key = 'invalid';
  const name = { en: text(isPlain(body.name) ? body.name.en : '', 160), th: text(isPlain(body.name) ? body.name.th : '', 160) };
  if (!name.en) fields.name = 'name_required';
  if (body.active !== undefined && typeof body.active !== 'boolean') fields.active = 'invalid';
  const questions = [];
  if (!Array.isArray(body.questions) || body.questions.length < 1 || body.questions.length > R.MAX_QUESTIONS) fields.questions = 'invalid';
  else {
    body.questions.forEach((q, i) => {
      const at = `questions.${i}`;
      if (!isPlain(q) || Object.keys(q).some((k) => !QUESTION_KEYS.has(k))) {
        fields[at] = 'invalid';
        return;
      }
      const qk = typeof q.key === 'string' ? q.key : '';
      if (!R.QUESTION_KEY.test(qk) || questions.some((x) => x.key === qk)) fields[`${at}.key`] = 'invalid';
      const kind = KINDS.includes(q.kind) ? q.kind : '';
      if (!kind) fields[`${at}.kind`] = 'invalid';
      const qt = { en: text(isPlain(q.text) ? q.text.en : '', 300), th: text(isPlain(q.text) ? q.text.th : '', 300) };
      if (!qt.en) fields[`${at}.text`] = 'text_required';
      if (q.required !== undefined && typeof q.required !== 'boolean') fields[`${at}.required`] = 'invalid';
      const required = kind === 'comment' ? false : q.required !== false;
      if (kind === 'comment' && q.required === true) fields[`${at}.required`] = 'comment_not_required';
      questions.push({ key: qk, kind, text: qt, required });
    });
    if (questions.filter((q) => q.kind === 'comment').length > 1) fields.questions = 'one_comment_only';
    if (!questions.some((q) => q.kind === 'scale')) fields.questions = 'scale_required';
  }
  return { fields, form: { key, name, questions, active: body.active !== false } };
}

async function seedForms({ db, settings, log = console }) {
  if (typeof db.saveEvaluationForm !== 'function' || !settings || typeof settings.getOverrides !== 'function') return 0;
  if (settings.getOverrides()[SETUP_KEY] === true) return 0;
  let made = 0;
  if (!(await db.getEvaluationForm(STANDARD.key))) {
    try {
      await db.saveEvaluationForm({ ...STANDARD, updatedBy: 'system' }, { expectedVersion: 0 });
      made += 1;
    } catch (err) {
      if (!(err && err.code === 'SCX_CONFLICT')) log.warn(`[evaluation] could not add the standard form: ${err.message}`);
    }
  }
  settings.saveOverrides({ ...settings.getOverrides(), [SETUP_KEY]: true });
  return made;
}

module.exports = { SETUP_KEY, STANDARD, readForm, seedForms };
