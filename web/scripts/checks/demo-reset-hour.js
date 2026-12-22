'use strict';

const { spawnSync } = require('node:child_process');
const path = require('node:path');
const assert = require('node:assert/strict');
const { hostWorld, setEnv } = require('./site-host-fixes');

const HOUR = 3600 * 1000;

function bangkokAt(hour, minute) {
  const real = Date.now();
  const d = new Date(real);
  const target = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hour - 7, minute);
  return target - real;
}

async function withClock(delta, fn) {
  const realNow = Date.now;
  Date.now = () => realNow.call(Date) + delta;
  try {
    return await fn();
  } finally {
    Date.now = realNow;
  }
}

async function startOnce(w) {
  const restore = setEnv({ SCX_DEMO_RESET_ON_START: '1' });
  try {
    await w.start();
    assert.ok(w.up('demo'));
  } finally {
    await w.host.close();
    restore();
  }
}

async function demoResetHourChecks({ check, root }) {
  await check('demo reset hour: a reset at start between midnight and 03:00 in Bangkok does not mark the day as reset, so the 03:00 reset of that night still runs', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      const delta = bangkokAt(1, 30);
      await withClock(delta, () => startOnce(w));
      const state = w.sm.readState();
      assert.equal(state.demoResetOn, '', 'the day is not marked as reset before 03:00');
      const at0305 = Date.now() + delta + 95 * 60 * 1000;
      assert.equal(w.sm.bangkokDay(at0305).hour, 3);
      assert.equal(w.sm.nightlyDue(state, at0305), true, 'the 03:00 reset of that night is due');
    });
  });

  await check('demo reset hour: a reset at start after 03:00 in Bangkok marks the day as reset, so the nightly reset does not run again that day', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      const delta = bangkokAt(3, 30);
      await withClock(delta, () => startOnce(w));
      const state = w.sm.readState();
      const now = Date.now() + delta;
      assert.equal(state.demoResetOn, w.sm.bangkokDay(now).day);
      assert.equal(w.sm.nightlyDue(state, now + HOUR), false);
    });
  });

  await check('demo reset hour: npm run site-mode -- reset with no server running between midnight and 03:00 in Bangkok does not mark the day as reset, and after 03:00 it does', async () => {
    await hostWorld(root, { mode: 'demo' }, async (w) => {
      const cliReset = (delta) => spawnSync(process.execPath, ['--require', path.join(__dirname, 'clock-shift.js'), 'scripts/site-mode.js', 'reset'], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          SCX_NO_DOTENV: '1',
          SCX_DB_ADAPTER: 'json',
          SCX_JSON_FILE: w.config.database.json.file,
          SCX_TEST_CLOCK_SHIFT: String(delta),
        },
      });
      w.sm.writeState({ resetPending: true, resetRequestedAt: '2026-01-01T00:00:00.000Z' });
      const early = bangkokAt(1, 30);
      const first = cliReset(early);
      assert.equal(first.status, 0, first.stderr || first.stdout);
      assert.match(first.stdout, /back to its starting copy/);
      let state = w.sm.readState();
      assert.equal(state.demoResetOn, '', 'the day is not marked as reset before 03:00');
      assert.equal(state.resetPending, false, 'the asked-for reset is done');
      assert.equal(w.sm.nightlyDue(state, Date.now() + early + 95 * 60 * 1000), true, 'the 03:00 reset of that night is due');
      const late = bangkokAt(3, 30);
      const second = cliReset(late);
      assert.equal(second.status, 0, second.stderr || second.stdout);
      state = w.sm.readState();
      assert.equal(state.demoResetOn, w.sm.bangkokDay(Date.now() + late).day, 'after 03:00 the day is marked as reset');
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
  demoResetHourChecks({ check, root: path.join(__dirname, '..', '..') }).then(() => {
    for (const [m, n] of results) console.log(`${m === 'ok' ? 'ok  ' : 'FAIL'} ${n}`);
    process.exitCode = results.some(([m]) => m !== 'ok') ? 1 : 0;
  });
}

module.exports = { demoResetHourChecks, bangkokAt, withClock };
