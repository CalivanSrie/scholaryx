'use strict';

const crypto = require('node:crypto');
const { registerSource } = require('./index');
const landing = require('../landing');
const site = require('../site-pages');
const { MAX_NAME } = require('../org-rules');
const selfGrant = require('../records/self-grant');
const { groupsToText, tableToText, tableFromText } = require('../blocks');

const N = {
  title: { en: 'Title', th: 'หัวข้อ' },
  body: { en: 'Text', th: 'เนื้อหา' },
  description: { en: 'Description', th: 'คำอธิบาย' },
  name: { en: 'Name', th: 'ชื่อ' },
  heroTitle: { en: 'Banner heading', th: 'หัวข้อแบนเนอร์' },
  heroSubtitle: { en: 'Banner text', th: 'ข้อความแบนเนอร์' },
  heroAlt: { en: 'Banner picture description', th: 'คำอธิบายภาพแบนเนอร์' },
  buttonTitle: { en: 'Button heading', th: 'หัวข้อปุ่ม' },
  buttonText: { en: 'Button text', th: 'ข้อความปุ่ม' },
  copyright: { en: 'Copyright line', th: 'ข้อความลิขสิทธิ์' },
  program: { en: 'Programmes list entry', th: 'รายการในหน้าหลักสูตร' },
  menu: { en: 'Menu item', th: 'รายการเมนู' },
  submenu: { en: 'Submenu item', th: 'รายการเมนูย่อย' },
  cta: { en: 'Highlighted button', th: 'ปุ่มเด่น' },
  slideTitle: { en: 'Slide heading', th: 'หัวข้อบนสไลด์' },
  slideText: { en: 'Slide text', th: 'ข้อความบนสไลด์' },
  address: { en: 'Footer address', th: 'ที่อยู่ท้ายหน้า' },
  footerLink: { en: 'Footer link', th: 'ลิงก์ท้ายหน้า' },
  contactIntro: { en: 'Contact page introduction', th: 'ข้อความนำหน้าติดต่อ' },
  faculty: { en: 'Faculty or unit name', th: 'ชื่อคณะหรือหน่วยงาน' },
  unit: { en: 'Unit name', th: 'ชื่อหน่วยงาน' },
  summary: { en: 'Summary', th: 'สรุปสั้น' },
  intro: { en: 'Introduction', th: 'ข้อความแนะนำ' },
  pageTitle: { en: 'Page title', th: 'ชื่อหน้า' },
  category: { en: 'Category name', th: 'ชื่อหมวด' },
  homePage: { en: 'Home page', th: 'หน้าแรก' },
};

const BLOCK_PARTS = {
  title: { name: { en: 'Heading', th: 'หัวข้อ' }, max: 150 },
  body: { name: { en: 'Text', th: 'เนื้อหา' }, max: 20000, multiline: true },
  text: { name: { en: 'List', th: 'รายการ' }, max: 8000, multiline: true },
  caption: { name: { en: 'Caption', th: 'คำบรรยาย' }, max: 200 },
  place: { name: { en: 'Place', th: 'สถานที่' }, max: 150 },
  address: { name: { en: 'Address', th: 'ที่อยู่' }, max: 800, multiline: true },
  quote: { name: { en: 'Quote', th: 'คำกล่าว' }, max: 400, multiline: true },
  name: { name: { en: 'Name', th: 'ชื่อ' }, max: 120, personal: true },
  role: { name: { en: 'Role', th: 'ตำแหน่ง' }, max: 120, personal: true },
  alt: { name: { en: 'Picture description', th: 'คำอธิบายภาพ' }, max: 200 },
};
const TABLE_PART = { name: { en: 'Table', th: 'ตาราง' }, max: 24000, multiline: true };
const part = (en, th, max, multiline = false) => ({ name: { en, th }, max, multiline });
const personal = (...args) => ({ ...part(...args), personal: true });
const ALT = part('Picture description', 'คำอธิบายภาพ', 200);
const ITEM_PARTS = {
  stats: { label: part('Label of number', 'คำอธิบายตัวเลขที่', 80) },
  cards: { title: part('Heading of card', 'หัวข้อการ์ดที่', 120), text: part('Text of card', 'ข้อความการ์ดที่', 400, true), tag: part('Tag of card', 'ป้ายกำกับการ์ดที่', 40), alt: ALT },
  people: { name: personal('Name of person', 'ชื่อคนที่', 120), role: personal('Role of person', 'ตำแหน่งคนที่', 120), note: personal('Note on person', 'หมายเหตุคนที่', 200), alt: { ...ALT, personal: true } },
  items: { question: part('Question', 'คำถามที่', 200), answer: part('Answer', 'คำตอบที่', 800, true) },
  pictures: { caption: part('Caption of picture', 'คำบรรยายภาพที่', 200), alt: ALT },
};
const BLOCK_PATH = /^blocks\.([0-9a-f]{12})\.([a-z]+(?:\.[a-z]+)?)$/;
const FACULTY_PAGE_PATH = /^pages\.([1-9]\d{0,3})\.(.+)$/;
const UNSAFE = /[\u0000-\u0009\u000b-\u001f\u007f<>]/g;
const plain = (text) => String(text).replace(UNSAFE, '').trim();
const PAGE_UNSAFE = /[\u0000-\u0009\u000b-\u001f\u007f]/g;
const pageText = (text) => String(text).replace(PAGE_UNSAFE, '').trim();

const BUTTON_NAMES = {
  news: { en: 'News', th: 'ข่าวสาร' },
  programs: { en: 'Programmes', th: 'หลักสูตร' },
};

const both = (a, b) => ({ en: `${a.en}: ${b.en}`, th: `${a.th}: ${b.th}` });

function setAt(obj, path, lang, text) {
  const keys = path.split('.');
  let o = obj;
  for (const k of keys) {
    if (!o || typeof o !== 'object') throw new Error('translate: path not found');
    o = o[k];
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('translate: path not found');
  o[lang] = text;
  return obj;
}

const withLang = (value, lang, text) => ({ ...(value && typeof value === 'object' ? value : {}), [lang]: text });

const joined = (value, fn) => Object.fromEntries(Object.entries(value && typeof value === 'object' ? value : {}).map(([l, v]) => [l, fn(Array.isArray(v) ? v : [])]));
const sectionName = (i, part) => ({ en: `Section ${i + 1} · ${part.en}`, th: `ส่วนที่ ${i + 1} · ${part.th}` });
const pageName = (p, part) => ({ en: `${p.title.en || p.title.th || p.id} · ${part.en}`, th: `${p.title.th || p.title.en || p.id} · ${part.th}` });

function blockValue(b, key) {
  if (key === 'body') return joined(b.body, (v) => v.join('\n\n'));
  if (key === 'text') return joined(b.groups, groupsToText);
  if (key === 'address') return joined(b.address, (v) => v.join('\n'));
  return b[key];
}

const canon = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().map((k) => [k, canon(v[k])]) : v);
const slotHash = (type, slot) => crypto.createHash('sha256').update(JSON.stringify([type, slot.key, canon(slot.value)])).digest('hex').slice(0, 12);
const partField = (key) => (key === 'text' ? 'groups' : key);

function tableSlot(b) {
  const langs = [...new Set([...Object.keys(b.head || {}), ...Object.keys(b.rows || {})])];
  return {
    key: 'table', part: TABLE_PART,
    value: Object.fromEntries(langs.map((l) => [l, tableToText({ head: (b.head || {})[l], rows: (b.rows || {})[l] })])),
    set: (lang, text) => {
      const { head, rows } = tableFromText(text);
      return { ...b, head: withLang(b.head, lang, head), rows: withLang(b.rows, lang, rows) };
    },
  };
}

function itemSlots(b, listKey) {
  return b[listKey].flatMap((item, n) => Object.entries(ITEM_PARTS[listKey]).filter(([key]) => item[key] !== undefined).map(([key, part]) => ({
    key: `${listKey}.${key}`, part, n: n + 1, value: item[key],
    set: (lang, text) => ({ ...b, [listKey]: b[listKey].map((x, i) => (i === n ? { ...x, [key]: withLang(x[key], lang, text) } : x)) }),
  })));
}

function slotsOf(b) {
  const own = Object.entries(BLOCK_PARTS).filter(([key]) => b[partField(key)] !== undefined).map(([key, part]) => ({
    key, part, value: blockValue(b, key), set: (lang, text) => ({ ...b, [partField(key)]: withLang(b[partField(key)], lang, text) }),
  }));
  return [...own, ...(b.type === 'table' ? [tableSlot(b)] : []), ...Object.keys(ITEM_PARTS).filter((k) => Array.isArray(b[k])).flatMap((k) => itemSlots(b, k))];
}

function blockFields(blocks, prefix = '', nameOf = (n) => n) {
  return blocks.flatMap((b, i) => slotsOf(b).map((slot) => {
    const name = slot.n ? { en: `${slot.part.name.en} ${slot.n}`, th: `${slot.part.name.th} ${slot.n}` } : slot.part.name;
    return { path: `${prefix}blocks.${slotHash(b.type, slot)}.${slot.key}`, name: nameOf(sectionName(i, name)), value: slot.value, max: slot.part.max, multiline: slot.part.multiline === true, byHand: slot.part.personal === true };
  }));
}

function setBlock(blocks, path, lang, text) {
  const m = BLOCK_PATH.exec(path);
  if (!m) return null;
  const hits = blocks.flatMap((b, i) => slotsOf(b).filter((slot) => slot.key === m[2] && slotHash(b.type, slot) === m[1]).map((slot) => ({ i, slot })));
  const hit = hits.find(({ slot }) => !String((slot.value || {})[lang] || '').trim()) || hits[0];
  return hit ? blocks.map((x, i) => (i === hit.i ? hit.slot.set(lang, text) : x)) : null;
}

registerSource('announcements', {
  feature: 'announcements',
  public: true,
  clean: plain,
  name: { en: 'Announcements', th: 'ประกาศ' },
  async list(ctx) {
    const list = await ctx.db.listAnnouncements({ limit: 500 });
    return list.map((a) => ({
      id: a.id,
      label: a.title,
      fields: [
        { path: 'title', name: N.title, value: a.title, max: 200 },
        { path: 'body', name: N.body, value: a.body, max: 2000, multiline: true },
      ],
    }));
  },
  async save(ctx, id, path, lang, text) {
    const current = (await ctx.db.listAnnouncements({ limit: 500 })).find((a) => a.id === id);
    if (!current) return false;
    return Boolean(await ctx.db.updateAnnouncement(id, { [path]: withLang(current[path], lang, text) }));
  },
});

registerSource('documents', {
  feature: ['documents', 'requests'],
  public: true,
  clean: plain,
  name: { en: 'Documents and forms', th: 'รายการเอกสารและแบบฟอร์ม' },
  async list(ctx) {
    const list = await ctx.db.listItems({ sort: 'name', limit: 1000 });
    return list.map((i) => ({
      id: i.id,
      label: i.title,
      fields: [
        { path: 'title', name: N.title, value: i.title, max: 200 },
        { path: 'description', name: N.description, value: i.description, max: 500 },
      ],
    }));
  },
  async save(ctx, id, path, lang, text) {
    const current = await ctx.db.getItem(id);
    if (!current) return false;
    return Boolean(await ctx.db.updateItem(id, { [path]: withLang(current[path], lang, text) }));
  },
});

registerSource('orgUnits', {
  feature: 'accounts',
  public: true,
  proof: true,
  clean: plain,
  name: { en: 'Organisation units', th: 'ชื่อหน่วยงาน' },
  async list(ctx) {
    const units = await ctx.db.listOrgUnits();
    return units.filter((u) => u.active !== false).map((u) => ({
      id: u.id,
      label: u.name,
      fields: [{ path: 'name', name: N.unit, value: u.name, max: MAX_NAME }],
    }));
  },
  async save(ctx, id, path, lang, text, user) {
    return selfGrant.serial(ctx.db, async () => {
      const current = (await ctx.db.listOrgUnits()).find((u) => u.id === id);
      if (!current) return false;
      const patch = { name: withLang(current.name, lang, text) };
      const reload = ctx.access && typeof ctx.access.reload === 'function';
      if (reload) await ctx.access.reload(ctx.db);
      if (user && reload && typeof ctx.access.whatIf === 'function') await selfGrant.assertUnitChange({ db: ctx.db, access: ctx.access, user, id, patch });
      const saved = await ctx.db.updateOrgUnit(id, patch);
      if (reload) await ctx.access.reload(ctx.db);
      return Boolean(saved);
    });
  },
});

function landingFields(l) {
  const fields = [
    { path: 'hero.title', name: N.heroTitle, value: l.hero.title, max: 80 },
    { path: 'hero.subtitle', name: N.heroSubtitle, value: l.hero.subtitle, max: 200 },
    { path: 'hero.alt', name: N.heroAlt, value: l.hero.alt, max: 200 },
  ];
  for (const key of landing.BUTTONS) {
    const label = BUTTON_NAMES[key] || { en: key, th: key };
    fields.push({ path: `buttons.${key}.title`, name: both(N.buttonTitle, label), value: l.buttons[key].title, max: 60 });
    fields.push({ path: `buttons.${key}.subtitle`, name: both(N.buttonText, label), value: l.buttons[key].subtitle, max: 120 });
  }
  fields.push({ path: 'footer.copyright', name: N.copyright, value: l.footer.copyright, max: 200 });
  l.programs.list.forEach((p, i) => fields.push({ path: `programs.list.${i}.name`, name: N.program, value: p.name, max: 120 }));
  return fields;
}

registerSource('landing', {
  feature: 'landing',
  public: true,
  clean: pageText,
  name: { en: 'Front page', th: 'หน้าแรก' },
  list(ctx) {
    return [{ id: 'front', label: { en: 'Front page', th: 'หน้าแรก' }, fields: landingFields(landing.normalize(ctx.settings.get().landing)) }];
  },
  save(ctx, id, path, lang, text) {
    if (id !== 'front') return false;
    const next = setAt(landing.normalize(ctx.settings.get().landing), path, lang, text);
    ctx.settings.saveOverrides({ ...ctx.settings.getOverrides(), landing: landing.normalize(next) });
    return true;
  },
});

function siteFields(s, ctx) {
  const fields = [];
  s.menu.forEach((m, i) => {
    fields.push({ path: `menu.${i}.name`, name: N.menu, value: m.name, max: 40 });
    m.children.forEach((c, j) => fields.push({ path: `menu.${i}.children.${j}.name`, name: N.submenu, value: c.name, max: 60 }));
  });
  fields.push({ path: 'cta.label', name: N.cta, value: s.cta.label, max: 30 });
  s.slides.forEach((x, i) => {
    if (x.title) fields.push({ path: `slides.${i}.title`, name: N.slideTitle, value: x.title, max: 120 });
    if (x.text) fields.push({ path: `slides.${i}.text`, name: N.slideText, value: x.text, max: 240 });
  });
  fields.push({ path: 'footer.address', name: N.address, value: s.footer.address, max: 300, multiline: true });
  s.footer.links.forEach((m, i) => fields.push({ path: `footer.links.${i}.name`, name: N.footerLink, value: m.name, max: 60 }));
  if (!ctx.features || ctx.features.on('messages')) fields.push({ path: 'contact.intro', name: N.contactIntro, value: s.contact.intro, max: 600, multiline: true });
  return fields;
}

registerSource('website', {
  feature: 'website',
  public: true,
  clean: pageText,
  name: { en: 'University pages', th: 'หน้าเว็บมหาวิทยาลัย' },
  list(ctx) {
    return [{ id: 'settings', label: { en: 'Menu, slides, footer and contact page', th: 'เมนู สไลด์ ท้ายหน้า และหน้าติดต่อ' }, fields: siteFields(site.normalizeSettings(ctx.settings.get().sitePages), ctx) }];
  },
  save(ctx, id, path, lang, text) {
    if (id !== 'settings') return false;
    const next = setAt(site.normalizeSettings(ctx.settings.get().sitePages), path, lang, text);
    ctx.settings.saveOverrides({ ...ctx.settings.getOverrides(), sitePages: site.normalizeSettings(next) });
    return true;
  },
});

function facultyFields(f) {
  return [
    { path: 'faculty', name: N.faculty, value: f.faculty, max: 120 },
    { path: 'intro', name: N.intro, value: f.intro, max: 300 },
    ...blockFields(f.blocks),
    ...f.pages.flatMap((p) => [
      { path: `pages.${p.id}.title`, name: pageName(p, N.pageTitle), value: p.title, max: 120 },
      ...blockFields(p.blocks, `pages.${p.id}.`, (n) => pageName(p, n)),
    ].map((x) => (p.published === false ? { ...x, byHand: true } : x))),
  ];
}

function facultyWith(current, path, lang, text) {
  if (path === 'faculty' || path === 'intro') return { ...current, [path]: withLang(current[path], lang, text) };
  if (BLOCK_PATH.test(path)) {
    const blocks = setBlock(current.blocks, path, lang, text);
    return blocks ? { ...current, blocks } : null;
  }
  const m = FACULTY_PAGE_PATH.exec(path);
  const page = m ? current.pages.find((p) => p.id === m[1]) : null;
  if (!page) return null;
  let next;
  if (m[2] === 'title') next = { ...page, title: withLang(page.title, lang, text) };
  else {
    const blocks = setBlock(page.blocks, m[2], lang, text);
    if (!blocks) return null;
    next = { ...page, blocks };
  }
  return { ...current, pages: current.pages.map((p) => (p === page ? next : p)) };
}

registerSource('facultySites', {
  feature: 'facultySites',
  public: true,
  clean: pageText,
  name: { en: 'Faculty websites', th: 'เว็บไซต์คณะและหน่วยงาน' },
  list(ctx) {
    if (!ctx.facultySites) return [];
    return ctx.facultySites.list().map((f) => ({ id: f.code, label: f.faculty, published: f.published, fields: facultyFields(f) }));
  },
  save(ctx, id, path, lang, text, by) {
    const current = ctx.facultySites && ctx.facultySites.get(id);
    const next = current && facultyWith(current, path, lang, text);
    if (!next) return false;
    ctx.facultySites.save({ ...next, updatedAt: new Date().toISOString(), updatedBy: (by && by.name) || current.updatedBy });
    return true;
  },
});

function postFields(p) {
  return [
    { path: 'title', name: N.title, value: p.title, max: 150 },
    { path: 'summary', name: N.summary, value: p.summary, max: 300 },
    ...blockFields(p.blocks),
  ];
}

registerSource('sitePosts', {
  feature: 'website',
  public: true,
  clean: pageText,
  name: { en: 'University posts and home page', th: 'ข่าวและหน้าแรกของเว็บมหาวิทยาลัย' },
  list(ctx) {
    if (!ctx.sitePages) return [];
    const home = ctx.sitePages.get('index');
    return [...(home ? [home] : []), ...ctx.sitePages.list()].map((p) => ({
      id: p.slug,
      published: p.published,
      label: p.slug === 'index' ? both(N.homePage, { en: p.title.en || p.title.th, th: p.title.th || p.title.en }) : p.title,
      fields: postFields(p),
    }));
  },
  save(ctx, id, path, lang, text) {
    const current = ctx.sitePages && ctx.sitePages.get(id);
    if (!current) return false;
    let next = null;
    if (path === 'title' || path === 'summary') next = { ...current, [path]: withLang(current[path], lang, text) };
    else {
      const blocks = setBlock(current.blocks, path, lang, text);
      if (blocks) next = { ...current, blocks };
    }
    if (!next) return false;
    ctx.sitePages.save({ ...next, updatedAt: new Date().toISOString() });
    return true;
  },
});

registerSource('categories', {
  feature: ['documents', 'requests'],
  public: true,
  clean: plain,
  name: { en: 'Document categories', th: 'หมวดเอกสาร' },
  async list(ctx) {
    if (typeof ctx.db.updateCategory !== 'function') return [];
    return (await ctx.db.listCategories()).map((c) => ({ id: c.id, label: c.name, fields: [{ path: 'name', name: N.category, value: c.name, max: 80 }] }));
  },
  async save(ctx, id, path, lang, text) {
    const current = (await ctx.db.listCategories()).find((c) => c.id === id);
    if (!current || path !== 'name') return false;
    return Boolean(await ctx.db.updateCategory(id, { name: withLang(current.name, lang, text) }));
  },
});

module.exports = { setAt, plain };
