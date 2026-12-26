import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { formatDate } from '../core/format.js';
import { attError, codeBox } from './attendance-common.js';

const SESSION_ID = /^ats_[0-9a-f-]{36}$/;
const TOKEN = /^[A-Za-z0-9_-]{22}$/;

start(async () => {
  const params = new URLSearchParams(location.search);
  const sessionId = params.get('s') || '';
  const token = params.get('t') || '';
  if (params.has('s') || params.has('t')) history.replaceState(null, '', '/attend');
  await boot({ page: 'attend', titleKey: 'attendance.checkInTitle' });
  const box = $('#att-attend');
  const back = h('a', { class: 'btn btn--outline', href: '/attendance' }, t('attendance.toMine'));
  if (!SESSION_ID.test(sessionId) || !TOKEN.test(token)) {
    const bad = sessionId || token ? h('p', { class: 'att-result', role: 'alert' }, t('attendance.linkBad')) : '';
    box.replaceChildren(bad, codeBox(), back);
    return;
  }
  const result = h('p', { class: 'att-result', role: 'status', 'aria-live': 'polite' }, t('attendance.checkingIn'));
  box.replaceChildren(result);
  try {
    const r = await api('/attendance/check-in', { method: 'POST', body: { sessionId, token } });
    result.textContent = t('attendance.checkedIn', { course: `${r.courseCode} ${r.section}`, status: t(`attendance.status.${r.status}`), date: formatDate(r.date) });
    result.classList.add('att-result--ok');
    box.append(back);
  } catch (err) {
    const broken = Boolean(err) && (err.status === 404 || err.code === 'invalid_fields');
    result.textContent = broken ? t('attendance.linkBad') : attError(err);
    if (broken || (err && (err.code === 'code_expired' || err.code === 'not_open'))) box.append(codeBox());
    box.append(back);
  }
});
