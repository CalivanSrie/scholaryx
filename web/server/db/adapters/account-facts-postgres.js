// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

module.exports = function accountFactsPostgres({ rows }) {
  const toFacts = (r) => ({
    id: r.id, studentId: r.student_id, email: r.email, name: r.name, faculty: r.faculty || '', role: r.role, directoryId: r.directory_id || null, signedUp: r.signed_up === true,
    advisorId: r.advisor_id || null, advisorRecords: r.advisor_records || null, orgUnitId: r.org_unit_id || null, roles: Array.isArray(r.user_roles) ? r.user_roles : [],
    withheld: Array.isArray(r.withheld) ? r.withheld : [], confirmed: Array.isArray(r.confirmed) ? r.confirmed : [], createdAt: r.created_at, active: r.active !== false,
    staffFaculties: Array.isArray(r.staff_faculties) ? r.staff_faculties : null, mustChangePassword: r.must_change_password === true, invited: r.invited === true, hasPassword: r.has_password === true,
    twoFactor: { enabled: r.two_factor_on === true },
  });

  return {
    async listAccountFacts({ role = '', roleId = '', active, afterId = '', limit = 1000 } = {}) {
      const params = [String(afterId || '')];
      const where = ['u.id COLLATE "C" > $1 COLLATE "C"'];
      if (role) where.push(`u.role = $${params.push(String(role))}`);
      if (roleId) where.push(`EXISTS (SELECT 1 FROM scx_user_roles x WHERE x.user_id = u.id AND x.role_id = $${params.push(String(roleId))})`);
      if (active !== undefined) where.push(`u.active = $${params.push(Boolean(active))}`);
      return (await rows(`SELECT u.id, u.student_id, u.email, u.name, u.faculty, u.role, u.directory_id, u.signed_up, u.advisor_id, u.advisor_records, u.org_unit_id, u.withheld, u.confirmed,
          u.created_at, u.active, u.staff_faculties, u.must_change_password, u.invited_at IS NOT NULL AS invited, u.password_hash <> '' AS has_password,
          coalesce(u.two_factor->>'enabled' = 'true', false) AS two_factor_on,
          coalesce((SELECT jsonb_agg(jsonb_build_object('roleId', ur.role_id, 'scopeUnitId', ur.scope_unit_id) ORDER BY ur.role_id, ur.scope_unit_id)
                    FROM scx_user_roles ur WHERE ur.user_id = u.id), '[]'::jsonb) AS user_roles
        FROM scx_users u WHERE ${where.join(' AND ')} ORDER BY u.id COLLATE "C" LIMIT $${params.push(Math.max(0, Math.min(5000, Math.floor(Number(limit) || 0))))}`, params)).map(toFacts);
    },

    async twoFactorSecrets({ startsWith, limit = 20 }) {
      return (await rows(`SELECT s FROM scx_users u, LATERAL (VALUES (u.two_factor->>'secret'), (u.two_factor->>'pending')) AS x(s)
        WHERE u.two_factor IS NOT NULL AND starts_with(s, $1) LIMIT $2`, [String(startsWith), Math.max(0, Math.floor(Number(limit) || 0))])).map((r) => r.s);
    },
  };
};
