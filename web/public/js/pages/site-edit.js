// Back office for the public pages: the university pages (/edu/ by default: posts, the home page, menu,
// highlighted button, slides, footer) and each faculty's own page (/edu/<code>/). Every page's content is
// made of ready-made blocks (components/block-editor.js); no HTML is typed, pasted or imported here.
// Staff of one faculty see only their faculty's page; the university pages need the site.edit permission.
import { boot, start } from '../core/boot.js';
import { api, uploadFile } from '../core/api.js';
import { $, h, icon } from '../core/dom.js';
import { t, pick, textLine, readLines, LANGUAGES } from '../core/i18n.js';
import { toast } from '../core/toast.js';
import { errorText } from '../core/errors.js';
import { formatDate } from '../core/format.js';
import { UPLOAD_RULES } from '../core/upload-rules.js';
import { uploadErrorText } from '../components/file-dialog.js';
import { createBlockEditor } from '../components/block-editor.js';
import { confirmBox } from '../components/confirm.js';
import { withProof } from '../components/proof-dialog.js';
import { startInbox } from '../components/site-inbox.js';
import { featureOn } from '../core/features.js';

const editor = $('#se-editor');
const facultyForm = $('#fc-editor');
let state = null; // the last snapshot from GET /api/site (university pages)
let faculties = null; // the last snapshot from GET /api/site/faculties
let editing = null; // { original, cover, home, attachments }
let facultyEditing = null; // { code, cover }
let postBlocks = null;
let facultyBlocks = null;
// A faculty's contact details (server/lib/faculty-sites.js), one input each: #fc-contact-<key>.
const CONTACT_KEYS = ['phone', 'email', 'facebook', 'link'];

start(async () => {
  const { me } = await boot({ page: 'site', titleKey: 'siteEdit.pageTitle' });
  $('#se-cover-file').accept = UPLOAD_RULES.siteImage.accept;
  $('#fc-cover-file').accept = UPLOAD_RULES.siteImage.accept;
  $('#se-slide-file').accept = UPLOAD_RULES.siteImage.accept;
  $('#se-file-add').accept = UPLOAD_RULES.siteFile.accept;

  postBlocks = createBlockEditor($('#se-blocks'), {
    upload: (kind, file) => uploadNow(`/site/media/${kind}`, file, kind === 'video' ? 'siteVideo' : 'siteImage'),
  });
  facultyBlocks = createBlockEditor($('#fc-blocks'), {
    upload: (kind, file) => uploadNow(`/site/faculties/${encodeURIComponent(facultyEditing.code)}/media/${kind}`, file, kind === 'video' ? 'siteVideo' : 'siteImage'),
  });

  $('#se-new').addEventListener('click', () => openEditor(null));
  $('#se-home').addEventListener('click', () => openHome());
  $('#se-close').addEventListener('click', async () => { if (await leavePost()) closeEditor(); });
  editor.addEventListener('submit', savePage);
  $('#se-settings').addEventListener('submit', saveSettings);
  $('#se-cover-file').addEventListener('change', (e) => uploadCover(e.target));
  $('#se-cover-remove').addEventListener('click', () => setCover('', ''));
  $('#se-slide-file').addEventListener('change', (e) => addSlide(e.target));
  $('#se-file-add').addEventListener('change', (e) => addAttachment(e.target));

  $('#fc-add').addEventListener('submit', addFaculty);
  $('#fc-add-name').addEventListener('change', suggestCode);
  $('#fc-close').addEventListener('click', async () => { if (await leaveFaculty()) closeFaculty(); });
  facultyForm.addEventListener('submit', saveFaculty);
  $('#fc-delete').addEventListener('click', removeFaculty);
  $('#fc-cover-file').addEventListener('change', (e) => uploadFacultyCover(e.target));
  $('#fc-cover-remove').addEventListener('click', () => setFacultyCover('', ''));
  $('#fc-page-remove').addEventListener('click', removeFacultyPage);
  ['#fc-look-theme', '#fc-look-pattern'].forEach((sel) => $(sel).addEventListener('change', showLook));
  ['#fc-page-title-en', '#fc-page-title-th'].forEach((sel) => $(sel).addEventListener('input', () => { stashPage(); renderPageTabs(); }));

  if (featureOn('facultySites')) renderFaculties(await api('/site/faculties'));
  if (((me && me.permissions) || []).includes('site.edit')) {
    ['#se-list-card', '#se-settings'].forEach((sel) => { $(sel).hidden = false; });
    const snapshot = await api('/site');
    render(snapshot);
    renderSettings(snapshot.settings, snapshot.canChangeFolder);
    if (featureOn('messages')) await startInbox();
  }
});

async function uploadNow(path, file, purpose) {
  const busy = toast(t('siteEdit.uploading'));
  try {
    return await uploadFile(path, file, purpose);
  } catch (err) {
    toast(err.code === 'video_codec_not_allowed' ? t('siteEdit.videoCodec') : err.code === 'banner_not_wide' ? t('admin.landing.bannerNotWide') : uploadErrorText(err), { tone: 'error' });
    return null;
  } finally {
    if (busy && busy.remove) busy.remove();
  }
}

async function upload(path, input, purpose) {
  const file = input.files && input.files[0];
  input.value = '';
  return file ? uploadNow(path, file, purpose) : null;
}

// ---------- Faculty pages ----------

function renderFaculties(snapshot) {
  faculties = snapshot;
  $('#fc-card').hidden = false;
  $('#fc-pages-hint').textContent = t('faculty.pagesHint', { folder: snapshot.folder });
  $('#fc-list').replaceChildren(...(snapshot.faculties.length ? snapshot.faculties.map((f) => h('li', { class: 'se-item' },
    h('span', { class: 'se-item__text' },
      h('strong', {}, pick(f.faculty) || f.code),
      h('small', {}, `${t(`units.kind.${f.kind}`)} · /${snapshot.folder}/${f.code}/ · ${f.published ? t('faculty.live') : t('siteEdit.draft')}${f.updatedAt ? ` · ${formatDate(f.updatedAt)}` : ''}`)),
    h('span', { class: 'se-item__actions' },
      h('a', { class: 'btn btn--outline btn--sm', href: `/${snapshot.folder}/${f.code}/`, target: '_blank', rel: 'noopener' }, t('siteEdit.open')),
      h('button', { type: 'button', class: 'btn btn--soft btn--sm', onclick: () => openFaculty(f.code) }, t('siteEdit.edit'))),
  )) : [h('li', { class: 'se-empty' }, t(snapshot.canManage ? 'faculty.none' : 'faculty.noneMine'))]));
  const add = $('#fc-add');
  add.hidden = !snapshot.canManage;
  const kinds = (list, current) => list.map((k) => h('option', { value: k, selected: k === current }, t(`units.kind.${k}`)));
  $('#fc-kind').replaceChildren(...kinds(snapshot.kinds, 'faculty'));
  if (snapshot.canManage) {
    const taken = new Set(snapshot.faculties.flatMap((f) => [f.faculty.th, f.faculty.en]).filter(Boolean));
    const free = snapshot.programs.filter((n) => !taken.has(n.th) && !taken.has(n.en));
    $('#fc-add-kind').replaceChildren(...kinds(snapshot.kinds, $('#fc-add-kind').value || 'faculty'));
    $('#fc-add-name').replaceChildren(h('option', { value: '' }, '—'), ...free.map((n, i) => h('option', { value: String(i), dataset: { th: n.th || '', en: n.en || '' } }, pick(n))));
    $('#fc-add-pick').hidden = !free.length;
    $('#fc-add-hint').textContent = t('faculty.codeHint', { folder: snapshot.folder });
  }
}

// Picking a faculty from the list fills its names; the English name suggests the address
// (Faculty of Engineering → engineering). Any name and address can still be typed.
function suggestCode() {
  const option = $('#fc-add-name').selectedOptions[0];
  if (!option || !option.value) return;
  $('#fc-add-th').value = option.dataset.th;
  $('#fc-add-en').value = option.dataset.en;
  $('#fc-add-kind').value = 'faculty';
  const en = (option.dataset.en || '').toLowerCase().replace(/^(faculty|office|institute|division) of\s+/, '').replace(/&/g, 'and');
  $('#fc-add-code').value = en.normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
}

async function addFaculty(event) {
  event.preventDefault();
  const form = $('#fc-add');
  clearErrors(form);
  if (!(await leaveFaculty())) return;
  try {
    const r = await api('/site/faculties', {
      method: 'POST',
      body: { code: $('#fc-add-code').value.trim().toLowerCase(), kind: $('#fc-add-kind').value, faculty: { th: $('#fc-add-th').value.trim(), en: $('#fc-add-en').value.trim() } },
    });
    ['#fc-add-th', '#fc-add-en', '#fc-add-code'].forEach((sel) => { $(sel).value = ''; });
    renderFaculties(r);
    fillFaculty(r.site);
    toast(t('faculty.added'));
  } catch (err) {
    if (err.data && err.data.fields) {
      for (const [path, code] of Object.entries(err.data.fields)) {
        const box = form.querySelector(`[data-error-for="${path}"]`);
        if (box) { box.textContent = t(`siteEdit.error.${code}`); box.hidden = false; }
      }
    } else toast(errorText(err), { tone: 'error' });
  }
}

const discardAllowed = () => confirmBox(t('siteEdit.discardText'), { danger: true, title: t('siteEdit.discardTitle'), confirmLabel: t('siteEdit.discard') });
const leaveFaculty = async () => !facultyEditing || JSON.stringify(facultyBody()) === facultyEditing.saved || discardAllowed();
const leavePost = async () => !editing || JSON.stringify(postBody()) === editing.saved || discardAllowed();

async function openFaculty(code) {
  if (!(await leaveFaculty())) return;
  try {
    fillFaculty((await api(`/site/faculties/${encodeURIComponent(code)}`)).site);
  } catch (err) {
    toast(errorText(err), { tone: 'error' });
  }
}

// ---------- A faculty's pages: its home (-1) and its other pages, one block editor shared between them ----------

/** Keeps what is in the form for the page being edited before switching to another one or saving. */
function stashPage() {
  const f = facultyEditing;
  if (!f) return;
  if (f.current < 0) f.home = facultyBlocks.get({ urls: true });
  else {
    const p = f.pages[f.current];
    p.blocks = facultyBlocks.get({ urls: true });
    p.title = readLangs('fc-page-title', p.title);
    p.published = $('#fc-page-published').checked;
  }
}

function showPage(index) {
  const f = facultyEditing;
  f.current = index;
  const p = index < 0 ? null : f.pages[index];
  $('#fc-page-fields').hidden = !p;
  if (p) {
    fillLangs('fc-page-title', p.title);
    $('#fc-page-published').checked = p.published !== false;
    $('#fc-page-title-error').hidden = true;
  }
  $('#fc-blocks-label').textContent = p ? t('faculty.pageBlocks', { title: pick(p.title) || t('faculty.newPage') }) : t('faculty.homeBlocks');
  facultyBlocks.set(p ? p.blocks : f.home);
  renderPageTabs();
}

function renderPageTabs() {
  const f = facultyEditing;
  const tab = (label, index) => h('button', { type: 'button', role: 'tab', class: `chip fc-pages__tab${f.current === index ? ' is-current' : ''}`, 'aria-selected': f.current === index ? 'true' : 'false', onclick: () => { stashPage(); showPage(index); } }, label);
  $('#fc-pages').replaceChildren(...[
    tab(t('site.home'), -1),
    ...f.pages.map((p, i) => tab(`${p.id ? `${p.id}. ` : ''}${pick(p.title) || t('faculty.newPage')}${p.published === false ? ` (${t('siteEdit.draft')})` : ''}`, i)),
    f.pages.length < 12 ? h('button', { type: 'button', class: 'btn btn--outline btn--sm', onclick: () => { stashPage(); f.pages.push({ id: '', title: {}, published: true, blocks: [] }); showPage(f.pages.length - 1); firstLangInput('fc-page-title').focus(); } }, `+ ${t('faculty.addPage')}`) : null,
  ].filter(Boolean));
}

async function removeFacultyPage() {
  const f = facultyEditing;
  if (!f || f.current < 0 || !(await confirmBox(t('faculty.pageRemoveConfirm'), { danger: true }))) return;
  f.pages.splice(f.current, 1);
  showPage(-1);
}

function fillFaculty(site, keep = -1) {
  const tidy = (blocks) => { facultyBlocks.set(blocks); return facultyBlocks.get({ urls: true }); };
  const name = pick(site.faculty) || site.code;
  facultyEditing = {
    code: site.code, name, cover: site.cover, home: tidy(site.blocks), intro: site.intro, current: -1,
    pages: site.pages.map((p) => ({ ...p, title: { ...p.title, ...Object.fromEntries(LANG_IDS.map((code) => [code, (p.title || {})[code] || ''])) }, published: p.published !== false, blocks: tidy(p.blocks) })),
  };
  clearErrors(facultyForm);
  $('#fc-editor-title').textContent = t('faculty.editTitle', { name });
  $('#fc-view').href = `/${faculties.folder}/${site.code}/`;
  $('#fc-names').hidden = !faculties.canManage;
  $('#fc-delete').hidden = !faculties.canManage;
  $('#fc-name-th').value = site.faculty.th;
  $('#fc-name-en').value = site.faculty.en;
  $('#fc-kind').value = site.kind || 'faculty';
  fillLangs('fc-intro', site.intro);
  $('#fc-website').value = site.website ? decodeLink(site.website) : '';
  CONTACT_KEYS.forEach((k) => {
    const v = (site.contact || {})[k] || '';
    $(`#fc-contact-${k}`).value = /^https:/.test(v) ? decodeLink(v) : v;
  });
  $('#fc-published').checked = site.published;
  fillLook(site.look, name);
  $('#fc-ai').checked = site.aiPictures === true;
  setFacultyCover(site.cover, site.coverUrl);
  showPage(keep < facultyEditing.pages.length ? keep : -1);
  facultyEditing.saved = JSON.stringify(facultyBody());
  if (keep < 0) {
    facultyForm.hidden = false;
    facultyForm.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function closeFaculty() {
  facultyForm.hidden = true;
  facultyForm.reset();
  facultyEditing = null;
}

function facultyBody() {
  stashPage();
  const f = facultyEditing;
  return {
    ...(faculties.canManage ? { faculty: { th: $('#fc-name-th').value, en: $('#fc-name-en').value }, kind: $('#fc-kind').value } : {}),
    intro: readLangs('fc-intro', f.intro),
    website: $('#fc-website').value.trim(),
    contact: Object.fromEntries(CONTACT_KEYS.map((k) => [k, $(`#fc-contact-${k}`).value.trim()])),
    cover: f.cover || '',
    published: $('#fc-published').checked,
    look: chosenLook(),
    aiPictures: $('#fc-ai').checked,
    blocks: f.home,
    pages: f.pages.map((p) => ({ id: p.id, title: p.title, published: p.published !== false, blocks: p.blocks })),
  };
}

function chosenLook() {
  const theme = $('#fc-look-theme').value;
  return theme ? { theme, pattern: $('#fc-look-pattern').value } : null;
}

function fillLook(look, name) {
  const options = (kind, list, current) => ['', ...list].map((key) => h('option', { value: key, selected: key === (current || '') }, t(`faculty.${kind}.${key || 'none'}`)));
  $('#fc-look-theme').replaceChildren(...options('theme', faculties.looks.themes, look && look.theme));
  $('#fc-look-pattern').replaceChildren(...options('pattern', faculties.looks.patterns, look && look.pattern));
  $('#fc-look-sample-name').textContent = name;
  showLook();
}

function showLook() {
  const look = chosenLook();
  $('#fc-look-pattern').disabled = !look;
  $('#fc-look-sample').hidden = !look;
  $('#fc-look-sample').className = look ? `fl-sample fl fl--${look.theme}${look.pattern ? ` fl-p--${look.pattern}` : ''}` : 'fl-sample';
}

function setFacultyCover(file, url) {
  if (facultyEditing) facultyEditing.cover = file;
  $('#fc-cover-preview').replaceChildren(url ? h('img', { src: url, alt: '' }) : h('span', { class: 'landing__empty' }, t('siteEdit.noCover')));
  $('#fc-cover-remove').hidden = !file;
}

async function uploadFacultyCover(input) {
  if (!facultyEditing) return;
  const r = await upload(`/site/faculties/${encodeURIComponent(facultyEditing.code)}/media/image`, input, 'siteImage');
  if (r) setFacultyCover(r.file, r.url);
}

async function saveFaculty(event) {
  event.preventDefault();
  if (!facultyEditing) return;
  clearErrors(facultyForm);
  const body = facultyBody();
  const f = facultyEditing;
  const button = $('#fc-save');
  button.setAttribute('aria-busy', 'true');
  try {
    const r = await api(`/site/faculties/${encodeURIComponent(f.code)}`, { method: 'POST', body });
    renderFaculties(r);
    fillFaculty(r.site, f.current);
    toast(t('siteEdit.saved'));
  } catch (err) {
    const fields = (err.data && err.data.fields) || null;
    if (fields) {
      showErrors(facultyForm, fields, '#fc-error');
      // A problem on another page: open that page so it can be fixed.
      const at = Object.keys(fields).map((k) => /^pages\.(\d+)\./.exec(k)).find(Boolean);
      if (at && Number(at[1]) !== f.current) showPage(Number(at[1]));
      const titleError = Object.keys(fields).find((k) => k === `pages.${f.current}.title`);
      if (titleError) { $('#fc-page-title-error').textContent = t('siteEdit.error.required'); $('#fc-page-title-error').hidden = false; }
    } else toast(errorText(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

async function removeFaculty() {
  if (!facultyEditing || !(await confirmBox(t('faculty.deleteConfirm', { name: facultyEditing.name }), { danger: true }))) return;
  try {
    renderFaculties(await api(`/site/faculties/${encodeURIComponent(facultyEditing.code)}/delete`, { method: 'POST', body: {} }));
    closeFaculty();
    toast(t('siteEdit.deleted'));
  } catch (err) {
    toast(errorText(err), { tone: 'error' });
  }
}

// ---------- University pages: list ----------

function render(snapshot) {
  state = snapshot;
  const { settings, pages, home } = snapshot;
  $('#se-view').href = `/${settings.folder}/`;
  $('#se-home').querySelector('span').textContent = t(home ? 'siteEdit.editHome' : 'siteEdit.makeHome');
  $('#se-list').replaceChildren(...(pages.length ? pages.map((p) => h('li', { class: 'se-item' },
    p.coverUrl ? h('img', { class: 'se-item__cover', src: p.coverUrl, alt: '', loading: 'lazy', width: 96, height: 54 }) : h('span', { class: 'se-item__cover se-item__cover--none' }, icon('docs')),
    h('span', { class: 'se-item__text' },
      h('strong', {}, pick(p.title)),
      h('small', {}, `/${settings.folder}/${p.slug} · ${formatDate(p.createdAt)} · ${t('siteEdit.viewsShort', { n: p.views || 0 })}${p.published ? '' : ` · ${t('siteEdit.draft')}`}${p.pinned ? ` · ${t('siteEdit.pinnedShort')}` : ''}`)),
    h('span', { class: 'se-item__actions' },
      p.published ? h('a', { class: 'btn btn--outline btn--sm', href: `/${settings.folder}/${p.slug}`, target: '_blank', rel: 'noopener' }, t('siteEdit.open')) : null,
      h('button', { type: 'button', class: 'btn btn--soft btn--sm', onclick: () => openEditor(p.slug) }, t('siteEdit.edit')),
      h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: () => removePage(p) }, t('siteEdit.delete'))),
  )) : [h('li', { class: 'se-empty' }, t('siteEdit.noPages'))]));
  // Categories already in use: one tap adds one, so the same category is spelled the same way.
  const used = [...new Set(pages.flatMap((p) => p.categories || []))].slice(0, 30);
  $('#se-category-used').replaceChildren(...used.map((name) => h('button', { type: 'button', class: 'chip se-chip', onclick: () => addCategory(name) }, `+ ${name}`)));
}

async function removePage(p) {
  if (!(await confirmBox(t('siteEdit.deleteConfirm', { title: pick(p.title) }), { danger: true }))) return;
  try {
    render(await api(`/site/pages/${encodeURIComponent(p.slug)}/delete`, { method: 'POST', body: {} }));
    if (editing && editing.original === p.slug) closeEditor();
    toast(t('siteEdit.deleted'));
  } catch (err) {
    toast(errorText(err), { tone: 'error' });
  }
}

// ---------- University pages: one post or the home page ----------

const emptyPage = (slug = '') => ({ slug, title: {}, summary: {}, blocks: [], cover: '', coverUrl: '', published: true, pinned: false });

const LANG_IDS = ['en', 'th'];
function fillLangs(base, value) {
  LANG_IDS.forEach((code) => { $(`#${base}-${code}`).value = (value && typeof value === 'object' ? value[code] : '') || ''; });
}
function readLangs(base, before) {
  const kept = before && typeof before === 'object' ? before : {};
  return { ...kept, ...Object.fromEntries(LANG_IDS.map((code) => [code, $(`#${base}-${code}`).value])) };
}
function firstLangInput(base) {
  return LANG_IDS.map((code) => $(`#${base}-${code}`)).find((el) => el.offsetParent !== null) || $(`#${base}-${LANG_IDS[0]}`);
}

async function openEditor(slug) {
  if (!(await leavePost())) return;
  let page = emptyPage();
  if (slug) {
    try {
      page = (await api(`/site/pages/${encodeURIComponent(slug)}`)).page;
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
      return;
    }
  }
  fillEditor(page, slug || '');
}

async function openHome() {
  if (state.home) return openEditor('index');
  if (await leavePost()) fillEditor(emptyPage('index'), '', true);
  return undefined;
}

function fillEditor(page, original, isHome = page.slug === 'index') {
  editing = { original, cover: page.cover, home: isHome, title: page.title, summary: page.summary, attachments: (page.attachments || []).map((a) => ({ ...a })) };
  clearErrors(editor);
  $('#se-editor-title').textContent = t(isHome ? 'siteEdit.homeTitle' : original ? 'siteEdit.editTitle' : 'siteEdit.newTitle');
  fillLangs('se-title', page.title);
  showAddress(original);
  $('#se-slug-field').hidden = isHome;
  $('#se-pinned-row').hidden = isHome;
  fillLangs('se-summary', page.summary);
  $('#se-category').value = (page.categories || []).join(', ');
  $('#se-category-field').hidden = isHome;
  renderAttachments();
  $('#se-published').checked = page.published;
  $('#se-pinned').checked = page.pinned;
  $('#se-ai').checked = page.aiPictures === true;
  setCover(page.cover, page.coverUrl);
  postBlocks.set(page.blocks);
  editing.saved = JSON.stringify(postBody());
  editor.hidden = false;
  editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
  firstLangInput('se-title').focus({ preventScroll: true });
}

function closeEditor() {
  editor.hidden = true;
  editor.reset();
  editing = null;
}

function postBody() {
  return {
    original: editing.original,
    slug: editing.home ? 'index' : '',
    title: readLangs('se-title', editing.title),
    summary: readLangs('se-summary', editing.summary),
    categories: editing.home ? [] : $('#se-category').value.split(',').map((x) => x.trim()).filter(Boolean),
    attachments: editing.attachments.map(({ file, name, size }) => ({ file, name, size })),
    blocks: postBlocks.get(),
    cover: editing.cover || '',
    published: $('#se-published').checked,
    pinned: $('#se-pinned').checked,
    aiPictures: $('#se-ai').checked,
  };
}

// A post's address is its number, given by the server on the first save (/edu/1, /edu/2, …).
function showAddress(slug) {
  const box = $('#se-address');
  if (slug && slug !== 'index') {
    const href = `/${state.settings.folder}/${slug}`;
    box.replaceChildren(h('a', { href, target: '_blank', rel: 'noopener' }, `${location.origin}${href}`));
  } else {
    box.replaceChildren(t('siteEdit.slugAuto', { folder: state.settings.folder }));
  }
}

async function uploadCover(input) {
  const r = await upload('/site/media/image', input, 'siteImage');
  if (r) setCover(r.file, r.url);
}

function addCategory(name) {
  const input = $('#se-category');
  const now = input.value.split(',').map((x) => x.trim()).filter(Boolean);
  if (!now.some((x) => x.toLowerCase() === name.toLowerCase())) input.value = [...now, name].join(', ');
  input.focus();
}

// ---------- Files to download under the post (PDF) ----------

function renderAttachments() {
  const list = editing ? editing.attachments : [];
  $('#se-files').replaceChildren(...list.map((a, i) => h('li', { class: 'se-file' },
    icon('docs'),
    h('input', { class: 'field__input', value: a.name.replace(/\.pdf$/i, ''), maxlength: 116, 'aria-label': t('siteEdit.fileName'), oninput: (e) => { a.name = `${e.target.value}.pdf`; } }),
    h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: () => { editing.attachments.splice(i, 1); renderAttachments(); } }, t('siteEdit.fileRemove')))));
  $('#se-file-add').closest('label').hidden = list.length >= 5;
}

async function addAttachment(input) {
  const r = await upload('/site/media/file', input, 'siteFile');
  if (!r || !editing) return;
  if (!editing.attachments.some((a) => a.file === r.file)) editing.attachments.push({ file: r.file, name: r.name, size: r.size });
  renderAttachments();
  toast(t('siteEdit.fileAdded'));
}

function setCover(file, url) {
  if (editing) editing.cover = file;
  $('#se-cover-preview').replaceChildren(url ? h('img', { src: url, alt: '' }) : h('span', { class: 'landing__empty' }, t('siteEdit.noCover')));
  $('#se-cover-remove').hidden = !file;
}

async function savePage(event) {
  event.preventDefault();
  if (!editing) return;
  clearErrors(editor);
  const button = $('#se-save');
  button.setAttribute('aria-busy', 'true');
  const current = editing;
  try {
    const body = postBody();
    const sent = JSON.stringify(body);
    const r = await api('/site/pages', { method: 'POST', body });
    render(r);
    if (editing === current) {
      const untouched = JSON.stringify(postBody()) === sent;
      editing.original = r.page.slug;
      if (!editing.home) showAddress(r.page.slug);
      editing.attachments = r.page.attachments.map((a) => ({ ...a }));
      renderAttachments();
      postBlocks.set(r.page.blocks);
      editing.saved = untouched ? JSON.stringify(postBody()) : sent;
    }
    toast(t('siteEdit.saved'));
  } catch (err) {
    if (err.data && err.data.fields) showErrors(editor, err.data.fields, '#se-error');
    else toast(errorText(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

// ---------- Settings: menu, highlighted button, slides, folder ----------

// One line per link: one name per language that is on, then the link. In the menu, a line starting with "-" goes in the list
// under the item above it. Links are saved %-encoded; they are shown here with their Thai readable again.
function decodeLink(url) {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
}
const lineOf = (m, lead = '') => `${lead}${textLine(m.name, decodeLink(m.url))}`;
const linksOf = (list) => (list || []).flatMap((m) => [m, ...(m.children || [])]).map((m) => ({ name: m.name, url: decodeLink(m.url) }));
let shownSettings = null;
const menuToText = (menu) => menu.flatMap((m) => [lineOf(m), ...(m.children || []).map((ch) => lineOf(ch, '- '))]).join('\n');
const menuFromText = (text, earlier = []) => {
  const items = [];
  const lines = text.split(/\r?\n/).map((raw) => raw.trim()).filter(Boolean);
  const read = readLines(lines.map((line) => line.replace(/^[-–•]\s*/, '')), earlier);
  for (const [i, line] of lines.entries()) {
    const sub = /^[-–•]\s*/.test(line);
    const { text: name, rest } = read[i];
    const item = { name, url: rest[0] || '' };
    if (sub && items.length) items[items.length - 1].children.push(item);
    else items.push({ ...item, children: [] });
  }
  return items;
};

const SAMPLE_MENU = [
  { name: { th: 'ข่าวสาร', en: 'News' }, url: '/news', children: [{ name: { th: 'ประกาศ', en: 'Announcements' }, url: '/news' }] },
  { name: { th: 'เกี่ยวกับมหาวิทยาลัย', en: 'About' }, url: '', children: [{ name: { th: 'ประวัติความเป็นมา', en: 'History' }, url: '/edu/1' }] },
  { name: { th: 'ติดต่อเรา', en: 'Contact' }, url: '#st-foot-contact', children: [] },
];

const SLIDE_WORDS = { title: ['siteEdit.slideTitle', 120], text: ['siteEdit.slideText', 240] };

function slideWordInputs(slide) {
  return h('div', { class: 'se-slide__words' }, ...Object.entries(SLIDE_WORDS).flatMap(([key, [label, max]]) => LANGUAGES.map((l) => {
    const name = t('bisite.inLang', { field: t(label), lang: l.label });
    return h('input', { class: 'field__input', 'data-words': key, 'data-in': l.code, lang: l.code, value: (slide[key] || {})[l.code] || '', maxlength: max, autocomplete: 'off', placeholder: name, 'aria-label': name });
  })));
}

function readSlideWords(li) {
  const kept = ((shownSettings && shownSettings.slides) || []).find((s) => s.file === li.dataset.file) || {};
  return Object.fromEntries(Object.keys(SLIDE_WORDS).map((key) => [key, {
    ...kept[key], ...Object.fromEntries([...li.querySelectorAll(`[data-words="${key}"]`)].map((el) => [el.dataset.in, el.value])),
  }]));
}

function renderSettings(settings, canChangeFolder) {
  shownSettings = settings;
  $('#se-menu').placeholder = menuToText(SAMPLE_MENU);
  $('#se-foot-links').placeholder = menuToText(SAMPLE_MENU.slice(0, 1).map((m) => ({ ...m, children: [] })));
  $('#se-folder').value = settings.folder;
  $('#se-folder-field').hidden = !canChangeFolder;
  $('#se-cta-th').value = settings.cta.label.th;
  $('#se-cta-en').value = settings.cta.label.en;
  $('#se-cta-url').value = settings.cta.url;
  $('#se-menu').value = menuToText(settings.menu);
  $('#se-foot-address-th').value = settings.footer.address.th;
  $('#se-foot-address-en').value = settings.footer.address.en;
  $('#se-foot-phone').value = settings.footer.phone;
  $('#se-foot-email').value = settings.footer.email.join(', ');
  $('#se-foot-links').value = menuToText(settings.footer.links);
  $('#se-slides').replaceChildren(...settings.slides.map(slideRow));
}

function slideRow(s) {
  return h('li', { class: 'se-slide', 'data-file': s.file },
    h('img', { src: s.url, alt: '', loading: 'lazy', width: 160, height: 60 }),
    h('input', { class: 'field__input', 'data-slide': 'alt', value: s.alt, maxlength: 200, placeholder: t('siteEdit.slideAlt'), 'aria-label': t('siteEdit.slideAlt') }),
    h('input', { class: 'field__input', 'data-slide': 'link', value: s.link, inputmode: 'url', spellcheck: 'false', placeholder: t('siteEdit.slideLink'), 'aria-label': t('siteEdit.slideLink') }),
    h('button', { type: 'button', class: 'btn btn--danger-soft btn--sm', onclick: (e) => { e.target.closest('li').remove(); toast(t('siteEdit.slideRemoved')); } }, t('siteEdit.slideRemove')),
    slideWordInputs(s));
}

async function addSlide(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  try {
    const r = await uploadFile('/site/slides', file, 'siteImage');
    input.value = '';
    state = r;
    const list = $('#se-slides');
    const added = r.settings.slides[r.settings.slides.length - 1];
    if (added && ![...list.children].some((li) => li.dataset.file === added.file)) {
      shownSettings = { ...shownSettings, slides: [...shownSettings.slides.filter((s) => s.file !== added.file), added] };
      list.append(slideRow(added));
      toast(t('siteEdit.slideAdded'));
    }
  } catch (err) {
    input.value = '';
    toast(err.code === 'banner_not_wide' ? t('admin.landing.bannerNotWide') : uploadErrorText(err), { tone: 'error' });
  }
}

async function saveSettings(event) {
  event.preventDefault();
  const form = $('#se-settings');
  clearErrors(form);
  const button = $('#se-settings-save');
  button.setAttribute('aria-busy', 'true');
  try {
    const saved = await withProof((proof) => api('/site/settings', {
      method: 'POST',
      body: {
        ...proof,
        folder: $('#se-folder').value,
        cta: { label: { th: $('#se-cta-th').value, en: $('#se-cta-en').value }, url: $('#se-cta-url').value.trim() },
        menu: menuFromText($('#se-menu').value, linksOf(shownSettings && shownSettings.menu)),
        footer: {
          address: { th: $('#se-foot-address-th').value, en: $('#se-foot-address-en').value },
          phone: $('#se-foot-phone').value,
          email: $('#se-foot-email').value,
          links: menuFromText($('#se-foot-links').value, linksOf(shownSettings && shownSettings.footer.links)),
        },
        slides: [...$('#se-slides').children].map((li) => ({
          file: li.dataset.file,
          alt: li.querySelector('[data-slide="alt"]').value,
          link: li.querySelector('[data-slide="link"]').value.trim(),
          ...readSlideWords(li),
        })),
      },
    }));
    render(saved);
    renderSettings(saved.settings, saved.canChangeFolder);
    toast(t('siteEdit.settingsSaved'));
  } catch (err) {
    if (err.data && err.data.fields) showErrors(form, err.data.fields, '#se-settings-error');
    else if (err.code !== 'cancelled') toast(errorText(err), { tone: 'error' });
  } finally {
    button.removeAttribute('aria-busy');
  }
}

// ---------- Field errors ----------

function clearErrors(form) {
  form.querySelectorAll('[data-error-for]').forEach((p) => { p.hidden = true; p.textContent = ''; });
  form.querySelectorAll('.form-error').forEach((p) => { p.hidden = true; });
}

function showErrors(form, fields, boxSel) {
  for (const [path, code] of Object.entries(fields)) {
    const box = form.querySelector(`[data-error-for="${path}"]`);
    if (box) {
      box.textContent = t(`siteEdit.error.${code}`);
      box.hidden = false;
    }
  }
  const all = $(boxSel);
  all.textContent = t('admin.saveInvalid');
  all.hidden = false;
}
