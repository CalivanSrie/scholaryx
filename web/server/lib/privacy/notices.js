'use strict';

const AUDIENCES = ['everyone', 'students', 'staff'];
const DOC_KINDS = ['privacy', 'terms', 'cookies'];
const BLOCK_KINDS = ['heading', 'paragraph', 'list'];
const ID = /^pn_[0-9a-f-]{36}$/;
const TITLE_MAX = 160;
const TEXT_MAX = 4000;
const BLOCKS_MAX = 200;
const OFFICE_MAX = 200;

module.exports = function notices(svc) {
  const { db } = svc;

  svc.noticeId = (id) => (typeof id === 'string' && ID.test(id) ? id : null);

  const pair = (v, max, path, fields) => {
    if (v !== undefined && (v === null || typeof v !== 'object' || Array.isArray(v))) {
      fields[path] = 'invalid';
      return { en: '', th: '' };
    }
    const src = v || {};
    for (const k of Object.keys(src)) if (k !== 'en' && k !== 'th') fields[`${path}.${k}`] = 'unknown_field';
    const out = {};
    for (const lang of ['en', 'th']) {
      if (src[lang] !== undefined && src[lang] !== null && typeof src[lang] !== 'string') fields[`${path}.${lang}`] = 'invalid';
      out[lang] = max === TITLE_MAX ? svc.plain(src[lang], max) : svc.long(src[lang], max);
    }
    return out;
  };

  svc.readNotice = (given) => {
    const fields = {};
    const kind = given.kind === undefined ? 'privacy' : given.kind;
    if (!DOC_KINDS.includes(kind)) fields.kind = 'invalid';
    const audience = given.audience;
    if (!AUDIENCES.includes(audience) || (kind !== 'privacy' && audience !== 'everyone')) fields.audience = 'invalid';
    const title = pair(given.title, TITLE_MAX, 'title', fields);
    const list = given.blocks;
    const blocks = [];
    if (!Array.isArray(list) || !list.length || list.length > BLOCKS_MAX) fields.blocks = 'invalid';
    else {
      list.forEach((b, i) => {
        if (!b || typeof b !== 'object' || Array.isArray(b)) {
          fields[`blocks.${i}`] = 'invalid';
          return;
        }
        for (const k of Object.keys(b)) if (k !== 'kind' && k !== 'text') fields[`blocks.${i}.${k}`] = 'unknown_field';
        if (!BLOCK_KINDS.includes(b.kind)) fields[`blocks.${i}.kind`] = 'invalid';
        blocks.push({ kind: b.kind, text: pair(b.text, TEXT_MAX, `blocks.${i}.text`, fields) });
      });
    }
    if (Object.keys(fields).length) throw svc.invalid(fields);
    if (!title.en || blocks.some((b) => !b.text.en)) throw svc.fail(400, 'english_required');
    return { kind, audience, title, blocks };
  };

  const kindOf = (n) => n.kind || 'privacy';
  const shown = (n) => ({ id: n.id, audience: n.audience, number: n.number, title: n.title, blocks: n.blocks, publishedAt: n.publishedAt });

  const officeItem = (n, counts) => ({
    id: n.id, kind: kindOf(n), audience: n.audience, number: n.number, title: n.title, blocks: n.blocks, status: n.status, publishedAt: n.publishedAt, createdAt: n.createdAt, updatedAt: n.updatedAt,
    version: n.version, acked: counts && counts.has(n.id) ? counts.get(n.id) : null,
  });

  svc.officeNotices = async () => {
    const list = await db.listPrivacyNotices({ limit: OFFICE_MAX });
    const counts = new Map();
    for (const n of list) if (n.status === 'published') counts.set(n.id, (await db.noticeAckCounts({ noticeId: n.id })).acked);
    return { items: list.map((n) => officeItem(n, counts)), total: await db.countPrivacyNotices({}) };
  };

  svc.createNotice = async (user, body) => {
    const given = svc.body(body, ['kind', 'audience', 'title', 'blocks']);
    const v = svc.readNotice(given);
    const now = svc.nowIso();
    const n = await db.savePrivacyNotice({
      id: svc.newId('pn'), ...v, number: null, status: 'draft', publishedAt: null, publishedBy: null, createdBy: user.id, createdAt: now, updatedAt: now,
    }, { expectedVersion: 0 });
    return { notice: officeItem(n) };
  };

  svc.noticeForOffice = async (id) => {
    const nid = svc.noticeId(id);
    const n = nid ? await db.getPrivacyNotice(nid) : null;
    if (!n) throw svc.fail(404, 'not_found');
    return n;
  };

  svc.updateNotice = async (user, id, body) => {
    const given = svc.body(body, ['version', 'kind', 'audience', 'title', 'blocks']);
    const version = svc.versionOf(given);
    const cur = await svc.noticeForOffice(id);
    if (cur.status !== 'draft' || cur.version !== version) throw svc.fail(409, 'notice_changed');
    const v = svc.readNotice(given);
    try {
      const n = await db.savePrivacyNotice({ ...cur, ...v, updatedAt: svc.nowIso() }, { expectedVersion: version });
      return { notice: officeItem(n) };
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'notice_changed');
      throw err;
    }
  };

  svc.publishNotice = async (user, id, version) => {
    const cur = await svc.noticeForOffice(id);
    if (cur.status !== 'draft' || cur.version !== version) throw svc.fail(409, 'notice_changed');
    if (!cur.title || !cur.title.en || !Array.isArray(cur.blocks) || !cur.blocks.length || cur.blocks.some((b) => !b.text || !b.text.en)) throw svc.fail(400, 'english_required');
    let n;
    try {
      n = await db.publishPrivacyNotice({ id: cur.id, expectedVersion: version, by: user.id, at: svc.nowIso() });
    } catch (err) {
      if (svc.conflict(err)) throw svc.fail(409, 'notice_changed');
      throw err;
    }
    svc.audit({ action: 'privacy_notice_published', name: `${n.id} number=${n.number} audience=${n.audience}${kindOf(n) === 'privacy' ? '' : ` kind=${kindOf(n)}`}` }, user);
    return { notice: officeItem(n) };
  };

  svc.currentNotices = async (user) => {
    const list = await db.listPrivacyNotices({ kind: 'privacy', status: 'published', audience: svc.audiencesOf(user), limit: 3 });
    const out = [];
    for (const n of list) {
      const ack = await db.getPrivacyAck({ noticeId: n.id, userId: user.id });
      out.push({ ...shown(n), ackAt: ack ? ack.at : null });
    }
    return out.sort((a, b) => (b.ackAt === null) - (a.ackAt === null) || (a.audience === 'everyone') - (b.audience === 'everyone'));
  };

  svc.ack = async (user, id) => {
    const nid = svc.noticeId(id);
    const n = nid ? await db.getPrivacyNotice(nid) : null;
    if (!n || n.status !== 'published' || kindOf(n) !== 'privacy' || !svc.inAudience(user, n.audience)) throw svc.fail(404, 'not_found');
    const row = await db.savePrivacyAck({ noticeId: n.id, userId: user.id, at: svc.nowIso() });
    svc.forget(user.id);
    return { ackAt: row.at };
  };

  svc.publicNotice = async (audience, kind = 'privacy') => {
    const doc = DOC_KINDS.includes(kind) ? kind : 'privacy';
    const want = doc === 'privacy' && AUDIENCES.includes(audience) ? audience : 'everyone';
    const n = (await db.listPrivacyNotices({ kind: doc, status: 'published', audience: want, limit: 1 }))[0];
    if (!n) throw svc.fail(404, 'not_found');
    const c = svc.config();
    return { notice: shown(n), controller: c.controller, dpo: c.dpo, requestDays: c.requestDays };
  };

  svc.legalPublished = async () => {
    const out = [];
    for (const kind of DOC_KINDS) if (await db.countPrivacyNotices({ kind, audience: 'everyone', status: 'published' })) out.push(kind);
    return out;
  };
};

module.exports.AUDIENCES = AUDIENCES;
module.exports.DOC_KINDS = DOC_KINDS;
