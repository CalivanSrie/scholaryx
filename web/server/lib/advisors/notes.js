'use strict';

const vault = require('../vault');
const store = require('../records/store');
const R = require('./rules');

module.exports = function notes(svc) {
  const { db } = svc;

  svc.sealNote = (text) => store.seal({ text });
  svc.openNote = (sealed) => {
    const v = store.unseal(sealed);
    return typeof v.text === 'string' ? v.text : '';
  };
  svc.sealTopic = (text) => {
    if (!text) return '';
    if (vault.hasKey('records')) return `s1:${vault.sealText('records', text)}`;
    if (vault.refusesPlain('records', 'text')) throw svc.fail(503, 'records_key_missing');
    return `p1:${text}`;
  };
  svc.openTopic = (v) => {
    const s = String(v || '');
    if (s.startsWith('p1:')) {
      if (!vault.refusesPlain('records', 'text')) return s.slice(3);
      vault.plainRefused('records', 'text');
      return '';
    }
    if (!s.startsWith('s1:') || !vault.hasKey('records')) return '';
    try {
      return vault.openText('records', s.slice(3));
    } catch {
      return '';
    }
  };

  const editUntil = (n) => Date.parse(n.createdAt) + svc.config().noteEditDays * R.DAY;
  const noteOut = (n, user) => ({
    id: n.id, on: n.on, kind: n.kind, text: svc.openNote(n.sealed), shared: n.shared === true, appointmentId: n.appointmentId || null, version: n.version,
    createdAt: n.createdAt, updatedAt: n.updatedAt, editable: Boolean(user) && n.advisorId === user.id && svc.clock() <= editUntil(n),
  });

  const requireNotes = () => {
    if (!svc.notesOn()) throw svc.fail(404, 'not_found');
  };

  async function readNote(user, student, body, current = null) {
    const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
    const fields = {};
    const on = b.on === undefined && current ? current.on : b.on;
    const today = svc.today();
    if (!R.validDate(on)) fields.on = 'invalid';
    else if (on > today) fields.on = 'in_future';
    else if (on < R.addDays(today, -365) && !(current && on === current.on)) fields.on = 'too_old';
    const kind = b.kind === undefined && current ? current.kind : b.kind;
    if (!R.KINDS.includes(kind)) fields.kind = 'invalid';
    const text = b.text === undefined && current ? null : R.plain(b.text, 5000, true);
    if (text !== null && !text) fields.text = 'required';
    const shared = b.shared === undefined ? Boolean(current && current.shared) : b.shared;
    if (typeof shared !== 'boolean') fields.shared = 'invalid';
    let appointmentId = current ? current.appointmentId || null : null;
    if (b.appointmentId !== undefined && b.appointmentId !== null && b.appointmentId !== '') {
      const a = typeof b.appointmentId === 'string' && R.APPOINTMENT_ID.test(b.appointmentId) ? await db.getAdvisorAppointment(b.appointmentId) : null;
      if (!a || a.advisorId !== user.id || a.studentId !== student.id) fields.appointmentId = 'invalid';
      else appointmentId = a.id;
    } else if (b.appointmentId === null || b.appointmentId === '') appointmentId = null;
    if (Object.keys(fields).length) throw svc.invalid(fields);
    return { on, kind, text, shared, appointmentId };
  }

  svc.notesFor = async (user, userId, query) => {
    requireNotes();
    const student = await svc.adviseeOr404(user, userId);
    const { limit, offset } = svc.pageOf(query);
    const filter = { studentId: student.id, advisorId: user.id };
    const [list, total] = await Promise.all([db.listAdvisorNotes({ ...filter, limit, offset }), db.countAdvisorNotes(filter)]);
    return { items: list.map((n) => noteOut(n, user)), total };
  };

  svc.addNote = async (user, userId, body) => {
    requireNotes();
    const student = await svc.adviseeOr404(user, userId);
    const v = await readNote(user, student, body);
    const note = await db.saveAdvisorNote({
      studentId: student.id, advisorId: user.id, appointmentId: v.appointmentId, on: v.on, kind: v.kind, sealed: svc.sealNote(v.text), shared: v.shared,
    }, { expectedVersion: 0 });
    svc.audit({ action: 'advisor_note_added', name: `${student.id} ${note.id}` }, user);
    return { note: noteOut(note, user) };
  };

  svc.editNote = async (user, id, body) => {
    requireNotes();
    const note = typeof id === 'string' && R.NOTE_ID.test(id) ? await db.getAdvisorNote(id) : null;
    if (!note || note.advisorId !== user.id) throw svc.fail(404, 'not_found');
    const student = await svc.adviseeOr404(user, note.studentId);
    const version = svc.versionOf(body);
    if (!version) throw svc.invalid({ version: 'required' });
    if (svc.clock() > editUntil(note)) throw svc.fail(409, 'edit_closed');
    if (version !== note.version) throw svc.fail(409, 'note_changed');
    const v = await readNote(user, student, body, note);
    let saved;
    try {
      saved = await db.saveAdvisorNote({ ...note, on: v.on, kind: v.kind, shared: v.shared, appointmentId: v.appointmentId, sealed: v.text === null ? note.sealed : svc.sealNote(v.text) }, { expectedVersion: note.version });
    } catch (err) {
      if (svc.isConflict(err)) throw svc.fail(409, 'note_changed');
      throw err;
    }
    svc.audit({ action: 'advisor_note_changed', name: `${student.id} ${note.id}` }, user);
    return { note: noteOut(saved, user) };
  };

  svc.sharedNotesOf = async (student) => {
    if (!svc.notesOn()) return [];
    const list = await db.listAdvisorNotes({ studentId: student.id, shared: true, limit: 100 });
    const names = await svc.namesOf(list.map((n) => n.advisorId));
    return list.map((n) => ({ id: n.id, on: n.on, kind: n.kind, text: svc.openNote(n.sealed), by: { name: (names.get(n.advisorId) || {}).name || '' } }));
  };
};
