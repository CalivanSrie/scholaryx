export const APP_PAGES = ['/login', '/forgot', '/reset', '/invite', '/verify', '/home', '/hub', '/request', '/status', '/profile', '/sign-ins', '/console', '/staff', '/sign', '/teacher', '/inbox', '/academics', '/teaching-timetables', '/class-timetable', '/certificates', '/record', '/grade-entry', '/grade-office', '/grades', '/registration', '/registration-office', '/exam-office', '/assistance', '/absences', '/graduation', '/standing', '/competency', '/class-lists', '/credit-transfer', '/thesis', '/integrity', '/attendance', '/attend', '/assignments', '/evaluation', '/evaluation-office', '/advisor', '/advisees', '/feedback-send', '/feedback-office', '/issues', '/issues-office', '/bookings', '/bookings-office', '/fees', '/fees-office', '/scholarships', '/scholarships-office', '/activities', '/activities-office', '/internships', '/internships-office', '/intern-evaluate', '/privacy', '/access-log', '/announcements', '/calendar-links', '/data-quality', '/system-health', '/dashboard', '/privacy-office', '/stats-export', '/integrations', '/backups', '/admissions-office'];

export const inApp = /\bScholaryxApp\/\d/.test(navigator.userAgent) || document.documentElement.hasAttribute('data-app');

export const appHeaders = () => (inApp ? { 'X-Scholaryx-App': '1' } : {});

export function opensInApp(href) {
  let url;
  try {
    url = new URL(href, location.href);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  if (url.origin !== location.origin) return false;
  const path = url.pathname;
  return APP_PAGES.includes(path) || path.startsWith('/api/') || /\/[^/]+\.[a-z0-9]{1,8}$/i.test(path);
}

export function openOutside(href) {
  const url = new URL(href, location.href).href;
  const cap = window.Capacitor;
  const plugins = (cap && cap.PluginHeaders) || [];
  if (cap && typeof cap.nativePromise === 'function' && plugins.some((p) => p && p.name === 'AppLauncher')) {
    return cap.nativePromise('AppLauncher', 'openUrl', { url }).catch(() => window.open(url, '_blank', 'noopener'));
  }
  window.open(url, '_blank', 'noopener');
  return Promise.resolve();
}

let ready = false;

export function appHasPasskeys() {
  const plugins = (window.Capacitor && window.Capacitor.PluginHeaders) || [];
  return document.documentElement.hasAttribute('data-app-links') && typeof window.PublicKeyCredential === 'function' && plugins.some((p) => p && p.name === 'ScxPasskey');
}

export function phoneNotices() {
  const cap = window.Capacitor;
  if (!inApp || !cap || typeof cap.nativePromise !== 'function' || !(cap.PluginHeaders || []).some((p) => p && p.name === 'ScxNotices')) return null;
  return (method, options = {}) => cap.nativePromise('ScxNotices', method, options);
}

export async function stopPhoneNotices() {
  const ask = phoneNotices();
  if (ask) await ask('stop').catch(() => {});
}

export function dropPhoneFiles() {
  const cap = window.Capacitor;
  if (!inApp || !cap || typeof cap.nativePromise !== 'function' || !(cap.PluginHeaders || []).some((p) => p && p.name === 'ScxShell')) return;
  cap.nativePromise('ScxShell', 'dropFiles', {}).catch(() => {});
}

export async function offerServerChange(row, button) {
  const cap = window.Capacitor;
  if (!inApp || !cap || !(cap.PluginHeaders || []).some((p) => p && p.name === 'ScxServer')) return;
  const info = await cap.nativePromise('ScxServer', 'info', {}).catch(() => null);
  if (!info || !info.choose) return;
  button.addEventListener('click', () => cap.nativePromise('ScxServer', 'change', {}));
  row.hidden = false;
}

export function setUpApp() {
  if (!inApp || ready) return;
  ready = true;
  document.documentElement.setAttribute('data-app', '');
  if (appHasPasskeys()) document.documentElement.setAttribute('data-app-passkey', '');
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0) return;
    const link = e.target.closest && e.target.closest('a[href]');
    if (!link || link.hasAttribute('download') || opensInApp(link.href)) return;
    e.preventDefault();
    openOutside(link.href);
  });
  import('./app-files.js').then((m) => m.setUpAppFiles()).catch((err) => console.error(err));
  import('./app-touch.js').then((m) => { m.setUpSheetDrag(); m.setUpChipRows(); }).catch((err) => console.error(err));
}
