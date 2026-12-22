'use strict';

/**
 * Sending email (optional). Off until the university gives an SMTP server in .env:
 *   SCX_SMTP_URL=smtps://user:password@smtp.example.ac.th:465     (TLS from the start)
 *   SCX_SMTP_URL=smtp://user:password@smtp.example.ac.th:587      (STARTTLS, required)
 *   SCX_MAIL_FROM="Scholaryx <no-reply@example.ac.th>"
 * Plain text, or plain text plus an HTML version (server/lib/mail-layout.js), UTF-8 (Thai works).
 * No outside packages: a small SMTP client below.
 * Sending never blocks or fails a request: mail goes out in the background and failures are logged.
 * Test servers may set SCX_SMTP_INSECURE=1 to allow a server without TLS (never on a real site).
 * Limits, so a public site cannot be used to flood a mailbox or get the sender marked as spam:
 *   SCX_MAIL_MAX_PER_HOUR           all emails together (default 100)
 *   SCX_MAIL_MAX_PER_ADDRESS        to one address (default 10 an hour)
 *   SCX_MAIL_MAX_PER_SENDER         caused by one signed-in person (send(msg, { actor })), default 20 an hour,
 *                                   checked before the limit of all emails so one person cannot use that up
 *   SCX_MAIL_MAX_PER_STAFF          the same for a person working as staff or admin (send(msg, { actor, staff: true })),
 *                                   default 200 an hour: handling requests sends a student a notice each time
 *   SCX_MAIL_MAX_ACCOUNT_PER_HOUR   "forgot password" links (send(msg, { pool: 'account' })), default 100: an
 *                                   allowance of their own (in all and per address), so other mail never uses it up
 *   SCX_MAIL_MAX_SECURITY_PER_HOUR  notices that protected access was paused or a sign-in source changed
 *                                   (send(msg, { pool: 'security' })), default 30: an allowance of their own (in all
 *                                   and per address) that may also use what is left of the general one. One that
 *                                   cannot go out now waits in a queue in the private folder (at most 5 per address,
 *                                   3 days) and is tried again every 5 minutes and at start, within the same limits
 * Emails over a limit are not sent; the reason is logged. The first time in an hour that all emails, or one person,
 * reach the limit is also told to onLimit listeners (mail-notices writes it to the change history).
 */

const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const tls = require('node:tls');
const os = require('node:os');
const crypto = require('node:crypto');
const { createRateLimiter } = require('./rate-limit');
const { sweepEvery } = require('./timers');

const TIMEOUT_MS = 20000;
const QUEUE_MAX = 2000;
const QUEUE_PRIORITY_MAX = 500;
const QUEUE_PER_ADDRESS = 5;
const QUEUE_DAYS = 3;
const RETRY_MS = 5 * 60e3;
const BACKOFF_MAX_MS = 6 * 3600e3;
const QUEUE_BOUNCES = 3;
const LIMITS = new Set(['mail_limit_hour', 'mail_limit_address', 'mail_limit_sender']);

function parseUrl(raw) {
  if (!raw) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    console.warn('[mail] SCX_SMTP_URL is not a valid address; email is off');
    return null;
  }
  if (u.protocol !== 'smtp:' && u.protocol !== 'smtps:') {
    console.warn('[mail] SCX_SMTP_URL must start with smtp:// or smtps://; email is off');
    return null;
  }
  return {
    host: u.hostname,
    port: Number(u.port) || (u.protocol === 'smtps:' ? 465 : 587),
    secure: u.protocol === 'smtps:',
    user: decodeURIComponent(u.username || ''),
    pass: decodeURIComponent(u.password || ''),
  };
}

/** =?UTF-8?B?...?= for headers with Thai, plain when ASCII. Strips line breaks (header injection). */
function headerText(s) {
  const clean = String(s || '').replace(/[\r\n]+/g, ' ').slice(0, 300);
  return /^[\x20-\x7e]*$/.test(clean) ? clean : `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function address(s) {
  const clean = String(s || '').replace(/[\r\n<>]/g, '').trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? clean : '';
}

/** Talks SMTP over one socket: send a line, wait for the reply code. */
function session(socket) {
  let buffer = '';
  let waiting = null;
  const onData = (chunk) => {
    buffer += chunk.toString('utf8');
    // A full reply ends with a line "250 text" (code + space), after any "250-text" lines.
    const m = buffer.match(/(?:^|\r\n)(\d{3}) [^\r\n]*\r\n$/);
    if (m && waiting) {
      const reply = { code: Number(m[1]), text: buffer };
      buffer = '';
      const w = waiting;
      waiting = null;
      w.resolve(reply);
    }
  };
  const onError = (err) => {
    if (!waiting) return;
    const w = waiting;
    waiting = null;
    w.reject(err);
  };
  const onClose = () => onError(new Error('SMTP connection closed'));
  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);
  const read = () => new Promise((resolve, reject) => {
    waiting = { resolve, reject };
  });
  return {
    read,
    /** `label` names the step in errors instead of the line itself, so a password never reaches the logs. */
    async cmd(line, expect, label = String(line).split(' ')[0]) {
      if (line !== null) socket.write(`${line}\r\n`);
      const reply = await read();
      if (!expect.includes(reply.code)) throw Object.assign(new Error(`SMTP ${reply.code} after "${label}": ${reply.text.trim().slice(0, 200)}`), { smtp: reply.code });
      return reply;
    },
    detach: () => {
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    },
  };
}

function connect(cfg, insecure) {
  return new Promise((resolve, reject) => {
    const opts = { host: cfg.host, port: cfg.port, servername: cfg.host, rejectUnauthorized: !insecure };
    const socket = cfg.secure ? tls.connect(opts) : net.connect(opts);
    socket.setTimeout(TIMEOUT_MS, () => socket.destroy(new Error('SMTP timed out')));
    socket.once(cfg.secure ? 'secureConnect' : 'connect', () => resolve(socket));
    socket.once('error', reject);
  });
}

const base64Lines = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');

/** The body and its headers: plain text alone, or plain text and HTML as two versions of one message. */
function mimeBody(text, html) {
  if (!html) return { headers: ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64'], body: base64Lines(text) };
  const boundary = `scx-${crypto.randomUUID()}`;
  const part = (type, content) => [`--${boundary}`, `Content-Type: ${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', base64Lines(content)].join('\r\n');
  return {
    headers: [`Content-Type: multipart/alternative; boundary="${boundary}"`],
    body: [part('text/plain', text), part('text/html', html), `--${boundary}--`].join('\r\n'),
  };
}

async function deliver(cfg, { from, to, subject, text, html = '' }, insecure) {
  let socket = await connect(cfg, insecure);
  let stage = 'server';
  try {
    let s = session(socket);
    await s.cmd(null, [220]);
    const helo = os.hostname().replace(/[^\w.-]/g, '') || 'scholaryx';
    let ehlo = await s.cmd(`EHLO ${helo}`, [250]);
    if (!cfg.secure) {
      if (/STARTTLS/i.test(ehlo.text)) {
        await s.cmd('STARTTLS', [220]);
        s.detach();
        socket = await new Promise((resolve, reject) => {
          const up = tls.connect({ socket, servername: cfg.host, rejectUnauthorized: !insecure }, () => resolve(up));
          up.once('error', reject);
        });
        s = session(socket);
        ehlo = await s.cmd(`EHLO ${helo}`, [250]);
      } else if (!insecure) {
        throw new Error('the SMTP server does not offer STARTTLS; refusing to send passwords and mail in clear text');
      }
    }
    if (cfg.user) {
      const b64 = (v) => Buffer.from(v, 'utf8').toString('base64');
      // PLAIN when offered (some services accept only that), LOGIN otherwise.
      if (/^250[ -]AUTH[ =][^\r\n]*\bPLAIN\b/im.test(ehlo.text)) {
        await s.cmd(`AUTH PLAIN ${b64(`\0${cfg.user}\0${cfg.pass}`)}`, [235], 'AUTH PLAIN');
      } else {
        await s.cmd('AUTH LOGIN', [334]);
        await s.cmd(b64(cfg.user), [334], 'AUTH LOGIN user');
        await s.cmd(b64(cfg.pass), [235], 'AUTH LOGIN password');
      }
    }
    const fromAddr = address(from.match(/<([^>]+)>/) ? from.match(/<([^>]+)>/)[1] : from);
    await s.cmd(`MAIL FROM:<${fromAddr}>`, [250]);
    stage = 'recipient';
    await s.cmd(`RCPT TO:<${to}>`, [250, 251]);
    stage = 'content';
    await s.cmd('DATA', [354]);
    const fromName = from.includes('<') ? from.slice(0, from.indexOf('<')).trim().replace(/^"|"$/g, '') : '';
    const mime = mimeBody(text, html);
    const message = [
      `From: ${fromName ? `${headerText(fromName)} ` : ''}<${fromAddr}>`,
      `To: <${to}>`,
      `Subject: ${headerText(subject)}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomUUID()}@${fromAddr.split('@')[1] || 'scholaryx'}>`,
      'MIME-Version: 1.0',
      ...mime.headers,
      'Auto-Submitted: auto-generated',
      '',
      mime.body,
      '.',
    ].join('\r\n');
    await s.cmd(message, [250]);
    stage = 'sent';
    await s.cmd('QUIT', [221]).catch(() => {});
  } catch (err) {
    if (stage === 'recipient') {
      err.recipient = true;
      err.permanent = err.smtp >= 500;
    } else if (stage === 'content' && err.smtp) {
      err.recipient = true;
      err.content = true;
    }
    throw err;
  } finally {
    socket.destroy();
  }
}

/**
 * @returns {{ enabled: boolean, send(msg: { to, subject, text }, opts?): void, sendNow(msg, opts?): Promise<void>, onLimit(fn): void }}
 */
function createQueue(file, report = () => {}) {
  const valid = (i) => i && typeof i.id === 'string' && typeof i.at === 'string' && i.msg && typeof i.msg.to === 'string';
  const keyOf = (i) => i.msg.to.toLowerCase();
  const share = (i) => i.priority === true;
  const lone = (i) => i.refused === true || i.alone === true;
  let items = [];
  if (file) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      items = Array.isArray(saved.items) ? saved.items.filter(valid) : [];
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn(`[mail] the queue of notices could not be read: ${err.message}`);
    }
  }
  function save() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ items }), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      console.warn(`[mail] the queue of notices could not be saved: ${err.message}`);
    }
  }
  return {
    list: () => items,
    units() {
      const by = new Map();
      const list = [];
      items.forEach((item, i) => {
        const to = keyOf(item);
        let unit = lone(item) ? null : by.get(to);
        if (!unit) {
          unit = { to, i, priority: false, items: [] };
          list.push(unit);
          if (!lone(item)) by.set(to, unit);
        }
        unit.items.push(item);
        if (share(item)) unit.priority = true;
      });
      return list.sort((a, b) => Number(b.priority) - Number(a.priority) || a.i - b.i);
    },
    add(msg, priority = false) {
      const to = msg.to.toLowerCase();
      if (items.filter((i) => keyOf(i) === to && share(i) === priority && i.refused !== true).length >= QUEUE_PER_ADDRESS) {
        report({ to, reason: 'full' });
        return false;
      }
      const own = items.filter((i) => share(i) === priority);
      if (own.length >= (priority ? QUEUE_PRIORITY_MAX : QUEUE_MAX)) {
        const sizes = new Map();
        const first = new Map();
        for (const i of own) {
          if (i.refused !== true && !first.has(keyOf(i))) first.set(keyOf(i), i);
          sizes.set(keyOf(i), (sizes.get(keyOf(i)) || 0) + 1);
        }
        let out = null;
        for (const i of own) {
          if (first.get(keyOf(i)) === i) continue;
          if (!out || sizes.get(keyOf(i)) > sizes.get(keyOf(out))) out = i;
        }
        if (!out) {
          report({ to, reason: 'full' });
          return false;
        }
        items = items.filter((i) => i !== out);
        report({ to: keyOf(out), reason: 'evicted' });
      }
      items.push({ id: crypto.randomUUID(), at: new Date().toISOString(), tries: 0, ...(priority ? { priority: true } : {}), msg });
      save();
      return true;
    },
    drop(ids) {
      items = items.filter((i) => !ids.includes(i.id));
      save();
    },
    expire(now = Date.now()) {
      const keep = items.filter((i) => Date.parse(i.at) > now - QUEUE_DAYS * 24 * 3600e3);
      if (keep.length === items.length) return;
      const gone = items.filter((i) => !keep.includes(i));
      items = keep;
      save();
      for (const i of gone) report({ to: keyOf(i), reason: 'expired', bounces: Number(i.bounces) || 0 });
    },
    save,
  };
}

function createMailer(env = process.env, { onlyDomain = null, queueFile = '', onDrop = null } = {}) {
  const cfg = parseUrl(env.SCX_SMTP_URL);
  const restricted = onlyDomain !== null;
  const allowedDomain = restricted ? String(onlyDomain || '').trim().toLowerCase().replace(/^@/, '') : '';
  let held = 0;
  const from = String(env.SCX_MAIL_FROM || (cfg && cfg.user && cfg.user.includes('@') ? cfg.user : '')).trim();
  const insecure = env.SCX_SMTP_INSECURE === '1';
  const limit = (raw, fallback) => (/^\d+$/.test(String(raw || '').trim()) ? Number(raw) : fallback);
  const max = {
    general: limit(env.SCX_MAIL_MAX_PER_HOUR, 100),
    account: limit(env.SCX_MAIL_MAX_ACCOUNT_PER_HOUR, 100),
    sender: limit(env.SCX_MAIL_MAX_PER_SENDER, 20),
    staff: limit(env.SCX_MAIL_MAX_PER_STAFF, 200),
    security: limit(env.SCX_MAIL_MAX_SECURITY_PER_HOUR, 30),
  };
  // Keyed "<pool>" and "<pool>:<address>", so each pool counts on its own.
  const total = createRateLimiter({ max: (pool) => max[pool], windowMinutes: 60 });
  const perAddress = createRateLimiter({ max: limit(env.SCX_MAIL_MAX_PER_ADDRESS, 10), windowMinutes: 60 });
  const perSender = { sender: createRateLimiter({ max: max.sender, windowMinutes: 60 }), staff: createRateLimiter({ max: max.staff, windowMinutes: 60 }) };
  const told = createRateLimiter({ max: 1, windowMinutes: 60 });
  const listeners = [];
  const enabled = Boolean(cfg && address(from.match(/<([^>]+)>/) ? from.match(/<([^>]+)>/)[1] : from)) && (!restricted || Boolean(allowedDomain));
  if (cfg && !enabled && !restricted) console.warn('[mail] set SCX_MAIL_FROM to the sender address; email is off');

  /** Once an hour for each limit (and each person): to the console and the listeners. */
  function reached(event) {
    if (told.take(`${event.limit}:${event.pool}:${event.staff ? 'staff:' : ''}${event.actor || ''}`)) return;
    const setting = event.limit === 'sender' ? (event.staff ? 'SCX_MAIL_MAX_PER_STAFF' : 'SCX_MAIL_MAX_PER_SENDER')
      : event.pool === 'account' ? 'SCX_MAIL_MAX_ACCOUNT_PER_HOUR' : event.pool === 'security' ? 'SCX_MAIL_MAX_SECURITY_PER_HOUR' : 'SCX_MAIL_MAX_PER_HOUR';
    const who = event.limit === 'sender' ? `one ${event.staff ? 'staff member' : 'person'} (${event.actor})` : event.pool === 'account' ? '"forgot password" emails'
      : event.pool === 'security' ? 'security notices' : 'all emails';
    console.warn(`[mail] ${who} reached the limit of ${event.max} an hour; more are not sent this hour (${setting})`);
    for (const fn of listeners) {
      try {
        fn(event);
      } catch (err) {
        console.warn(`[mail] could not report the limit: ${err.message}`);
      }
    }
  }

  /**
   * opts.actor  id of the signed-in person whose action caused this email (their own allowance, checked first);
   *             opts.actorName only names them in the report of a limit
   * opts.staff  true when that person works as staff or admin: SCX_MAIL_MAX_PER_STAFF instead of SCX_MAIL_MAX_PER_SENDER
   * opts.pool   'account' for "forgot password" (an allowance of its own), otherwise the general one
   */
  async function sendNow({ to, subject, text, html = '' }, { actor = '', actorName = '', staff = false, pool = 'general' } = {}) {
    const rcpt = address(to);
    if (!enabled || !rcpt) return;
    if (restricted && rcpt.toLowerCase().split('@').pop() !== allowedDomain) {
      held += 1;
      return;
    }
    const kind = pool === 'account' || pool === 'security' ? pool : 'general';
    const sender = actor ? String(actor) : '';
    const addressKey = `${kind}:${rcpt.toLowerCase()}`;
    if (perAddress.isBlocked(addressKey)) throw new Error('mail_limit_address');
    const budget = staff === true ? 'staff' : 'sender';
    if (sender && kind !== 'security' && perSender[budget].take(sender)) {
      reached({ limit: 'sender', pool: kind, max: max[budget], actor: sender, actorName: String(actorName || ''), ...(budget === 'staff' ? { staff: true } : {}) });
      throw new Error('mail_limit_sender');
    }
    let counted = kind;
    if (total.take(kind)) {
      if (kind !== 'security' || total.take('general')) {
        reached({ limit: 'hour', pool: kind, max: max[kind] });
        throw new Error('mail_limit_hour');
      }
      counted = 'general';
    }
    perAddress.hit(addressKey);
    try {
      await deliver(cfg, { from, to: rcpt, subject, text, html }, insecure);
    } catch (err) {
      if (kind === 'security') {
        total.undo(counted);
        perAddress.undo(addressKey);
      }
      throw err;
    }
  }

  const hide = (to) => String(to).replace(/^([^@])[^@]*@/, '$1***@');
  function tell({ to, reason, bounces = 0 }) {
    if (typeof onDrop !== 'function') return;
    try {
      onDrop({ to: hide(to), bounces, reason });
    } catch (err) {
      console.warn(`[mail] a dropped or refused notice could not be reported: ${err.message}`);
    }
  }
  const merged = (list) => (list.length === 1 ? list[0].msg : {
    to: list[0].msg.to,
    subject: list[0].msg.subject,
    text: list.map((i) => i.msg.text).join('\n\n----------\n\n'),
    html: '',
  });

  const queue = createQueue(enabled ? queueFile : '', tell);
  let pumping = null;
  let again = false;

  async function drain() {
    do {
      again = false;
      queue.expire();
      const now = Date.now();
      for (const unit of queue.units()) {
        const batch = unit.items;
        if (batch.some((i) => i.next && Date.parse(i.next) > now)) continue;
        try {
          await sendNow(merged(batch), { pool: 'security' });
          queue.drop(batch.map((i) => i.id));
        } catch (err) {
          if (err.message === 'mail_limit_address') continue;
          if (LIMITS.has(err.message)) break;
          for (const item of batch) item.tries += 1;
          if (!err.recipient) {
            queue.save();
            console.warn(`[mail] a notice waits to be tried again: ${err.message}`);
            break;
          }
          const hidden = hide(unit.to);
          let left = batch;
          if (err.content) {
            if (batch.length > 1) {
              for (const item of batch) item.alone = true;
              queue.save();
              continue;
            }
            if (!batch[0].refused) {
              batch[0].refused = true;
              tell({ to: unit.to, reason: 'refused', bounces: Number(batch[0].bounces) || 0 });
            }
          } else if (err.permanent) {
            for (const item of batch) item.bounces = (Number(item.bounces) || 0) + 1;
            const gone = batch.filter((i) => i.bounces >= QUEUE_BOUNCES);
            if (gone.length) {
              queue.drop(gone.map((i) => i.id));
              for (const item of gone) tell({ to: unit.to, reason: 'bounced', bounces: item.bounces });
              console.warn(`[mail] ${gone.length} notice(s) to ${hidden} dropped: the mail server refused the address ${QUEUE_BOUNCES} times (${err.message})`);
            }
            left = batch.filter((i) => !gone.includes(i));
          }
          if (!left.length) continue;
          const fails = Math.max(...left.map((i) => Number(i.fails) || 0)) + 1;
          const next = new Date(now + Math.min(BACKOFF_MAX_MS, RETRY_MS * 2 ** (fails - 1))).toISOString();
          for (const item of left) Object.assign(item, { fails, next });
          queue.save();
          console.warn(`[mail] ${left.length} notice(s) to ${hidden} wait until ${next}: ${err.message}`);
        }
      }
    } while (again);
  }

  function retry() {
    if (!enabled) return Promise.resolve();
    if (pumping) {
      again = true;
      return pumping;
    }
    pumping = drain().catch((err) => console.warn(`[mail] the queue of notices stopped: ${err.message}`)).finally(() => {
      pumping = null;
    });
    return pumping;
  }

  if (enabled && queue.list().length) setTimeout(retry, 1000).unref();
  if (enabled) sweepEvery(retry, RETRY_MS);

  function sendSecurity(msg, priority) {
    const rcpt = address(msg.to);
    if (!rcpt) return;
    const item = { to: rcpt, subject: String(msg.subject || ''), text: String(msg.text || ''), html: String(msg.html || '') };
    if (!queue.add(item, priority)) console.warn(`[mail] a notice to ${hide(rcpt)} was not queued: the queue is full`);
    retry();
  }
  return {
    enabled,
    held: () => held,
    sendNow,
    /** In the background: never slows down or fails the request that caused it. */
    send(msg, opts) {
      if (!enabled) return;
      if (opts && opts.pool === 'security') {
        sendSecurity(msg, opts.priority === true);
        return;
      }
      sendNow(msg, opts).catch((err) => console.warn(`[mail] not sent to ${String(msg.to).replace(/(.).+@/, '$1***@')}: ${err.message}`));
    },
    waiting: () => queue.list().length,
    retry,
    /** fn({ limit: 'hour' | 'sender', pool, max, actor?, actorName?, staff? }), the first time in an hour a limit is reached. */
    onLimit(fn) {
      if (typeof fn === 'function') listeners.push(fn);
    },
  };
}

module.exports = { createMailer, headerText, parseUrl };
