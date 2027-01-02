// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { ApiError } from '../core/api.js';
import { appHeaders } from '../core/app-shell.js';
import { h, icon } from '../core/dom.js';
import { t, getLang } from '../core/i18n.js';
import { errorText } from '../core/errors.js';
import { toast } from '../core/toast.js';

async function fetchCalendar(sources) {
  let res;
  try {
    res = await fetch(`/api/calendar/file?sources=${sources.map(encodeURIComponent).join(',')}&lang=${encodeURIComponent(getLang())}`, { credentials: 'same-origin', headers: appHeaders() });
  } catch {
    throw new ApiError(0, 'offline');
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, (data && data.error) || 'request_failed', data, Number(res.headers.get('Retry-After')) || 0);
  }
  return res.blob();
}

export function calendarFileButton(sourcesNow) {
  const button = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, icon('calendar'), h('span', {}, t('calendar.file.button')));
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-busy') === 'true') return;
    const sources = sourcesNow();
    if (!sources.length) {
      toast(t('calendar.error.sources'), { tone: 'error' });
      return;
    }
    button.setAttribute('aria-busy', 'true');
    try {
      const url = URL.createObjectURL(await fetchCalendar(sources));
      const link = h('a', { href: url, download: 'scholaryx.ics', hidden: true });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      toast(errorText(err), { tone: 'error' });
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
  return button;
}
