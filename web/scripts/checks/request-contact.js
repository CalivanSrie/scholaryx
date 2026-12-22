'use strict';

/**
 * Contact phone and e-mail on a document request: both required and checked, kept with the request as a
 * snapshot sealed at rest, read only by the student, staff who may view that request and teachers asked to
 * sign it, and never in lists, exports, the audit log or notifications. Older requests have none and still work.
 */

const fs = require('node:fs');
const assert = require('node:assert/strict');
const { normalizePhone, normalizeEmail, checkContact } = require('../../server/lib/request-contact');

async function requestContactChecks({ check, call, signIn, dbFile }) {
  const asStudent = () => signIn('64000001', 'scholaryx-demo');
  const asStaff = () => signIn('staff-001', 'scholaryx-staff');
  const asStaff2 = () => signIn('staff-002', 'scholaryx-staff2');
  const asAdmin = () => signIn('admin', 'scholaryx-admin');
  const asT1 = () => signIn('teacher-001', 'scholaryx-teacher');
  const asT2 = () => signIn('teacher-002', 'scholaryx-teacher2');
  const asOther = () => signIn('test@example.org', 'long-enough-pw');
  const PHONE = '089-876-5432';
  const PHONE_RAW = '0898765432';
  const EMAIL = 'Contact.Person@Example.EDU';
  const EMAIL_RAW = 'contact.person@example.edu';
  const ctx = {};

  async function newItem() {
    await asStaff();
    const categoryId = (await call('GET', '/api/categories')).data.categories[0].id;
    const made = await call('POST', '/api/staff/items', { body: { kind: 'form', categoryId, titleTh: `ทดสอบช่องทางติดต่อ ${Date.now()}-${Math.random()}`, titleEn: 'Contact check' } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    return made.data.item;
  }

  await check('request contact: phone and e-mail are normalised and checked', async () => {
    for (const [input, out] of [[PHONE, PHONE_RAW], ['02 123 4567', '021234567'], ['+66 81 234 5678', '+66812345678'], ['(081) 234.5678', '0812345678']]) assert.equal(normalizePhone(input), out, input);
    for (const bad of ['', 'abc', '12345', '081234567890', '+0123456789', '+6681', '0812345678'.repeat(3), '081 234 567x', null, 5, {}, ['0812345678']]) assert.equal(normalizePhone(bad), '', String(bad));
    assert.equal(normalizeEmail(`  ${EMAIL}  `), EMAIL_RAW);
    for (const bad of ['', 'x', 'a@b', 'a b@c.com', '@c.com', 'a@c..com', `${'a'.repeat(250)}@b.com`, 'a@b.c', 'a<b>@c.com', null, 7, {}]) assert.equal(normalizeEmail(bad), '', String(bad));
    assert.throws(() => checkContact(undefined), (e) => e.status === 400 && e.fields.contactPhone === 'required' && e.fields.contactEmail === 'required');
    assert.throws(() => checkContact('0812345678'), (e) => e.status === 400);
    assert.throws(() => checkContact({ phone: 'x', email: EMAIL }), (e) => e.fields.contactPhone === 'invalid' && !e.fields.contactEmail);
    assert.deepEqual(checkContact({ phone: PHONE, email: EMAIL }), { phone: PHONE_RAW, email: EMAIL_RAW });
  });

  await check('request contact: a request without a valid phone and e-mail is refused and nothing is created', async () => {
    ctx.item = await newItem();
    await asStudent();
    const before = (await call('GET', '/api/requests')).data.requests.length;
    const send = (contact) => call('POST', '/api/requests', { body: { itemId: ctx.item.id, ...(contact !== undefined ? { contact } : {}) } });
    const none = await send();
    assert.equal(none.status, 400);
    assert.equal(none.data.error, 'invalid_fields');
    assert.deepEqual(none.data.fields, { contactPhone: 'required', contactEmail: 'required' });
    assert.deepEqual((await send({ phone: PHONE })).data.fields, { contactEmail: 'required' });
    assert.deepEqual((await send({ email: EMAIL })).data.fields, { contactPhone: 'required' });
    assert.deepEqual((await send({ phone: 'call me', email: 'nobody' })).data.fields, { contactPhone: 'invalid', contactEmail: 'invalid' });
    for (const odd of ['0812345678', 5, [], [PHONE, EMAIL], { phone: ['0812345678'], email: { a: 1 } }, { phone: PHONE, email: `${'a'.repeat(255)}@example.edu` }, { phone: `+${'1'.repeat(20)}`, email: EMAIL }]) {
      assert.equal((await send(odd)).status, 400, JSON.stringify(odd).slice(0, 60));
    }
    assert.equal((await call('GET', '/api/requests')).data.requests.length, before, 'refused requests are not stored');
  });

  await check('request contact: a valid request stores the contact; the answer only says that contact was given', async () => {
    await asStudent();
    const made = await call('POST', '/api/requests', { body: { itemId: ctx.item.id, contact: { phone: PHONE, email: EMAIL } } });
    assert.equal(made.status, 201, JSON.stringify(made.data));
    ctx.id = made.data.request.id;
    assert.equal(made.data.request.hasContact, true);
    const text = JSON.stringify(made.data) + JSON.stringify((await call('GET', '/api/requests')).data) + JSON.stringify((await call('GET', `/api/requests/${ctx.id}`)).data);
    assert.ok(!text.includes(PHONE_RAW) && !text.includes(EMAIL_RAW), 'lists and details carry no contact');
    const own = await call('GET', `/api/requests/${ctx.id}/contact`);
    assert.equal(own.status, 200);
    assert.deepEqual(own.data.contact, { phone: PHONE_RAW, email: EMAIL_RAW });
  });

  await check('request contact: the stored contact is sealed at rest', async () => {
    if (dbFile && fs.existsSync(dbFile)) {
      const raw = fs.readFileSync(dbFile, 'utf8');
      assert.ok(!raw.includes(PHONE_RAW) && !raw.includes(EMAIL_RAW) && !raw.toLowerCase().includes('contact.person'), 'the database file holds no phone or e-mail in the clear');
      assert.ok(raw.includes('"contact"'), 'the sealed contact is stored with the request');
    }
    const { sealContact, openContact } = require('../../server/lib/request-contact');
    assert.ok(openContact('not sealed at all') === null);
    assert.ok(openContact('') === null && openContact(undefined) === null);
    const sealed = sealContact({ phone: PHONE_RAW, email: EMAIL_RAW });
    assert.ok(!Buffer.from(sealed, 'base64').toString('latin1').includes(PHONE_RAW));
    assert.deepEqual(openContact(sealed), { phone: PHONE_RAW, email: EMAIL_RAW });
  });

  await check('request contact: the form is prefilled from the account e-mail and the latest request phone', async () => {
    await asStudent();
    const me = (await call('GET', '/api/me')).data.user;
    const defaults = await call('GET', '/api/me/request-contact');
    assert.equal(defaults.status, 200);
    assert.equal(defaults.data.email, me.email);
    assert.equal(defaults.data.phone, PHONE_RAW);
    assert.equal((await call('GET', '/api/me')).data.user.email, me.email, 'the account keeps its own e-mail');
    await asOther();
    const none = (await call('GET', '/api/me/request-contact')).data;
    assert.notEqual(none.phone, PHONE_RAW, 'another person is not prefilled with this phone');
    assert.deepEqual(Object.keys(none).sort(), ['email', 'phone']);
  });

  await check('request contact: only the student, staff who may view the request and teachers asked to sign can read it', async () => {
    await asOther();
    assert.equal((await call('GET', `/api/requests/${ctx.id}/contact`)).status, 404, 'another student');
    assert.equal((await call('GET', `/api/staff/requests/${ctx.id}/contact`)).status, 403);
    await asT1();
    assert.equal((await call('GET', `/api/teacher/requests/${ctx.id}/contact`)).status, 404, 'a teacher who was not asked');
    await asStaff();
    const staff = await call('GET', `/api/staff/requests/${ctx.id}/contact`);
    assert.equal(staff.status, 200);
    assert.deepEqual(staff.data.contact, { phone: PHONE_RAW, email: EMAIL_RAW });
    assert.equal((await call('GET', `/api/staff/requests/${ctx.id}`)).data.request.hasContact, true);
    await asAdmin();
    assert.equal((await call('GET', `/api/staff/requests/${ctx.id}/contact`)).status, 403, 'an admin account without request rights');
    await asStudent();
    const options = (await call('GET', '/api/me/signer-options')).data;
    const tagged = await call('POST', `/api/requests/${ctx.id}/signers`, { body: { userId: options.advisor.id, relation: 'advisor' } });
    assert.equal(tagged.status, 200, JSON.stringify(tagged.data));
    await asT1();
    const teacher = await call('GET', `/api/teacher/requests/${ctx.id}/contact`);
    assert.equal(teacher.status, 200);
    assert.deepEqual(teacher.data.contact, { phone: PHONE_RAW, email: EMAIL_RAW });
    assert.equal((await call('GET', `/api/teacher/requests/${ctx.id}`)).data.request.hasContact, true);
    await asT2();
    assert.equal((await call('GET', `/api/teacher/requests/${ctx.id}/contact`)).status, 404, 'another teacher');
    await asStaff2();
    const covered = await call('GET', `/api/staff/requests/${ctx.id}/contact`);
    assert.equal(covered.status, 200, 'staff of the student faculty');
    assert.equal((await call('GET', `/api/requests/${ctx.id}/contact`)).status, 404, 'staff are not the student');
  });

  await check('request contact: lists, exports, notifications and the audit log never carry the contact', async () => {
    await asStaff();
    const staffList = JSON.stringify((await call('GET', '/api/staff/requests')).data);
    const csv = String((await call('GET', '/api/staff/requests.csv')).data);
    const notes = JSON.stringify((await call('GET', '/api/notifications')).data);
    for (const [name, text] of [['staff list', staffList], ['csv', csv], ['notifications', notes]]) {
      assert.ok(!text.includes(PHONE_RAW) && !text.includes(EMAIL_RAW), `${name} has no contact`);
    }
    assert.ok(!csv.split('\n')[0].toLowerCase().includes('phone'), 'the export has no contact column');
    await asAdmin();
    const audit = JSON.stringify((await call('GET', '/api/admin/audit')).data) + String((await call('GET', '/api/admin/audit.csv')).data);
    assert.ok(!audit.includes(PHONE_RAW) && !audit.includes(EMAIL_RAW), 'the audit log has no contact');
    await asStudent();
    const history = JSON.stringify((await call('GET', `/api/requests/${ctx.id}`)).data.request.history);
    assert.ok(!history.includes(PHONE_RAW) && !history.includes(EMAIL_RAW), 'the history has no contact');
  });

  await check('request contact: requests made before contact was asked have none and keep working', async () => {
    await asStudent();
    const old = (await call('GET', '/api/requests')).data.requests.find((r) => !r.hasContact);
    assert.ok(old, 'a request without contact exists (the seed requests)');
    assert.equal(old.hasContact, false);
    const shown = await call('GET', `/api/requests/${old.id}/contact`);
    assert.equal(shown.status, 200);
    assert.equal(shown.data.contact, null);
    assert.equal((await call('GET', `/api/requests/${old.id}`)).status, 200);
    await asStaff();
    const staff = await call('GET', `/api/staff/requests/${old.id}/contact`);
    assert.equal(staff.status, 200);
    assert.equal(staff.data.contact, null);
    assert.equal((await call('GET', `/api/staff/requests/${old.id}`)).data.request.hasContact, false);
  });
}

module.exports = { requestContactChecks };
