'use strict';

function createRegistrationMail(mail, log = console) {
  const ready = () => Boolean(mail) && typeof mail.letter === 'function';
  const send = (person, subject, letter) => {
    if (!ready() || !person || person.active === false) return;
    try {
      mail.letter(person, subject, letter);
    } catch (err) {
      log.warn(`[registration] could not send a mail: ${err.message}`);
    }
  };
  const page = { path: '/registration#register', button: { th: 'เปิดหน้าลงทะเบียน', en: 'Open course registration' } };
  const rows = (info) => [
    { th: 'รายวิชา', en: 'Course', value: String(info.courseCode || '') },
    { th: 'ภาคเรียน', en: 'Term', value: String(info.termId || '') },
  ];

  return {
    seatOffered(person, info) {
      send(person, { th: `มีที่นั่งว่าง ${info.courseCode}`, en: `A seat is offered: ${info.courseCode}` }, {
        heading: { th: 'มีที่นั่งว่างในรายวิชาที่ท่านรอ', en: 'A seat is offered in a course you wait for' },
        body: {
          th: [`ยืนยันภายใน ${info.hours} ชั่วโมง มิฉะนั้นที่นั่งจะส่งต่อให้ผู้รอคนถัดไป`],
          en: [`Confirm within ${info.hours} hours, or the seat passes to the next student on the waitlist.`],
        },
        rows: rows(info),
        ...page,
      });
    },

    offerLapsed(person, info) {
      send(person, { th: `ที่นั่งที่เสนอหมดเวลาแล้ว ${info.courseCode}`, en: `Seat offer lapsed: ${info.courseCode}` }, {
        heading: { th: 'ที่นั่งที่เสนอให้หมดเวลาแล้ว', en: 'The seat offer has lapsed' },
        body: { th: ['ไม่ได้ยืนยันภายในเวลาที่กำหนด ที่นั่งจึงส่งต่อให้ผู้รอคนถัดไป'], en: ['It was not confirmed in time, so the seat passed to the next student.'] },
        rows: rows(info),
        ...page,
      });
    },
  };
}

module.exports = { createRegistrationMail };
