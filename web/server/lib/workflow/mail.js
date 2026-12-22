'use strict';

const languages = require('../languages');

const OUTCOME = {
  approved: ['อนุมัติแล้ว', 'Approved', 'good'],
  rejected: ['ไม่อนุมัติ', 'Not approved', 'warn'],
  returned: ['ส่งกลับให้แก้ไข', 'Sent back for changes', 'warn'],
  cancelled: ['ยกเลิกแล้ว', 'Withdrawn', 'info'],
};

const th = (t) => (t && (t.th || t.en)) || '';
const en = (t) => (t && (t.en || t.th)) || '';
const day = (iso, lang) => languages.formatDate(iso, { lang }) || String(iso || '').slice(0, 10);

function createWorkflowMail(mail) {
  const ready = () => Boolean(mail) && typeof mail.letter === 'function';
  const rows = (c, step) => [
    { th: 'เรื่อง', en: 'Case', value: { th: th(c.title), en: en(c.title) } },
    { th: 'เลขที่', en: 'Reference', value: c.reference },
    ...(step ? [{ th: 'ขั้นตอน', en: 'Step', value: { th: th(step.name), en: en(step.name) } }] : []),
  ];
  const open = (c) => ({ path: `/inbox?open=${encodeURIComponent(c.id)}`, button: { th: 'เปิดกล่องงานรออนุมัติ', en: 'Open the approvals inbox' } });

  return {
    caseTask(person, c, { step, overdue = false, escalated = false, actor = null } = {}) {
      if (!ready()) return;
      const [subject, heading, body] = escalated
        ? [{ th: 'เรื่องเกินกำหนดส่งต่อถึงท่าน', en: 'A late case was passed to you' }, { th: 'มีเรื่องเกินกำหนดส่งต่อถึงท่าน', en: 'A late case was passed to you' },
          { th: [`เรื่อง ${c.reference} รอพิจารณานานเกินกำหนด จึงส่งต่อให้ท่านพิจารณาได้ด้วย`], en: [`Case ${c.reference} has waited past its time limit, so you can now decide it too.`] }]
        : overdue
          ? [{ th: 'เรื่องรออนุมัติเกินกำหนด', en: 'A case is past its time limit' }, { th: 'มีเรื่องรออนุมัติเกินกำหนด', en: 'A case is past its time limit' },
            { th: [`เรื่อง ${c.reference} รอการพิจารณาของท่านเกินเวลาที่กำหนดแล้ว`], en: [`Case ${c.reference} has waited for your decision past its time limit.`] }]
          : [{ th: 'มีเรื่องรออนุมัติ', en: 'A case waits for your approval' }, { th: 'มีเรื่องรอการอนุมัติจากท่าน', en: 'A case waits for your approval' },
            { th: [`เรื่อง ${c.reference} รอการพิจารณาของท่าน`], en: [`Case ${c.reference} waits for your decision.`] }];
      mail.letter(person, { th: `${c.reference}: ${subject.th}`, en: `${c.reference}: ${subject.en}` }, { heading, body, rows: rows(c, step), ...open(c) }, actor);
    },

    caseDecided(person, c, { outcome, actor = null } = {}) {
      const words = OUTCOME[outcome];
      if (!ready() || !words) return;
      mail.letter(person, { th: `${c.reference}: ${words[0]}`, en: `${c.reference}: ${words[1]}` }, {
        heading: { th: 'แจ้งผลการพิจารณา', en: 'A decision on your case' },
        body: { th: [`เรื่อง ${c.reference} มีผลการพิจารณาแล้ว`], en: [`Case ${c.reference} is now: ${words[1]}.`] },
        rows: [...rows(c), { th: 'ผล', en: 'Outcome', value: { th: words[0], en: words[1] }, tone: words[2] }],
        path: `/inbox?view=mine&open=${encodeURIComponent(c.id)}`,
        button: { th: 'ดูรายละเอียด', en: 'See the details' },
      }, actor);
    },

    caseStuck(person, c, { step, actor = null } = {}) {
      if (!ready()) return;
      const decided = step && step.stuckReason === 'only_approver_decided_other_step';
      mail.letter(person, { th: `${c.reference}: ไม่พบผู้อนุมัติ`, en: `${c.reference}: No approver found` }, {
        heading: decided
          ? { th: 'ผู้มีสิทธิ์อนุมัติขั้นนี้ตัดสินขั้นคู่ขนานไปแล้ว', en: 'The only approver already decided a parallel step' }
          : { th: 'ไม่พบผู้อนุมัติสำหรับขั้นตอนนี้', en: 'Nobody holds the position for this step' },
        body: decided
          ? {
            th: ['ผู้มีสิทธิ์อนุมัติขั้นตอนนี้ตัดสินขั้นคู่ขนานของเรื่องเดียวกันไปแล้ว และหนึ่งคนตัดสินได้ครั้งเดียว เรื่องจะรออยู่จนกว่าผู้ดูแลจะกำหนดผู้อนุมัติ'],
            en: ['The only person who could approve this step already decided a parallel step of the same case, and one person decides once. The case waits until an administrator assigns an approver.'],
          }
          : {
            th: ['ระบบไม่พบผู้ดำรงตำแหน่งที่ต้องอนุมัติขั้นตอนนี้ เรื่องจะรออยู่จนกว่าจะมีผู้ดำรงตำแหน่งหรือแก้ไขสายอนุมัติ'],
            en: ['Nobody holds the position that approves this step. The case waits until someone does, or the approval flow is changed.'],
          },
        rows: rows(c, step),
        ...open(c),
      }, actor);
    },

    caseEffectStuck(person, c) {
      if (!ready()) return;
      mail.letter(person, { th: `${c.reference}: ระบบยังทำตามผลการพิจารณาไม่ได้`, en: `${c.reference}: The decision could not be carried out` }, {
        heading: { th: 'ระบบยังทำตามผลการพิจารณาไม่ได้', en: 'The decision could not be carried out' },
        body: {
          th: ['ระบบพยายามทำตามผลการพิจารณาของเรื่องนี้หลายครั้งแล้วแต่ไม่สำเร็จ กรุณาเปิดเรื่องเพื่อตรวจสอบและสั่งให้ลองอีกครั้ง'],
          en: ['The system tried several times to carry out the decision on this case and could not. Please open the case, check it and try again.'],
        },
        rows: rows(c),
        ...open(c),
      });
    },

    caseDelegated(person, from, d) {
      if (!ready()) return;
      mail.letter(person, { th: 'ได้รับมอบงานอนุมัติแทน', en: 'Approvals handed over to you' }, {
        heading: { th: 'ท่านได้รับมอบงานอนุมัติแทน', en: 'Approvals were handed over to you' },
        body: {
          th: [`${from.name || ''} มอบให้ท่านพิจารณางานอนุมัติแทนในช่วงเวลาด้านล่าง`],
          en: [`${from.name || ''} handed their approvals to you for the dates below.`],
        },
        rows: [
          { th: 'ผู้มอบ', en: 'From', value: from.name || '' },
          { th: 'ช่วงเวลา', en: 'Dates', value: { th: `${day(d.startsAt, 'th')} – ${day(d.endsAt, 'th')}`, en: `${day(d.startsAt, 'en')} – ${day(d.endsAt, 'en')}` } },
        ],
        path: '/inbox',
        button: { th: 'เปิดกล่องงานรออนุมัติ', en: 'Open the approvals inbox' },
      }, from);
    },
  };
}

module.exports = { createWorkflowMail };
