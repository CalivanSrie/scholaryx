'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const PARSE_TABLE = [
  ['0', 0], ['0.0', 0], ['0.00', 0], ['0.01', 1], ['0.1', 10], ['1', 100], ['1.5', 150], ['1.50', 150], ['12.34', 1234], ['007.05', 705],
  ['1234.50', 123450], ['1,234.50', 123450], ['1,234', 123400], ['12,345,678.90', 1234567890], ['999,999,999.99', 99999999999], ['999999999.99', 99999999999],
  ['1 234.50', 123450], ['12 345 678', 1234567800], ['1 234.50', 123450], ['1 234,00', null], ['  42  ', 4200], ['\t42.1\n', 4210],
  ['', null], [' ', null], ['   ', null], ['.', null], ['.5', null], ['5.', null], ['5..0', null], ['1.2.3', null], ['1.234', null], ['0.001', null], ['1.999', null],
  ['12,34', null], ['1,2345', null], [',123', null], ['123,', null], ['1,,234', null], ['1,234,56', null], ['1234,567', null], ['1,234.5,6', null], ['1.234,50', null], ['1 234,50', null],
  ['1 2', null], ['12 34', null], ['1  234', null], ['1, 234', null], ['1 ,234', null], ['1,234 567', null], ['12. 50', null], ['12 .50', null],
  ['-1', null], ['+1', null], ['-0', null], ['+0.50', null], ['−1', null], ['1-', null], ['(1)', null],
  ['1e3', null], ['1E3', null], ['1e-2', null], ['1.5e2', null], ['0x10', null], ['0b1', null], ['0o7', null], ['Infinity', null], ['NaN', null], ['1_000', null],
  ['1000000000', null], ['1,000,000,000', null], ['1000000000.00', null], ['9999999999.99', null], [`${'9'.repeat(30)}`, null], [`1${'0'.repeat(400)}`, null], ['9007199254740993', null],
  ['฿100', null], ['100 THB', null], ['$1', null], ['๑๒๓', null], ['１２３', null], ['12a', null], ['a12', null], ['1 ', 100], [' 1', 100],
];
const NON_STRINGS = [12.5, 100, 0, -1, NaN, Infinity, null, undefined, true, false, {}, [], ['1'], { toString: () => '1' }, 10n, Symbol('x'), () => '1'];
const FLOAT_PATHS = [/parseFloat/, /toFixed/, /Math\.round/, /Number\(/, /\/\s*100\b/, /\*\s*0\.01/, /toPrecision/, /\+\s*text\b/];

function sameRules(serverText, clientText) {
  const lf = (text) => text.replace(/\r\n/g, '\n');
  const server = lf(serverText).replace("'use strict';\n\n", '').replace(/\nmodule\.exports = \{[^}]*\};\n$/, '\n');
  const client = lf(clientText).replace(/^export (const|function) /gm, '$1 ');
  return server.trim() === client.trim();
}

async function clientMoney(root) {
  const text = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'money.js'), 'utf8');
  return import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
}

function moneyUnitChecks(m, label) {
  assert.equal(m.MAX, 99999999999, `${label} MAX`);
  for (const [text, want] of PARSE_TABLE) assert.equal(m.parse(text), want, `${label} parse ${JSON.stringify(text)}`);
  for (const v of NON_STRINGS) assert.equal(m.parse(v), null, `${label} parse ${typeof v}`);
  for (const [text, want] of PARSE_TABLE) if (want !== null) assert.ok(Number.isSafeInteger(want) && m.isAmount(m.parse(text)), `${label} ${text} is an integer amount`);
  for (let s = 0; s < 100000; s += 37) assert.equal(m.parse(m.plain(s)), s, `${label} plain/parse round trip ${s}`);
  for (const s of [0, 1, 9, 10, 99, 100, 101, 12345, 99999999999, 99999999998]) assert.equal(m.parse(m.plain(s)), s, `${label} round trip ${s}`);

  for (const n of [0, 1, 100, 99999999999]) assert.equal(m.isAmount(n), true, `${label} isAmount ${n}`);
  for (const n of [-1, 100000000000, 0.5, 1.000001, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER, '100', null, undefined, 10n, true, [1], {}]) assert.equal(m.isAmount(n), false, `${label} isAmount ${String(n)}`);
  for (const n of [1, -1, 99999999999, -99999999999, 12345]) assert.equal(m.isSigned(n), true, `${label} isSigned ${n}`);
  for (const n of [0, -0, 100000000000, -100000000000, 0.5, -0.5, NaN, Infinity, '1', null, 1n]) assert.equal(m.isSigned(n), false, `${label} isSigned ${String(n)}`);

  assert.equal(m.plain(0), '0.00');
  assert.equal(m.plain(1), '0.01');
  assert.equal(m.plain(10), '0.10');
  assert.equal(m.plain(100), '1.00');
  assert.equal(m.plain(123450), '1234.50');
  assert.equal(m.plain(-123450), '-1234.50');
  assert.equal(m.plain(-5), '-0.05');
  assert.equal(m.plain(99999999999), '999999999.99');
  for (const bad of [0.5, 100000000000, -100000000000, NaN, '100', null, undefined, 1n]) assert.throws(() => m.plain(bad), RangeError, `${label} plain ${String(bad)}`);

  assert.equal(m.format(123450, 'USD', 'en'), '$1,234.50');
  assert.equal(m.format(99999999999, 'USD', 'en'), '$999,999,999.99', 'the largest amount keeps every satang');
  assert.equal(m.format(1, 'THB', 'en').replace(/\s/g, ' '), 'THB 0.01');
  assert.ok(m.format(123450, 'THB', 'th').includes('1,234.50'));
  assert.ok(m.format(123450, 'EUR', 'de').includes('1.234,50'));
  assert.ok(m.format(5, 'GBP', 'not a language!').includes('0.05'), 'a bad language falls back to English');
  for (const bad of ['JPY', 'VND', 'KRW', 'thb', 'XXX', '', null, undefined]) assert.throws(() => m.format(100, bad, 'en'), RangeError, `${label} format ${String(bad)}`);
  assert.throws(() => m.format(0.5, 'THB', 'en'), RangeError);

  assert.deepEqual([...m.CURRENCIES], ['THB', 'USD', 'EUR', 'GBP', 'SGD', 'MYR', 'CNY', 'AUD', 'HKD', 'PHP', 'INR', 'IDR']);
  assert.ok(Object.isFrozen(m.CURRENCIES));
  for (const code of m.CURRENCIES) for (const lang of ['en', 'th']) assert.ok(m.format(123401, code, lang).includes('1,234.01'), `${code} ${lang} shows both decimals`);
  assert.ok(m.format(150, 'IDR', 'id').includes('1,50'), 'IDR keeps its two decimals even where the local display has none');
  for (const code of ['JPY', 'VND', 'KRW', 'BHD', 'KWD']) assert.equal(m.CURRENCIES.includes(code), false, `${code} is not offered`);

  assert.equal(m.sum([]), 0);
  assert.equal(m.sum([1, 2, 3]), 6);
  assert.equal(m.sum([99999999999, -99999999999, 5]), 5);
  assert.equal(m.sum([Number.MAX_SAFE_INTEGER, -1]), Number.MAX_SAFE_INTEGER - 1);
  for (const bad of [[0.1, 0.2], [1, '2'], [1, null], [NaN], [Infinity], [1n], [Number.MAX_SAFE_INTEGER, 1], [-Number.MAX_SAFE_INTEGER, -1]]) assert.throws(() => m.sum(bad), RangeError, `${label} sum ${String(bad)}`);
  for (const bad of [null, undefined, '1,2', 5, { length: 1, 0: 1 }]) assert.throws(() => m.sum(bad), RangeError, `${label} sum ${String(bad)}`);
}

function refused(fn, field) {
  return assert.rejects(fn, (err) => err instanceof TypeError && err.code === 'invalid_credit' && err.field === field, field);
}

async function feeCreditChecks(check) {
  const fc = require('../../server/lib/fee-credits');
  const on = { features: { on: () => true } };
  const off = { features: { on: (k) => k !== 'fees' } };
  const good = () => ({ idemKey: 'sch|saw_0123456789abcdef', studentId: 'u_student', termId: '2569-1', amountSatang: 1500000, source: 'scholarship', sourceRef: 'saw_0123456789abcdef', by: 'u_finance' });
  const calls = [];
  const state = new Map();
  const sink = {
    grant: async (ctx, a) => {
      calls.push(['grant', a]);
      if (!state.has(a.idemKey)) state.set(a.idemKey, { creditId: 'fc_1', status: 'applied', appliedSatang: Math.min(a.amountSatang, 1000000) });
      return state.get(a.idemKey);
    },
    withdraw: async (ctx, a) => {
      calls.push(['withdraw', a]);
      const s = state.get(a.idemKey);
      if (!s) return null;
      s.status = 'withdrawn';
      return { creditId: s.creditId, status: 'withdrawn', extra: 'dropped' };
    },
    status: async (ctx, key) => {
      calls.push(['status', key]);
      return state.has(key) ? { ...state.get(key), secret: 'dropped' } : null;
    },
  };

  try {
    await check('fee credits: with no sink or with fees off every call answers null and nothing reaches the sink; bad input throws first', async () => {
      fc.dropCreditSink();
      assert.equal(await fc.grantCredit(on, good()), null);
      assert.equal(await fc.withdrawCredit(on, { idemKey: good().idemKey, by: 'u_finance', reason: 'ineligible' }), null);
      assert.equal(await fc.creditStatus(on, good().idemKey), null);
      fc.useCreditSink(sink);
      for (const ctx of [off, {}, null, undefined, { features: null }, { features: { on: 'yes' } }]) {
        assert.equal(await fc.grantCredit(ctx, good()), null);
        assert.equal(await fc.withdrawCredit(ctx, { idemKey: good().idemKey, by: 'u_finance', reason: 'left' }), null);
        assert.equal(await fc.creditStatus(ctx, good().idemKey), null);
      }
      assert.equal(calls.length, 0);
      await refused(() => fc.grantCredit(off, { ...good(), amountSatang: 0.5 }), 'amountSatang');
      await refused(() => fc.grantCredit(on, undefined), 'idemKey');
    });

    await check('fee credits: every argument is checked before the sink is called', async () => {
      const bad = {
        idemKey: ['', 'sch', 'sch|short', 'SCH|saw_0123456789', 's|saw_0123456789', 'toolongpfx|saw_0123456789', 'sch|saw 0123456789', `sch|${'a'.repeat(121)}`, 'sch|saw_0123456789\n', 12345678901, null],
        studentId: ['', 'a b', 'x'.repeat(81), null, 5, '../etc'],
        termId: ['', 'a b', null, 2569],
        amountSatang: [0, -1, 0.5, 100000000000, '100', null, NaN, Infinity, 1n],
        source: ['', 'award', 'Scholarship', null],
        sourceRef: ['', 'a/b', null],
        by: ['', null, 'a b'],
      };
      for (const [field, values] of Object.entries(bad)) for (const v of values) await refused(() => fc.grantCredit(on, { ...good(), [field]: v }), field);
      for (const v of bad.idemKey) await refused(() => fc.withdrawCredit(on, { idemKey: v, by: 'u_finance', reason: 'left' }), 'idemKey');
      for (const v of ['', 'Left', 'a', 'has space', 'x'.repeat(41), null, 5]) await refused(() => fc.withdrawCredit(on, { idemKey: good().idemKey, by: 'u_finance', reason: v }), 'reason');
      for (const v of bad.idemKey) await refused(() => fc.creditStatus(on, v), 'idemKey');
      assert.equal(calls.length, 0);
      assert.equal(await fc.grantCredit(on, { ...good(), amountSatang: 99999999999 }) !== null, true, 'the largest amount is allowed');
      state.clear();
      calls.length = 0;
    });

    await check('fee credits: a registered sink gets clean arguments and its answers are reduced to the agreed shape', async () => {
      const g = await fc.grantCredit(on, good());
      assert.deepEqual(g, { creditId: 'fc_1', status: 'applied', appliedSatang: 1000000 });
      assert.deepEqual(calls[0], ['grant', good()]);
      assert.deepEqual(await fc.grantCredit(on, good()), g, 'the same key gives the first answer');
      assert.deepEqual(await fc.creditStatus(on, good().idemKey), g);
      assert.equal(await fc.creditStatus(on, 'sch|saw_unknown0000'), null);
      assert.deepEqual(await fc.withdrawCredit(on, { idemKey: good().idemKey, by: 'u_finance', reason: 'ineligible' }), { creditId: 'fc_1', status: 'withdrawn' });
      assert.deepEqual(await fc.creditStatus(on, good().idemKey), { creditId: 'fc_1', status: 'withdrawn', appliedSatang: 1000000 });
      assert.equal(await fc.withdrawCredit(on, { idemKey: 'sch|saw_unknown0000', by: 'u_finance', reason: 'left' }), null);
    });

    await check('fee credits: a throw from the sink is passed on and a malformed sink answer is refused', async () => {
      const boom = Object.assign(new Error('db down'), { code: 'db_down' });
      fc.useCreditSink({ grant: async () => { throw boom; }, withdraw: async () => { throw boom; }, status: async () => { throw boom; } });
      await assert.rejects(() => fc.grantCredit(on, good()), (e) => e === boom);
      await assert.rejects(() => fc.withdrawCredit(on, { idemKey: good().idemKey, by: 'u_finance', reason: 'left' }), (e) => e === boom);
      await assert.rejects(() => fc.creditStatus(on, good().idemKey), (e) => e === boom);
      const answers = [null, {}, { creditId: '', status: 'applied', appliedSatang: 0 }, { creditId: 'fc_1', status: 'paid', appliedSatang: 0 }, { creditId: 'fc_1', status: 'applied', appliedSatang: 0.5 },
        { creditId: 'fc_1', status: 'applied', appliedSatang: -1 }, { creditId: 'fc_1', status: 'applied', appliedSatang: 1500001 }, 'fc_1'];
      for (const answer of answers) {
        fc.useCreditSink({ grant: async () => answer, withdraw: async () => answer, status: async () => answer });
        await assert.rejects(() => fc.grantCredit(on, good()), (e) => e.code === 'credit_sink_invalid', JSON.stringify(answer));
        if (answer !== null && answer.appliedSatang !== 1500001) await assert.rejects(() => fc.creditStatus(on, good().idemKey), (e) => e.code === 'credit_sink_invalid', JSON.stringify(answer));
      }
      fc.useCreditSink({ grant: sink.grant, withdraw: async () => ({ creditId: 'fc_1', status: 'applied' }), status: sink.status });
      await assert.rejects(() => fc.withdrawCredit(on, { idemKey: good().idemKey, by: 'u_finance', reason: 'left' }), (e) => e.code === 'credit_sink_invalid');
      assert.throws(() => fc.useCreditSink({ grant: () => null }), /needed/);
      assert.throws(() => fc.useCreditSink(), /needed/);
    });
  } finally {
    fc.dropCreditSink();
  }
}

async function graduationHookChecks(check, root) {
  const hooks = require('../../server/lib/graduation/hooks');
  const { t3World } = require('./graduation');
  const w = await t3World(root);
  const { db, ids, user, graduation: g } = w;
  const query = () => new URLSearchParams();
  const rules = await db.getCurriculumRules('cur-gd');
  const setHours = async (activityHours) => {
    const cur = await db.getCurriculumRules('cur-gd');
    await db.saveCurriculumRules({ ...cur, activityHours, updatedBy: 'check' }, { expectedVersion: cur.version });
  };
  const keys = ['w0hours', 'w0hours_b'];
  const linkKeys = ['w0link_a', 'w0link_b', 'w0link_c', 'w0link_d', 'w0link_e', 'w0link_f', 'w0link_bad', 'w0link_throw', 'w0link_off'];
  let minutes = async () => 0;
  const quiet = { log: console.log, warn: () => {} };
  try {
    await check('graduation hooks: the activity line appears only with activityHours > 0 and a hook whose system is on; hours are whole hours from minutes', async () => {
      await setHours(5);
      assert.equal((await g.me(await user('student'), query())).summary.activities, null, 'no hook, no line');
      const before = (await g.me(await user('student'), query())).digest;
      hooks.useActivityHours({ key: 'w0hours', feature: 'activities', minutes: async (a) => minutes(a) });
      let seen = null;
      minutes = async (a) => { seen = a; return 299; };
      const me = await g.me(await user('student'), query());
      assert.deepEqual(me.summary.activities, { required: 5, done: 4, passed: false });
      assert.equal(seen.studentId, ids.student);
      assert.equal(me.summary.passed, false);
      assert.equal(me.digest, before, 'the digest does not change');
      minutes = async () => 300;
      assert.deepEqual((await g.me(await user('student'), query())).summary.activities, { required: 5, done: 5, passed: true });
      minutes = async () => 100000;
      assert.deepEqual((await g.me(await user('student'), query())).summary.activities, { required: 5, done: 1666, passed: true });
      w.off.add('activities');
      try {
        assert.equal((await g.me(await user('student'), query())).summary.activities, null, 'activities off, no line');
      } finally {
        w.off.delete('activities');
      }
      await setHours(0);
      assert.equal((await g.me(await user('student'), query())).summary.activities, null, 'no hours required, no line');
      await setHours(5);
      const staff = await g.studentFor(await user('registrar'), ids.student, query());
      assert.deepEqual(staff.summary.activities, { required: 5, done: 1666, passed: true });
    });

    await check('graduation hooks: a failing or wrong hour count shows the line as not passed with check_failed', async () => {
      const warn = console.warn;
      console.warn = () => {};
      try {
        for (const bad of [async () => { throw new Error('down'); }, async () => 12.5, async () => -1, async () => '300', async () => null, async () => Number.MAX_SAFE_INTEGER, async () => NaN]) {
          minutes = bad;
          const me = await g.me(await user('student'), query());
          assert.deepEqual(me.summary.activities, { required: 5, done: 0, passed: false, code: 'check_failed' });
          assert.equal(me.summary.passed, false);
        }
      } finally {
        console.warn = warn;
      }
      assert.equal(await hooks.activitiesFor({ db, features: { on: () => true }, log: quiet }, { studentId: ids.student, required: 0 }), null);
      assert.equal(await hooks.activitiesFor({ db, features: { on: () => true }, log: quiet }, { studentId: ids.student, required: 1.5 }), null);
      assert.throws(() => hooks.useActivityHours({ key: 'Bad Key', minutes: async () => 0 }), /needed/);
      assert.throws(() => hooks.useActivityHours({ key: 'w0hours_b' }), /needed/);
    });

    await check('graduation hooks: the student sees up to three clean links from the link hooks; staff views carry none', async () => {
      const mk = (href, label = { en: `Link ${href}`, th: `ลิงก์ ${href}` }) => async () => ({ href, label });
      let seen = null;
      hooks.useGraduationLink({ key: 'w0link_bad', feature: 'fees', link: async () => ({ href: '//evil.example/x', label: { en: 'x', th: 'x' } }) });
      hooks.useGraduationLink({ key: 'w0link_throw', feature: 'fees', link: async () => { throw new Error('down'); } });
      const warn = console.warn;
      console.warn = () => {};
      try {
        assert.deepEqual((await g.me(await user('student'), query())).links, []);
        hooks.useGraduationLink({ key: 'w0link_off', feature: 'scholarships', link: mk('/off') });
        hooks.useGraduationLink({ key: 'w0link_a', feature: 'fees', link: async (a) => { seen = a; return { href: '/fees#graduation', label: { en: 'Graduation fee invoice', th: 'ใบแจ้งยอดค่าแจ้งสำเร็จการศึกษา' }, extra: 1 }; } });
        for (const [key, link] of [['w0link_b', async () => ({ href: 'javascript:alert(1)', label: { en: 'x' } })], ['w0link_c', async () => ({ href: '/no-label' })], ['w0link_d', mk('/fees#graduation')], ['w0link_e', mk('/two')]]) {
          hooks.useGraduationLink({ key, feature: 'fees', link });
        }
        w.off.add('scholarships');
        try {
          const me = await g.me(await user('student'), query());
          assert.deepEqual(me.links, [{ href: '/fees#graduation', label: { en: 'Graduation fee invoice', th: 'ใบแจ้งยอดค่าแจ้งสำเร็จการศึกษา' } }, { href: '/two', label: { en: 'Link /two', th: 'ลิงก์ /two' } }]);
          assert.equal(seen.studentId, ids.student);
          assert.ok('application' in seen);
        } finally {
          w.off.delete('scholarships');
        }
        hooks.useGraduationLink({ key: 'w0link_f', feature: 'fees', link: mk('/three') });
        const all = await g.me(await user('student'), query());
        assert.deepEqual(all.links.map((l) => l.href), ['/off', '/fees#graduation', '/two'], 'at most three links, in hook order');
        w.off.add('fees');
        try {
          assert.deepEqual((await g.me(await user('student'), query())).links, [{ href: '/off', label: { en: 'Link /off', th: 'ลิงก์ /off' } }]);
        } finally {
          w.off.delete('fees');
        }
        const staff = await g.studentFor(await user('registrar'), ids.student, query());
        assert.equal('links' in staff, false);
      } finally {
        console.warn = warn;
      }
      assert.equal(hooks.cleanLink({ href: '/ok', label: { en: 'A'.repeat(300) } }).label.th.length, 120);
      assert.equal(hooks.cleanLink({ href: '/ok', label: 'text' }), null);
      assert.equal(hooks.cleanLink({ href: 'https://x.example/', label: { en: 'x' } }), null);
      assert.throws(() => hooks.useGraduationLink({ key: 'w0link_x' }), /needed/);
    });
  } finally {
    for (const k of keys) hooks.dropActivityHours(k);
    for (const k of linkKeys) hooks.dropGraduationLink(k);
    await setHours(rules.activityHours || 0).catch(() => {});
    if (typeof w.close === 'function') await w.close();
  }
}

async function moneyChecks({ check, root }) {
  await check('money: the server and page helpers are the same code with the same parse table, MAX, signed rule, plain text, format and sum', async () => {
    const serverText = fs.readFileSync(path.join(root, 'server', 'lib', 'money.js'), 'utf8');
    const clientText = fs.readFileSync(path.join(root, 'public', 'js', 'core', 'money.js'), 'utf8');
    assert.ok(sameRules(serverText, clientText), 'public/js/core/money.js has the same rules as server/lib/money.js');
    moneyUnitChecks(require('../../server/lib/money'), 'server');
    moneyUnitChecks(await clientMoney(root), 'page');
  });

  await check('money: no float path in the money helpers (no parseFloat, toFixed, Math.round, Number() or division by 100) and no imports', async () => {
    for (const file of [path.join(root, 'server', 'lib', 'money.js'), path.join(root, 'public', 'js', 'core', 'money.js'), path.join(root, 'server', 'lib', 'fee-credits.js')]) {
      const text = fs.readFileSync(file, 'utf8');
      for (const re of FLOAT_PATHS) assert.equal(re.test(text), false, `${path.basename(file)} ${re}`);
      assert.equal(/\/\/|\/\*/.test(text.replace(/\/\^[^\n]*\$\//g, '').replace(/'[^'\n]*'/g, "''")), false, `${path.basename(file)} has no comments`);
    }
    for (const file of [path.join(root, 'server', 'lib', 'money.js'), path.join(root, 'public', 'js', 'core', 'money.js')]) {
      const text = fs.readFileSync(file, 'utf8');
      assert.equal(/\brequire\(|^import /m.test(text), false, `${path.basename(file)} has no dependencies`);
    }
  });

  await feeCreditChecks(check);
  await graduationHookChecks(check, root);
}

module.exports = { moneyChecks, PARSE_TABLE };
