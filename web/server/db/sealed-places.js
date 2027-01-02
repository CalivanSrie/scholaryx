// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const BATCH = 200;
const MARKED = /^(?:s1:)?U0NYRT[EFGHklmn]/;
const SHORTEST = 44;
const looksSealed = (v) => typeof v === 'string' && v.length >= SHORTEST && MARKED.test(v);

const PLACES = Object.freeze([
  { name: 'users.secret', kind: 'twoFactor', list: 'users', table: 'users', at: ['twoFactor', 'secret'], column: 'two_factor', path: ['secret'] },
  { name: 'users.pending', kind: 'twoFactor', list: 'users', table: 'users', at: ['twoFactor', 'pending'], column: 'two_factor', path: ['pending'] },
  { name: 'requests.contact', kind: 'files', list: 'requests', table: 'requests', at: ['contact'], column: 'contact' },
  { name: 'documents.snapshot', kind: 'files', list: 'issuedDocuments', table: 'issued_documents', at: ['snapshot'], column: 'snapshot' },
  { name: 'webhooks.secret', kind: 'files', list: 'webhooks', table: 'webhooks', at: ['secretSealed'], column: 'secret_sealed', versioned: true },
  { name: 'cases.fields', kind: 'files', list: 'cases', table: 'cases', at: ['payload', 'fields'], column: 'payload', path: ['fields'], type: 'docgen.certificate' },
  { name: 'records.sealed', kind: 'records', list: 'studentRecords', table: 'student_records', at: ['sealed'], column: 'sealed', id: 'user_id', key: 'userId', versioned: true },
  { name: 'record-changes.sealed', kind: 'records', list: 'recordChanges', table: 'record_changes', at: ['sealed'], column: 'sealed' },
  { name: 'advisor-notes.sealed', kind: 'records', list: 'advisorNotes', table: 'advisor_notes', at: ['sealed'], column: 'sealed', versioned: true },
  { name: 'appointments.topic', kind: 'records', list: 'advisorAppointments', table: 'advisor_appointments', at: ['topic'], column: 'topic', versioned: true, labelled: true },
  { name: 'absences.sealed', kind: 'records', list: 'absenceRequests', table: 'absence_requests', at: ['sealed'], column: 'data', path: ['sealed'], versioned: true },
  { name: 'assistance.sealed', kind: 'records', list: 'assistRequests', table: 'assist_requests', at: ['sealed'], column: 'data', path: ['sealed'], versioned: true },
  { name: 'assistance.ended', kind: 'records', list: 'assistRequests', table: 'assist_requests', at: ['endedSealed'], column: 'data', path: ['endedSealed'], versioned: true },
  { name: 'integrity.sealed', kind: 'records', list: 'integrityCases', table: 'integrity_cases', at: ['sealed'], column: 'data', path: ['sealed'], versioned: true },
  { name: 'integrity.statement', kind: 'records', list: 'integrityCases', table: 'integrity_cases', at: ['statement'], column: 'data', path: ['statement'], versioned: true },
  { name: 'integrity.outcome', kind: 'records', list: 'integrityCases', table: 'integrity_cases', at: ['outcome', 'sealed'], column: 'data', path: ['outcome', 'sealed'], versioned: true },
  { name: 'thesis-events.sealed', kind: 'records', list: 'thesisEvents', table: 'thesis_events', at: ['sealed'], column: 'data', path: ['sealed'], versioned: true },
  { name: 'privacy-requests.sealed', kind: 'records', list: 'privacyRequests', table: 'privacy_requests', at: ['sealed'], column: 'sealed', versioned: true },
  { name: 'privacy-requests.answer', kind: 'records', list: 'privacyRequests', table: 'privacy_requests', at: ['answerSealed'], column: 'answer_sealed', versioned: true },
  { name: 'scholarships.sealed', kind: 'records', list: 'scholarshipApplications', table: 'scholarship_applications', at: ['sealed'], column: 'sealed', versioned: true },
  { name: 'scholarships.reviews', kind: 'records', list: 'scholarshipApplications', table: 'scholarship_applications', at: ['reviews', '*', 'note'], column: 'reviews', path: ['*', 'note'], versioned: true },
].map((p) => Object.freeze({ id: 'id', key: 'id', path: null, type: '', versioned: false, labelled: false, ...p, table: `scx_${p.table}` })));

const placesOf = (kind) => PLACES.filter((p) => p.kind === kind);

function placeOf(name) {
  const place = PLACES.find((p) => p.name === name);
  if (!place) throw new TypeError(`no such place: ${name}`);
  return place;
}

const filled = (v) => v !== null && v !== undefined && v !== '';
const isBox = (v) => Boolean(v) && typeof v === 'object';
const stepIn = (box, key) => (isBox(box) && Object.hasOwn(box, key) ? box[key] : undefined);
const orderOf = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function sealedPlacesJson({ data, persist }) {
  const rowsOf = (place) => (Array.isArray(data[place.list]) ? data[place.list] : []).filter((r) => isBox(r) && (!place.type || r.type === place.type));

  function valuesOf(place, row) {
    const star = place.at.indexOf('*');
    if (star < 0) return [{ item: 0, value: place.at.reduce(stepIn, row) }];
    const list = place.at.slice(0, star).reduce(stepIn, row);
    return (Array.isArray(list) ? list : []).map((one, item) => ({ item, value: place.at.slice(star + 1).reduce(stepIn, one) }));
  }

  return {
    async listUnsealedValues({ place: name, after = null, limit = BATCH }) {
      const place = placeOf(name);
      const out = [];
      for (const row of rowsOf(place)) {
        const id = String(row[place.key]);
        for (const { item, value } of valuesOf(place, row)) {
          if (!filled(value) || looksSealed(value)) continue;
          if (after && (id < after.id || (id === after.id && item <= after.item))) continue;
          out.push({ id, item, value: typeof value === 'string' ? value : JSON.stringify(value) });
        }
      }
      return out.sort((a, b) => orderOf(a.id, b.id) || a.item - b.item).slice(0, limit);
    },

    async replaceUnsealedValues({ place: name, changes }) {
      const place = placeOf(name);
      let done = 0;
      const rows = new Map(rowsOf(place).map((r) => [String(r[place.key]), r]));
      for (const { id, item, from, to } of changes) {
        const row = rows.get(String(id));
        const steps = place.at.map((step) => (step === '*' ? item : step));
        const last = steps.pop();
        const box = row ? steps.reduce(stepIn, row) : null;
        if (!isBox(box) || box[last] !== from) continue;
        box[last] = to;
        if (place.versioned && Number.isInteger(row.version)) row.version += 1;
        done += 1;
      }
      if (done) await persist();
      return done;
    },
  };
}

function sealedPlacesPostgres({ rows }) {
  const PLAIN = (v) => `${v} <> '' AND NOT (length(left(${v}, ${SHORTEST})) = ${SHORTEST} AND left(${v}, ${SHORTEST}) ~ '${MARKED.source}')`;

  return {
    async listUnsealedValues({ place: name, after = null, limit = BATCH }) {
      const place = placeOf(name);
      const id = `t.${place.id} COLLATE "C"`;
      const type = place.type ? `t.type = '${place.type}' AND ` : '';
      const params = [after ? after.id : '', after ? after.item : -1, limit];
      if (place.path && place.path[0] === '*') {
        const v = `(x.r->>'${place.path[1]}')`;
        return rows(`SELECT t.${place.id} AS id, (x.n - 1)::int AS item, ${v} AS value
          FROM ${place.table} t CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t.${place.column}) = 'array' THEN t.${place.column} ELSE '[]'::jsonb END) WITH ORDINALITY AS x(r, n)
          WHERE ${type}${PLAIN(v)} AND (${id}, x.n - 1) > ($1, $2::int) ORDER BY ${id}, x.n LIMIT $3`, params);
      }
      const v = place.path ? `(t.${place.column} #>> '{${place.path.join(',')}}')` : `t.${place.column}`;
      return rows(`SELECT t.${place.id} AS id, 0 AS item, ${v} AS value FROM ${place.table} t
        WHERE ${type}${PLAIN(v)} AND (${id}, 0) > ($1, $2::int) ORDER BY ${id} LIMIT $3`, params);
    },

    async replaceUnsealedValues({ place: name, changes }) {
      const place = placeOf(name);
      let done = 0;
      const more = place.versioned ? ', version = version + 1' : '';
      for (const { id, item, from, to } of changes) {
        if (place.path) {
          const path = place.path.map((step) => (step === '*' ? String(item) : step));
          const made = await rows(`UPDATE ${place.table} SET ${place.column} = jsonb_set(${place.column}, $1::text[], to_jsonb($2::text), false)${more}
            WHERE ${place.id} = $3 AND ${place.column} #>> $1::text[] = $4 RETURNING 1`, [path, to, id, from]);
          done += made.length;
        } else {
          const made = await rows(`UPDATE ${place.table} SET ${place.column} = $1${more} WHERE ${place.id} = $2 AND ${place.column} = $3 RETURNING 1`, [to, id, from]);
          done += made.length;
        }
      }
      return done;
    },
  };
}

module.exports = { PLACES, BATCH, placesOf, looksSealed, sealedPlacesJson, sealedPlacesPostgres };
