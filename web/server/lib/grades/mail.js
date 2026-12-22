'use strict';

const rowsOf = (info) => [
  { th: 'รายวิชา', en: 'Course', value: String(info.courseCode || '') },
  ...(info.section ? [{ th: 'กลุ่มเรียน', en: 'Section', value: String(info.section) }] : []),
  ...(info.termId ? [{ th: 'ภาคเรียน', en: 'Term', value: String(info.termId) }] : []),
  ...(info.count !== undefined ? [{ th: 'จำนวน', en: 'Count', value: String(info.count) }] : []),
];

function createGradeMail(mail, log = console) {
  const ready = () => Boolean(mail) && typeof mail.letter === 'function';
  const send = (person, subject, letter, actor = null) => {
    if (!ready() || !person || person.active === false) return;
    try {
      mail.letter(person, subject, letter, actor);
    } catch (err) {
      log.warn(`[grades] could not send a mail: ${err.message}`);
    }
  };
  const entry = { path: '/grade-entry', button: { th: 'เปิดหน้ากรอกเกรด', en: 'Open grade entry' } };
  const own = { path: '/grades', button: { th: 'ดูผลการเรียน', en: 'See my results' } };

  return {
    sheetReturned(person, info, { system = false } = {}) {
      send(person, { th: `ใบส่งเกรด ${info.courseCode} ถูกส่งกลับ`, en: `Grade sheet ${info.courseCode} sent back` }, {
        heading: { th: 'ใบส่งเกรดถูกส่งกลับให้แก้ไข', en: 'A grade sheet was sent back' },
        body: system
          ? { th: ['ใบส่งเกรดเปลี่ยนไปหลังการอนุมัติ จึงยังไม่ประกาศผล กรุณาตรวจและส่งใหม่'], en: ['The grade sheet changed after approval, so the results were not published. Please check it and submit it again.'] }
          : { th: ['ใบส่งเกรดถูกส่งกลับให้แก้ไข ดูเหตุผลได้ในหน้ากรอกเกรด'], en: ['The grade sheet was sent back. The reason is on the grade entry page.'] },
        rows: rowsOf(info),
        ...entry,
      });
    },

    resultsPublished(person, info) {
      send(person, { th: `ประกาศผลการเรียน ${info.courseCode}`, en: `Results published: ${info.courseCode}` }, {
        heading: { th: 'ประกาศผลการเรียนแล้ว', en: 'Your results are published' },
        body: { th: ['ผลการเรียนของรายวิชานี้ประกาศแล้ว ดูได้ในหน้าผลการเรียน'], en: ['The results of this course are published. See them on your results page.'] },
        rows: rowsOf({ courseCode: info.courseCode, termId: info.termId }),
        ...own,
      });
    },

    reminder(person, info, { overdue = false, actor = null } = {}) {
      send(person, overdue
        ? { th: `เลยกำหนดส่งเกรด ${info.courseCode}`, en: `Grades overdue: ${info.courseCode}` }
        : { th: `เตือนส่งเกรด ${info.courseCode}`, en: `Grades due soon: ${info.courseCode}` }, {
        heading: overdue ? { th: 'เลยกำหนดส่งเกรดแล้ว', en: 'The grades are overdue' } : { th: 'ใกล้ถึงกำหนดส่งเกรด', en: 'The grades are due soon' },
        body: { th: [info.due ? `กำหนดส่งเกรด ${info.due}` : 'กรุณาส่งเกรดของกลุ่มเรียนนี้'], en: [info.due ? `The grades are due on ${info.due}.` : 'Please submit the grades of this section.'] },
        rows: rowsOf(info),
        ...entry,
      }, actor);
    },

    incompleteSoon(person, info) {
      send(person, { th: `ผลไม่สมบูรณ์ใกล้ครบกำหนด ${info.courseCode}`, en: `Incomplete results due: ${info.courseCode}` }, {
        heading: { th: 'ผลการเรียนที่ไม่สมบูรณ์ใกล้ครบกำหนด', en: 'Incomplete results are due soon' },
        body: { th: [`ระบบจะเปลี่ยนผลที่ไม่สมบูรณ์ในกลุ่มเรียนนี้ในวันที่ ${info.due} หากไม่ได้ยื่นแก้ไขเกรด`], en: [`The system changes the incomplete results of this section on ${info.due} unless a grade change is filed.`] },
        rows: rowsOf(info),
        ...entry,
      });
    },

    incompleteToF(person, info, { student = false } = {}) {
      send(person, { th: `ผลไม่สมบูรณ์ครบกำหนด ${info.courseCode}`, en: `Incomplete result past its deadline: ${info.courseCode}` }, {
        heading: { th: 'ผลการเรียนที่ไม่สมบูรณ์ครบกำหนดแล้ว', en: 'An incomplete result passed its deadline' },
        body: { th: ['ผลการเรียนที่ไม่สมบูรณ์ครบกำหนดแล้ว ระบบจึงเปลี่ยนผลตามระเบียบ ดูรายละเอียดได้ในระบบ'], en: ['An incomplete result passed its deadline, so the system changed it by the rules. See the details in the system.'] },
        rows: rowsOf(info),
        ...(student ? own : entry),
      });
    },
  };
}

module.exports = { createGradeMail };
