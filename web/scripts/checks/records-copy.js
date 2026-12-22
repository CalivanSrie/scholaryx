'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');

const FAKE_PG = `'use strict';
const fs = require('node:fs');
const Module = require('node:module');
class Client {
  async connect() {}
  async end() {}
  async query(text, params = []) {
    fs.appendFileSync(process.env.SCX_COPY_LOG, JSON.stringify({ text, params }) + '\\n');
    if (/count\\(\\*\\)/.test(text)) return { rows: [{ n: 0 }] };
    if (/information_schema\\.columns/.test(text)) return { rows: process.env.SCX_COPY_KIND === '1' ? [{ found: 1 }] : [] };
    return { rows: [] };
  }
}
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'pg' ? { Client } : load.call(this, request, ...rest);
};
`;
const AT = '2026-11-22T00:00:00.000Z';
const PHOTO = {
  id: 'photo-0001', userId: 'user-1', status: 'applied', storeId: 'stored', sha256: 'a', size: 1, width: 600, height: 800, avatarStoreId: 'square', avatarSha256: 'b',
  avatarSize: 1, crop: { x: 0, y: 0, size: 600 }, caseId: 'wf_case0001', createdAt: AT, decidedAt: AT, decidedBy: 'user-2',
};
const DATA = {
  users: [{ id: 'user-1', studentId: '64000001', email: 'one@example.org', name: 'One', directoryId: 'google:test|1' }],
  studentRecords: [{ userId: 'user-1', open: { 'name.en': 'One' }, sealed: 'SEALED-RECORD', version: 3, updatedAt: AT }],
  recordChanges: [{ id: 'rc_1', userId: 'user-1', kind: 'change', group: 'personal', fields: ['mobile'], sealed: 'SEALED-CHANGE', baseVersion: 2, baseHash: 'hash', caseId: 'wf_1', status: 'applied', createdBy: 'user-1', createdAt: AT, decidedAt: AT }],
  recordHistory: [{ id: 'history-1', userId: 'user-1', at: AT, by: 'user-2', action: 'applied', fields: ['mobile'], changeId: 'rc_1' }],
  recordViews: [{ id: 'view-1', recordUserId: 'user-1', viewerId: 'user-2', at: AT, what: 'record' }],
};
const TABLES = ['scx_student_records', 'scx_record_changes', 'scx_record_history', 'scx_record_views', 'scx_record_photos'];

function columnsIn(schema, table) {
  const body = new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\);`).exec(schema);
  assert.ok(body, table);
  return new Set(body[1].split('\n').map((line) => line.trim().split(/\s+/)[0]).filter(Boolean));
}

async function recordsCopyChecks({ check, root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-records-copy-'));
  const preload = path.join(tmp, 'fake-pg.js');
  fs.writeFileSync(preload, FAKE_PG);
  const schema = fs.readFileSync(path.join(root, 'server', 'db', 'schema.postgres.sql'), 'utf8');

  function copy(photo, kindColumn) {
    const from = path.join(tmp, 'db.json');
    const log = path.join(tmp, 'queries.log');
    fs.writeFileSync(from, JSON.stringify({ ...DATA, recordPhotos: [photo] }));
    fs.writeFileSync(log, '');
    let failed = '';
    try {
      execFileSync(process.execPath, ['-r', preload, path.join(root, 'scripts', 'json-to-postgres.js'), '--from', from, '--replace'], {
        cwd: root,
        encoding: 'utf8',
        stdio: 'pipe',
        windowsHide: true,
        env: {
          ...process.env, SCX_NO_DOTENV: '1', SCX_PRIVATE_DIR: path.join(tmp, 'private'), SCX_DB_URL: 'postgres://nobody@127.0.0.1:1/none',
          SCX_COPY_LOG: log, SCX_COPY_KIND: kindColumn ? '1' : '',
        },
      });
    } catch (err) {
      failed = String(err.stderr || err.message);
    }
    const queries = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    const into = (table) => {
      const found = queries.find((x) => new RegExp(`^INSERT INTO ${table} `).test(x.text));
      if (!found) return null;
      const columns = /\(([^)]*)\)/.exec(found.text)[1].split(',').map((c) => c.trim());
      assert.equal(columns.length, found.params.length, table);
      assert.equal(Math.max(...[...found.text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1]))), found.params.length, table);
      return { text: found.text, columns, row: Object.fromEntries(columns.map((c, i) => [c, found.params[i]])) };
    };
    return { failed, queries, into };
  }

  try {
    await check('records copy: json-to-postgres copies records, changes, history, views and photos once, and empties them with --replace', () => {
      const out = copy(PHOTO, false);
      assert.equal(out.failed, '');
      const truncate = out.queries.find((x) => x.text.startsWith('TRUNCATE')).text;
      for (const table of TABLES) {
        assert.match(truncate, new RegExp(`\\b${table}\\b`));
        const copied = out.into(table);
        assert.ok(copied, table);
        assert.match(copied.text, /ON CONFLICT \((id|user_id)\) DO NOTHING/);
        const known = columnsIn(schema, table);
        for (const column of copied.columns) assert.ok(known.has(column), `${table}.${column}`);
      }
      assert.equal(out.into('scx_student_records').row.sealed, 'SEALED-RECORD');
      assert.deepEqual([out.into('scx_record_changes').row.field_group, out.into('scx_record_changes').row.sealed], ['personal', 'SEALED-CHANGE']);
      assert.equal(out.into('scx_record_history').row.by_id, 'user-2');
      assert.equal(out.into('scx_record_views').row.what, 'record');
      assert.ok(!out.into('scx_record_photos').columns.includes('kind'), 'no kind column in this database');
      assert.equal(out.into('scx_users').row.directory_id, 'google:test|1', 'the link to the directory goes along');
      assert.equal(out.queries.at(-1).text, 'COMMIT');
    });

    await check('records copy: the kind of a photo request goes along when the database has the column, and is never lost without it', () => {
      assert.equal(copy({ ...PHOTO, kind: 'removal' }, true).into('scx_record_photos').row.kind, 'removal');
      assert.equal(copy(PHOTO, true).into('scx_record_photos').row.kind, 'photo');
      const refused = copy({ ...PHOTO, kind: 'removal' }, false);
      assert.match(refused.failed, /cannot keep yet/);
      assert.ok(refused.queries.some((x) => x.text === 'ROLLBACK') && !refused.queries.some((x) => x.text === 'COMMIT'));
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

module.exports = { recordsCopyChecks };
