'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const assert = require('node:assert/strict');

const PAGE_PROBES = [
  { limit: 5, offset: 1e19 },
  { limit: 1e21, offset: 0 },
  { limit: -1, offset: -5 },
  { limit: 'x', offset: 'y' },
  { limit: Infinity, offset: Infinity },
  { limit: 2.5, offset: 1.5 },
];
const RANGE_ERRORS = new Set(['22003', '22P02', '2201W', '2201X']);
const LISTED = /^(list|count|search|signUpsOf|attendanceOf|studentsFor|announcementAudience|feeChainStudents)/;

function schemaFile(root, name) {
  return fs.readFileSync(path.join(root, 'server', 'db', name), 'utf8');
}

function constraintAdds(sql) {
  const out = new Map();
  for (const m of sql.matchAll(/ALTER TABLE\s+(\S+)\s+ADD CONSTRAINT\s+(\S+)\s+CHECK\s*\(([\s\S]*?)\)\s*(NOT VALID)?\s*;/g)) {
    const key = `${m[1]} ${m[2]}`;
    if (!out.has(key)) out.set(key, []);
    out.get(key).push({ notValid: Boolean(m[4]) });
  }
  return out;
}

function withFakePg(root, fn) {
  const resolved = require.resolve('pg', { paths: [path.join(root, 'server', 'db', 'adapters')] });
  const before = require.cache[resolved];
  const sent = [];
  const answer = (text, params) => {
    sent.push({ text: String(text), params: Array.isArray(params) ? params : [] });
    return Promise.resolve({ rows: [], rowCount: 0 });
  };
  class Pool {
    on() {
      return this;
    }
    query(text, params) {
      return answer(text, params);
    }
    async connect() {
      return { query: answer, release() {} };
    }
    async end() {}
  }
  const fake = new Module(resolved);
  fake.exports = { Pool, Client: Pool };
  fake.loaded = true;
  require.cache[resolved] = fake;
  return Promise.resolve()
    .then(() => fn(sent))
    .finally(() => {
      if (before) require.cache[resolved] = before;
      else delete require.cache[resolved];
    });
}

function badPageParams(sent) {
  const bad = [];
  for (const q of sent) {
    if (!/\b(LIMIT|OFFSET)\b/i.test(q.text)) continue;
    for (const p of q.params) {
      if (typeof p === 'number' && !(Number.isSafeInteger(p) && p >= 0)) bad.push(p);
      if (p === 'x' || p === 'y') bad.push(p);
    }
  }
  return bad;
}

async function probeLists(db, names) {
  const out = [];
  for (const name of names) {
    for (const probe of PAGE_PROBES) {
      try {
        await db[name]({ ...probe });
      } catch (err) {
        if (err && RANGE_ERRORS.has(err.code)) out.push(`${name} ${JSON.stringify(probe)} ${err.code}`);
      }
    }
  }
  return out;
}

const listNames = (db) => Object.keys(db).filter((k) => typeof db[k] === 'function' && LISTED.test(k)).sort();

async function dataParityChecks({ check, root }) {
  const { createDb, ConflictError } = require('../../server/db');

  await check('data parity (schema): a check constraint added again later in the schema file is added NOT VALID before its last version, so a re-run never fails on rows the later version allows', async () => {
    for (const name of ['schema.postgres.sql', 'schema.admissions.postgres.sql']) {
      for (const [key, adds] of constraintAdds(schemaFile(root, name))) {
        adds.slice(0, -1).forEach((a, i) => assert.ok(a.notValid, `${name}: ${key} add #${i + 1} of ${adds.length} must be NOT VALID`));
        assert.equal(adds[adds.length - 1].notValid, false, `${name}: the last ${key} must check every row`);
      }
    }
  });

  await check('data parity (paging): every PostgreSQL list sends LIMIT and OFFSET as whole numbers from 0, whatever page numbers it is given (huge, negative, text, Infinity, fractions)', async () => {
    await withFakePg(root, async (sent) => {
      const createPg = require('../../server/db/adapters/postgres');
      const db = await createPg({ url: 'postgres://fake@127.0.0.1:1/fake', autoUpgrade: false }, { root });
      const names = listNames(db);
      assert.ok(names.length > 100, `only ${names.length} list methods`);
      const bad = [];
      for (const name of names) {
        for (const probe of PAGE_PROBES) {
          sent.length = 0;
          await Promise.resolve().then(() => db[name]({ ...probe })).catch(() => null);
          for (const p of badPageParams(sent)) bad.push(`${name} ${JSON.stringify(probe)} → ${p}`);
        }
      }
      assert.deepEqual(bad, []);
      const createAdm = require('../../server/db/admissions/admissions-postgres');
      const adm = await createAdm({ url: 'postgres://fake@127.0.0.1:1/fake', autoUpgrade: false }, { ConflictError });
      const admBad = [];
      for (const name of listNames(adm)) {
        for (const probe of PAGE_PROBES) {
          sent.length = 0;
          await Promise.resolve().then(() => adm[name]({ ...probe })).catch(() => null);
          for (const p of badPageParams(sent)) admBad.push(`${name} ${JSON.stringify(probe)} → ${p}`);
        }
      }
      assert.deepEqual(admBad, []);
    });
  });

  await check('data parity (paging): the json adapter answers the same page probes without an error, and an offset past the end is an empty page', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scx-parity-'));
    const db = await createDb({ adapter: 'json', json: { file: path.join(tmp, 'db.json'), seed: require('../lib/fixtures').SAMPLE_SEED } }, { root });
    assert.deepEqual(await probeLists(db, listNames(db)), []);
    assert.deepEqual(await db.listCourses({ limit: 5, offset: 1e19 }), []);
  });

  if (process.env.SCX_DB_ADAPTER !== 'postgres' || !process.env.SCX_DB_URL) return;
  const pg = require('pg');
  const { loadConfig } = require('../../server/lib/config');
  const config = { ...loadConfig().database, adapter: 'postgres' };
  const opts = config.postgres || {};
  const ssl = opts.ssl ? { rejectUnauthorized: opts.sslRejectUnauthorized !== false } : false;

  await check('data parity (postgres): no list method fails with a number error on odd page numbers, and a huge offset gives the same empty page as json', async () => {
    const db = await createDb(config, { root });
    assert.deepEqual(await probeLists(db, listNames(db)), []);
    for (const name of ['listCourses', 'listSections', 'listAllRequests', 'listMessages', 'listCases', 'listFeeItems', 'listIssues']) {
      assert.deepEqual(await db[name]({ limit: 5, offset: 1e19 }), [], name);
    }
    if (process.env.SCX_ADMISSIONS_DB_URL) {
      const adm = await require('../../server/db/admissions/admissions-postgres')({ url: process.env.SCX_ADMISSIONS_DB_URL, ssl: opts.ssl, sslRejectUnauthorized: opts.sslRejectUnauthorized, autoUpgrade: false }, { ConflictError });
      try {
        assert.deepEqual(await probeLists(adm, listNames(adm)), []);
      } finally {
        await adm.close();
      }
    }
  });

  await check('data parity (postgres): the schema file runs again on a database that already holds advising and scholarship grade views', async () => {
    const client = new pg.Client({ connectionString: process.env.SCX_DB_URL, ssl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("INSERT INTO scx_grade_views (id, student_id, viewer_id, what) VALUES ('gv-parity-a', 'parity-s', 'parity-v', 'advising'), ('gv-parity-s', 'parity-s', 'parity-v', 'scholarship')");
      await client.query(schemaFile(root, 'schema.postgres.sql'));
      const { rows } = await client.query("SELECT what FROM scx_grade_views WHERE id LIKE 'gv-parity-%' ORDER BY what");
      assert.deepEqual(rows.map((r) => r.what), ['advising', 'scholarship']);
      const con = await client.query("SELECT convalidated FROM pg_constraint WHERE conname = 'scx_grade_views_what_check'");
      assert.equal(con.rows[0].convalidated, true);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      await client.end();
    }
  });
}

module.exports = { dataParityChecks };
