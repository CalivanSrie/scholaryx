import { appHeaders } from './app-shell.js';
import { ApiError } from './api.js';
import { errorText } from './errors.js';
import { t } from './i18n.js';
import { toast } from './toast.js';

const NOT_FILES = /^\/api\/auth\//;
const blobs = new Map();

function has(name) {
  const cap = window.Capacitor;
  return Boolean(cap && typeof cap.nativePromise === 'function' && (cap.PluginHeaders || []).some((p) => p && p.name === name));
}

const native = (plugin, method, options) => window.Capacitor.nativePromise(plugin, method, options);
const canSave = () => has('ScxShell') || (has('Filesystem') && has('Share'));

function keepBlobs() {
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (source) => {
    const url = create(source);
    if (source instanceof Blob) blobs.set(url, source);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    blobs.delete(url);
    revoke(url);
  };
}

export function isFileLink(link) {
  const url = new URL(link.href, location.href);
  if (url.protocol === 'blob:') return blobs.has(link.href);
  if (url.origin !== location.origin || NOT_FILES.test(url.pathname)) return false;
  return link.hasAttribute('download') || url.pathname.startsWith('/api/');
}

export function nameFrom(disposition, fallback) {
  const text = String(disposition || '');
  const wide = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(text);
  let name = '';
  if (wide) {
    try {
      name = decodeURIComponent(wide[1].trim());
    } catch {
      name = '';
    }
  }
  if (!name) name = (/filename\s*=\s*"([^"]*)"/i.exec(text) || [])[1] || fallback || '';
  const clean = [...name].map((c) => (c < ' ' || '\\/:*?"<>|'.includes(c) ? '_' : c)).join('').replace(/^[.\s]+/, '').trim();
  return clean || 'file';
}

async function fetchFile(link) {
  const url = new URL(link.href, location.href);
  let res;
  try {
    res = await fetch(url.href, { credentials: 'same-origin', headers: appHeaders() });
  } catch {
    throw new ApiError(0, 'offline');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, (data && data.error) || 'request_failed', data, Number(res.headers.get('Retry-After')) || 0);
  }
  const last = decodeURIComponent(url.pathname.split('/').pop() || '');
  return { blob: await res.blob(), name: nameFrom(res.headers.get('Content-Disposition'), link.download || last) };
}

const base64 = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

function opensCalendar() {
  const shell = ((window.Capacitor && window.Capacitor.PluginHeaders) || []).find((p) => p && p.name === 'ScxShell');
  return Boolean(shell && (shell.methods || []).some((m) => m && m.name === 'openCalendar'));
}

async function hand({ blob, name }) {
  const data = await base64(blob);
  if (/^text\/calendar\b/.test(blob.type || '') && opensCalendar()) {
    const { opened } = await native('ScxShell', 'openCalendar', { data });
    if (opened) return;
    const { confirmBox } = await import('../components/confirm.js');
    if (!await confirmBox(t('calendar.file.none'), { title: t('calendar.file.noneTitle'), confirmLabel: t('calendar.file.save') })) return;
  }
  if (has('ScxShell')) {
    const done = await native('ScxShell', 'saveFile', { name, type: (blob.type || '').split(';')[0] || 'application/octet-stream', data });
    if (done && done.saved) toast(t('common.fileSaved'));
    return;
  }
  const path = `scx-files/${name}`;
  const { uri } = await native('Filesystem', 'writeFile', { path, data, directory: 'CACHE', recursive: true });
  try {
    await native('Share', 'share', { files: [uri] });
  } catch (err) {
    if (!/cancel/i.test(String(err && err.message))) throw err;
  } finally {
    await native('Filesystem', 'deleteFile', { path, directory: 'CACHE' }).catch(() => {});
  }
}

async function save(link) {
  if (link.getAttribute('aria-busy') === 'true') return;
  const kept = blobs.get(link.href);
  link.setAttribute('aria-busy', 'true');
  try {
    await hand(kept ? { blob: kept, name: nameFrom('', link.download) } : await fetchFile(link));
  } catch (err) {
    toast(err instanceof ApiError ? errorText(err) : t('common.fileFailed'), { tone: 'error' });
  } finally {
    link.removeAttribute('aria-busy');
  }
}

function setUpPrint() {
  if (!has('ScxShell')) {
    document.documentElement.setAttribute('data-no-print', '');
    return;
  }
  for (const type of ['beforeprint', 'afterprint']) {
    window.addEventListener(type, (e) => {
      if (e.isTrusted) e.stopImmediatePropagation();
    }, true);
  }
  window.print = () => {
    window.dispatchEvent(new Event('beforeprint'));
    native('ScxShell', 'print', { title: document.title })
      .catch(() => toast(t('common.fileFailed'), { tone: 'error' }))
      .finally(() => window.dispatchEvent(new Event('afterprint')));
  };
}

function barStyleAt(y) {
  const el = document.elementFromPoint(innerWidth / 2, y);
  if (!el) return '';
  const ink = (getComputedStyle(el).color.match(/[\d.]+/g) || []).slice(0, 3).reduce((sum, n) => sum + Number(n), 0);
  return ink > 382 ? 'DARK' : 'LIGHT';
}

const pagesChangePlaces = () => CSS.supports('selector(:active-view-transition)') && document.documentElement.matches(':active-view-transition');

function pageLiesUnder(side) {
  const probe = document.createElement('div');
  probe.style.cssText = `position:fixed;visibility:hidden;height:env(safe-area-inset-${side},0px)`;
  document.documentElement.append(probe);
  const { height } = probe.getBoundingClientRect();
  probe.remove();
  return height > 0;
}

function followBars() {
  if (!has('SystemBars')) return;
  const bars = has('ScxShell') ? [['NavigationBar', 'bottom', () => innerHeight - 3], ['StatusBar', 'top', () => 3]] : [['StatusBar', 'top', () => 3]];
  const now = {};
  let under = {};
  let waiting = false;
  const look = () => {
    if (pagesChangePlaces()) {
      setTimeout(() => requestAnimationFrame(look), 100);
      return;
    }
    waiting = false;
    for (const [bar, side, y] of bars) {
      const style = under[side] ? barStyleAt(y()) : 'DEFAULT';
      if (!style || now[bar] === style) continue;
      now[bar] = style;
      native('SystemBars', 'setStyle', { bar, style }).catch(() => {});
    }
  };
  const soon = () => {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(look);
  };
  const measure = () => {
    under = Object.fromEntries(bars.map(([, side]) => [side, pageLiesUnder(side)]));
    soon();
  };
  window.addEventListener('scroll', soon, { passive: true });
  for (const type of ['resize', 'pageshow', 'load']) window.addEventListener(type, measure, { passive: true });
  measure();
}

function setUpTouch() {
  const cap = window.Capacitor;
  const shell = ((cap && cap.PluginHeaders) || []).find((p) => p && p.name === 'ScxShell');
  if (!shell || !(shell.methods || []).some((m) => m && m.name === 'haptic')) return;
  document.addEventListener('scx:sent', (e) => {
    if (e.detail && e.detail.ok) native('ScxShell', 'haptic', {}).catch(() => {});
  });
}

export function setUpAppFiles() {
  followBars();
  setUpTouch();
  setUpPrint();
  if (has('ScxShell')) import('./app-photo.js').then((m) => m.setUpPhotos()).catch(() => {});
  if (!canSave()) return;
  keepBlobs();
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const link = e.target.closest && e.target.closest('a[href]');
    if (!link || !isFileLink(link)) return;
    e.preventDefault();
    save(link);
  });
}
