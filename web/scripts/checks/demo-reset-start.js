'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { hostWorld, setEnv } = require('./site-host-fixes');
const { bangkokAt, withClock } = require('./demo-reset-hour');

const FLAG = 'SCX_DEMO_RESET_ON_START';

function auditText(w) {
  try {
    return fs.readFileSync(path.join(w.real.privateDir, 'admin-audit.log'), 'utf8');
  } catch {
    return '';
  }
}

const resetsIn = (w) => auditText(w).split('"action":"demo_reset"').length - 1;

async function addRequestUser(w, studentId) {
  const db = w.host.current().db;
  await db.createUser({ studentId, email: `${studentId}@demo.example`, name: `Visitor ${studentId}`, passwordHash: 'x' });
}

async function runWith(value, w, fn) {
  const restore = setEnv({ [FLAG]: value });
  try {
    await w.start();
    await fn();
  } finally {
    await w.host.close();
    restore();
  }
}

const demoUsers = (w) => (JSON.parse(fs.readFileSync(w.demo.json, 'utf8')).users || []).map((u) => u.studentId);

async function demoResetStartChecks({ check, root }) {
  await check('demo reset at start: with SCX_DEMO_RESET_ON_START=1 every start in demo mode puts the demo data, files and sign-ins back to the starting copy before the site opens; unset or any other value keeps the data', async () => {
    await withClock(bangkokAt(3, 30), () => hostWorld(root, { mode: 'demo' }, async (w) => {
      await runWith(undefined, w, async () => {
        assert.ok(w.up('demo'));
        await addRequestUser(w, 'visitor-1');
      });
      assert.deepEqual(demoUsers(w), ['visitor-1']);
      await runWith(undefined, w, async () => {
        assert.ok(w.up('demo'));
      });
      assert.deepEqual(demoUsers(w), ['visitor-1'], 'without the setting a restart keeps the demo data');
      await runWith('yes', w, async () => {
        assert.ok(w.up('demo'));
      });
      assert.deepEqual(demoUsers(w), ['visitor-1'], 'only 1 turns the reset on');
      assert.equal(resetsIn(w), 0);
      fs.mkdirSync(w.demo.uploads, { recursive: true });
      fs.writeFileSync(path.join(w.demo.uploads, 'visitor-upload.txt'), 'left by a visitor');
      fs.writeFileSync(path.join(w.demo.privateDir, 'sessions.json'), JSON.stringify({ old: { userId: 'visitor-1' } }));
      await runWith('1', w, async () => {
        assert.ok(w.up('demo'), 'the demo opens after the reset');
        assert.deepEqual(demoUsers(w), [], 'the demo data is the starting copy');
        assert.deepEqual(await w.host.current().db.listUsers({ limit: 100 }), [], 'the open site sees the starting copy');
      });
      assert.equal(fs.existsSync(path.join(w.demo.uploads, 'visitor-upload.txt')), false, 'visitor files are gone');
      assert.equal(fs.existsSync(path.join(w.demo.privateDir, 'sessions.json')), false, 'demo sign-ins from before do not carry over');
      assert.ok(fs.existsSync(path.join(w.demo.privateDir, 'sessions.reset')), 'sign-ins kept elsewhere are ended too');
      assert.equal(resetsIn(w), 1, 'the reset is in the change history');
      assert.match(auditText(w), /"name":"start"/);
      assert.equal(w.sm.readState().demoResetOn, w.sm.bangkokDay().day);
      assert.ok(fs.existsSync(path.join(w.demo.snapshot, 'db.json')), 'the starting copy is kept');
    }));
  });

  await check('demo reset at start: a reset asked for before the stop is counted as done by the reset at start', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      w.sm.writeState({ resetPending: true, resetRequestedAt: '2026-01-01T00:00:00.000Z', resetRequestedBy: 'owner' });
      await runWith('1', w, async () => {
        assert.ok(w.up('demo'));
      });
      assert.equal(w.sm.readState().resetPending, false);
      assert.equal(resetsIn(w), 1, 'one reset, not two');
    });
  });

  await check('demo reset at start: in real mode, also when locked to real, SCX_DEMO_RESET_ON_START=1 touches neither the real data nor the demo data', async () => {
    for (const lock of ['', 'real']) {
      await hostWorld(root, { mode: 'real', lock }, async (w) => {
        const realText = JSON.stringify({ users: [{ id: 'u-real', studentId: 'real-1', email: 'real-1@uni.example', name: 'Real', role: 'student', active: true, passwordHash: 'x' }] });
        fs.writeFileSync(w.real.json, realText);
        const demoText = JSON.stringify({ users: [{ id: 'u-demo', studentId: 'visitor-9', email: 'v9@demo.example', name: 'Visitor', role: 'student', active: true, passwordHash: 'x' }] });
        fs.writeFileSync(w.demo.json, demoText);
        fs.writeFileSync(path.join(w.real.privateDir, 'sessions.json'), '{"keep":1}');
        await runWith('1', w, async () => {
          assert.ok(w.up('real'));
        });
        assert.equal(fs.readFileSync(w.demo.json, 'utf8'), demoText, `demo data untouched (lock ${lock || 'none'})`);
        assert.deepEqual(JSON.parse(fs.readFileSync(w.real.json, 'utf8')).users.map((u) => u.studentId), ['real-1'], 'real data untouched');
        assert.equal(fs.readFileSync(path.join(w.real.privateDir, 'sessions.json'), 'utf8'), '{"keep":1}', 'real sign-ins untouched');
        assert.equal(resetsIn(w), 0);
      });
    }
  });

  await check('demo reset at start: a demo folder that is not the demo set is refused before anything is removed, and the real data stays as it is', async () => {
    await hostWorld(root, { mode: 'demo', lock: 'demo' }, async (w) => {
      const realText = JSON.stringify({ users: [{ id: 'u-real', studentId: 'real-1', email: 'real-1@uni.example', name: 'Real', role: 'student', active: true, passwordHash: 'x' }] });
      fs.writeFileSync(w.real.json, realText);
      fs.writeFileSync(w.demo.json, JSON.stringify({ users: [{ id: 'u-v', studentId: 'visitor-2', email: 'v2@demo.example', name: 'V', role: 'student', active: true, passwordHash: 'x' }] }));
      const restore = setEnv({ SCX_UPLOAD_DIR: w.demo.privateDir });
      try {
        await runWith('1', w, async () => {});
      } finally {
        restore();
      }
      assert.equal(fs.readFileSync(w.real.json, 'utf8'), realText);
      assert.deepEqual(demoUsers(w), ['visitor-2'], 'nothing was reset into a folder shared with the real set');
      assert.equal(resetsIn(w), 0);
    });
  });
}

if (require.main === module) {
  const results = [];
  const check = async (name, fn) => {
    try {
      await fn();
      results.push(['ok', name]);
    } catch (err) {
      results.push(['FAIL', `${name} — ${err.stack || err.message}`]);
    }
  };
  demoResetStartChecks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { demoResetStartChecks };
