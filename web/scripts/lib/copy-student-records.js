'use strict';

const time = (value) => value || null;
const json = (value) => (value === null || value === undefined ? null : JSON.stringify(value));

async function photoKindColumn(q) {
  const { rows } = await q(
    "SELECT 1 AS found FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'scx_record_photos' AND column_name = 'kind'",
  );
  return rows.length > 0;
}

async function copyPhotos({ q, data, count }) {
  const photos = data.recordPhotos || [];
  if (!photos.length) return;
  const withKind = await photoKindColumn(q);
  for (const p of photos) {
    const kind = p.kind || 'photo';
    if (!withKind && kind !== 'photo') throw new Error(`Record photo ${p.id} is of the kind "${kind}", which this database cannot keep yet. Update the program first.`);
    const columns = ['id', 'user_id', 'status', 'store_id', 'sha256', 'size', 'width', 'height', 'avatar_store_id', 'avatar_sha256', 'avatar_size', 'crop', 'case_id', 'created_at', 'decided_at', 'decided_by'];
    const values = [p.id, p.userId, p.status || 'pending', p.storeId || '', p.sha256 || '', Number(p.size) || 0, Number(p.width) || 0, Number(p.height) || 0,
      p.avatarStoreId || '', p.avatarSha256 || '', Number(p.avatarSize) || 0, json(p.crop), p.caseId || '', p.createdAt || new Date().toISOString(), time(p.decidedAt), p.decidedBy || ''];
    if (withKind) {
      columns.push('kind');
      values.push(kind);
    }
    const marks = columns.map((column, i) => `$${i + 1}${column === 'crop' ? '::jsonb' : ''}`);
    await q(`INSERT INTO scx_record_photos (${columns.join(', ')}) VALUES (${marks.join(', ')}) ON CONFLICT (id) DO NOTHING`, values);
    count('student record photos');
  }
}

async function copyStudentRecords({ q, data, count }) {
  for (const r of data.studentRecords || []) {
    await q(`INSERT INTO scx_student_records (user_id, open, sealed, version, updated_at)
             VALUES ($1, $2::jsonb, $3, $4, coalesce($5::timestamptz, now())) ON CONFLICT (user_id) DO NOTHING`,
    [r.userId, json(r.open || {}), r.sealed || '', Number(r.version) || 0, time(r.updatedAt)]);
    count('student records');
  }
  for (const c of data.recordChanges || []) {
    await q(`INSERT INTO scx_record_changes (id, user_id, kind, field_group, fields, sealed, base_version, base_hash, case_id, status, created_by, created_at, decided_at)
             VALUES ($1, $2, $3, $4, $5::text[], $6, $7, $8, $9, $10, $11, coalesce($12::timestamptz, now()), $13::timestamptz) ON CONFLICT (id) DO NOTHING`,
    [c.id, c.userId, c.kind, c.group, c.fields || [], c.sealed || '', Number(c.baseVersion) || 0, c.baseHash || '', c.caseId || null, c.status || 'pending',
      c.createdBy || '', time(c.createdAt), time(c.decidedAt)]);
    count('student record changes');
  }
  for (const h of data.recordHistory || []) {
    await q(`INSERT INTO scx_record_history (id, user_id, at, by_id, action, fields, change_id)
             VALUES ($1, $2, coalesce($3::timestamptz, now()), $4, $5, $6::text[], $7) ON CONFLICT (id) DO NOTHING`,
    [h.id, h.userId, time(h.at), h.by || '', h.action, h.fields || [], h.changeId || null]);
    count('student record history');
  }
  for (const v of data.recordViews || []) {
    await q(`INSERT INTO scx_record_views (id, record_user_id, viewer_id, at, what)
             VALUES ($1, $2, $3, coalesce($4::timestamptz, now()), $5) ON CONFLICT (id) DO NOTHING`,
    [v.id, v.recordUserId, v.viewerId, time(v.at), v.what]);
    count('student record views');
  }
  await copyPhotos({ q, data, count });
}

module.exports = { copyStudentRecords };
