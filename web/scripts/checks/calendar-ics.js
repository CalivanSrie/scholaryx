'use strict';

const assert = require('node:assert/strict');

const unfold = (text) => text.replace(/\r\n /g, '');

async function calendarIcsChecks({ check }) {
  const { renderCalendar, escapeText, fold, utcStamp } = require('../../server/lib/calendar/ics');

  await check('calendar ics: lines are at most 75 octets, Thai text folds on character boundaries and unfolds to the same text', async () => {
    const thai = 'ประชุมเชิงปฏิบัติการเตรียมความพร้อมก่อนสอบปลายภาคสำหรับนักศึกษาชั้นปีที่หนึ่งทุกคณะ';
    const mixed = `Lab ${'ก'.repeat(10)} 🎓 ${'x'.repeat(40)} ${'ข'.repeat(30)}`;
    const text = renderCalendar({
      name: thai, now: Date.parse('2027-01-04T00:00:00Z'), host: 'uni.example',
      events: [{ source: 'classes', id: 'a', summary: thai, location: mixed, start: '2027-01-04T02:00:00Z', end: '2027-01-04T05:00:00Z' }],
    });
    const lines = text.split('\r\n');
    assert.equal(lines.pop(), '', 'ends with CRLF');
    for (const line of lines) {
      const bytes = Buffer.from(line, 'utf8');
      assert.ok(bytes.length <= 75, `${bytes.length}: ${line}`);
      assert.equal(bytes.toString('utf8'), line, 'whole characters only');
      assert.ok(!line.includes('�'));
    }
    assert.ok(lines.some((l) => l.startsWith(' ')), 'long lines are folded');
    const flat = unfold(text);
    assert.ok(flat.includes(`SUMMARY:${thai}\r\n`));
    assert.ok(flat.includes(`LOCATION:${mixed}\r\n`));
    assert.ok(flat.includes(`X-WR-CALNAME:${thai}\r\n`));
    assert.equal(fold('short'), 'short');
    const folded = fold(`SUMMARY:${'é'.repeat(80)}`);
    assert.ok(folded.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));
    assert.equal(unfold(folded), `SUMMARY:${'é'.repeat(80)}`);
  });

  await check('calendar ics: TEXT escaping of backslash, semicolon, comma and new lines; control characters dropped', async () => {
    assert.equal(escapeText('a\\b;c,d\ne\r\nf'), 'a\\\\b\\;c\\,d\\ne\\nf');
    assert.equal(escapeText('x\u0000\u0007y'), 'xy');
    const text = renderCalendar({ name: 'A, B; C', events: [{ source: 'x', id: '1', summary: 'Room 1, 2; 3\nnext', start: '2027-01-04T02:00:00Z', end: '2027-01-04T03:00:00Z' }] });
    assert.match(text, /X-WR-CALNAME:A\\, B\\; C\r\n/);
    assert.match(text, /SUMMARY:Room 1\\, 2\\; 3\\nnext\r\n/);
    assert.doesNotMatch(text, /SUMMARY:[^\r]*\n[^ ]/);
  });

  await check('calendar ics: times in UTC with Z, all-day events as VALUE=DATE with the day after as the end, stable UIDs, cancelled items marked, header fields', async () => {
    assert.equal(utcStamp('2027-01-04T02:00:00.000Z'), '20270104T020000Z');
    assert.equal(utcStamp('not a date'), '');
    const events = [
      { source: 'exams', id: 'exs_1', summary: 'Final', start: '2027-01-04T02:00:00.000Z', end: '2027-01-04T05:00:00.000Z', cancelled: true, url: '/class-timetable' },
      { source: 'academic', id: 'cal 1|x', summary: 'Break', allDay: true, startDate: '2027-01-30', endDate: '2027-02-01' },
      { source: 'academic', id: 'one', summary: 'Day', allDay: true, startDate: '2027-12-31' },
      { source: 'bad', id: 'b', summary: 'No time', start: 'x' },
      { source: 'bad', id: '', summary: 'No id', start: '2027-01-04T02:00:00Z' },
    ];
    const a = renderCalendar({ name: 'N', events, now: Date.parse('2027-01-01T00:00:00Z'), host: 'uni.example', origin: 'https://uni.example' });
    const b = renderCalendar({ name: 'N', events, now: Date.parse('2027-01-02T00:00:00Z'), host: 'uni.example', origin: 'https://uni.example' });
    assert.match(a, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\nPRODID:-\/\/Scholaryx\/\/Calendar\/\/EN\r\nCALSCALE:GREGORIAN\r\n/);
    assert.match(a, /REFRESH-INTERVAL;VALUE=DURATION:PT6H\r\n/);
    assert.match(a, /DTSTART:20270104T020000Z\r\nDTEND:20270104T050000Z\r\n/);
    assert.match(a, /STATUS:CANCELLED\r\n/);
    assert.match(a, /URL:https:\/\/uni\.example\/class-timetable\r\n/);
    assert.match(a, /UID:academic-cal_1_x@uni\.example\r\nDTSTAMP:20270101T000000Z\r\nDTSTART;VALUE=DATE:20270130\r\nDTEND;VALUE=DATE:20270202\r\n/);
    assert.match(a, /DTSTART;VALUE=DATE:20271231\r\nDTEND;VALUE=DATE:20280101\r\n/);
    assert.equal((a.match(/BEGIN:VEVENT/g) || []).length, 3, 'events without a time or an id are left out');
    const uids = (t) => t.match(/^UID:.*$/gm);
    assert.deepEqual(uids(a), uids(b));
    assert.doesNotMatch(a, /ATTENDEE|ORGANIZER/);
    assert.match(renderCalendar({ name: 'N', events: [events[0]], host: 'bad host/../' }), /UID:exams-exs_1@scholaryx\r\n/);
    assert.doesNotMatch(renderCalendar({ name: 'N', events: [{ ...events[0], url: '//evil.example/x' }], origin: 'https://uni.example' }), /URL:/);
  });
}

module.exports = { calendarIcsChecks };
