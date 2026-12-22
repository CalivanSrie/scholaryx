import { api } from '../core/api.js';
import { h, icon, debounce } from '../core/dom.js';
import { t, pick } from '../core/i18n.js';
import { enc, acError, sessionText, field, selectOf } from './activities-common.js';

const camera = { stream: null, timer: 0 };

function stopCamera() {
  if (camera.timer) clearInterval(camera.timer);
  camera.timer = 0;
  if (camera.stream) camera.stream.getTracks().forEach((track) => track.stop());
  camera.stream = null;
}

window.addEventListener('hashchange', stopCamera);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
});

function resultBox(kind, main, sub) {
  const marks = { ok: 'check', again: 'clock', no: 'alert' };
  return h('div', { class: `ac-result ac-result--${kind}`, role: 'status' }, icon(marks[kind]),
    h('div', { class: 'ac-result__text' }, h('p', { class: 'ac-result__main' }, main), sub ? h('p', { class: 'ac-result__sub' }, sub) : ''));
}

function nearest(sessions) {
  const now = Date.now();
  let best = sessions[0];
  let gap = Infinity;
  for (const s of sessions) {
    const mid = Date.parse(`${s.date}T${s.start}:00`);
    const d = Math.abs(mid - now);
    if (d < gap) {
      gap = d;
      best = s;
    }
  }
  return best;
}

async function loadActivities(office) {
  const urls = ['/activities/office?limit=100&staff=1'];
  if (office) urls.push('/activities/office?limit=100&status=open', '/activities/office?limit=100&status=closed');
  const lists = await Promise.all(urls.map((u) => api(u)));
  const seen = new Map();
  for (const l of lists) for (const a of l.items) seen.set(a.id, a);
  return [...seen.values()].filter((a) => ['open', 'closed'].includes(a.status)).sort((a, b) => (a.firstStartsAt < b.firstStartsAt ? -1 : 1));
}

export async function scanView(box, { say, office }) {
  stopCamera();
  const activities = await loadActivities(office);
  if (!activities.length) {
    box.replaceChildren(h('p', { class: 'ac-hint' }, t('activities.scan.none')));
    return;
  }
  const pickActivity = selectOf(activities.map((a) => ({ value: a.id, label: `${pick(a.name) || a.ref} (${a.ref})` })), activities[0].id);
  const pickSession = h('select', {});
  const out = h('div', { class: 'ac-scan', 'aria-live': 'polite' });
  const counter = h('p', { class: 'ac-hint' });
  const current = () => activities.find((a) => a.id === pickActivity.value);
  const fillSessions = () => {
    const a = current();
    const near = nearest(a.sessions);
    pickSession.replaceChildren(...a.sessions.map((s) => h('option', { value: s.id, selected: s.id === near.id }, sessionText(s))));
    refreshCount().catch(() => {});
  };
  async function refreshCount() {
    const data = await api(`/activities/office/${enc(pickActivity.value)}/sign-ups?limit=1`);
    const row = data.sessions.find((s) => s.sessionId === pickSession.value);
    counter.textContent = t('activities.scan.count', { n: row ? row.count : 0 });
  }
  const send = async (body) => {
    try {
      const data = await api(`/activities/office/${enc(pickActivity.value)}/checkin`, { method: 'POST', body: { sessionId: pickSession.value, ...body } });
      out.replaceChildren(resultBox(data.already ? 'again' : 'ok', data.person.name || data.person.studentId, `${data.person.studentId} · ${data.already ? t('activities.scan.already') : t('activities.scan.done')}`));
      refreshCount().catch(() => {});
    } catch (err) {
      out.replaceChildren(resultBox('no', t('activities.scan.failed'), acError(err)));
    }
  };
  pickActivity.addEventListener('change', fillSessions);
  pickSession.addEventListener('change', () => refreshCount().catch(() => {}));

  const video = h('video', { class: 'ac-video', playsinline: true, muted: true, hidden: true, 'aria-label': t('activities.scan.cameraLabel') });
  const cameraButton = h('button', { type: 'button', class: 'btn btn--primary' }, icon('qr'), t('activities.scan.startCamera'));
  const supported = 'BarcodeDetector' in window && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function';
  cameraButton.hidden = !supported;
  cameraButton.addEventListener('click', async () => {
    if (camera.stream) {
      stopCamera();
      video.hidden = true;
      cameraButton.lastChild.textContent = t('activities.scan.startCamera');
      return;
    }
    try {
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      camera.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      video.srcObject = camera.stream;
      video.hidden = false;
      await video.play();
      cameraButton.lastChild.textContent = t('activities.scan.stopCamera');
      let last = '';
      let lastAt = 0;
      let busy = false;
      camera.timer = setInterval(async () => {
        if (busy) return;
        busy = true;
        try {
          const found = await detector.detect(video);
          const text = found.length ? found[0].rawValue : '';
          if (text && (text !== last || Date.now() - lastAt > 4000)) {
            last = text;
            lastAt = Date.now();
            await send({ token: text });
          }
        } catch {
          last = '';
        } finally {
          busy = false;
        }
      }, 400);
    } catch {
      stopCamera();
      video.hidden = true;
      out.replaceChildren(resultBox('no', t('activities.scan.cameraFailed'), t('activities.scan.useSearch')));
    }
  });

  const q = h('input', { type: 'search', maxlength: '60', autocomplete: 'off' });
  const found = h('ul', { class: 'ac-found' });
  const look = debounce(async () => {
    found.replaceChildren();
    if (q.value.trim().length < 2) return;
    try {
      const data = await api(`/activities/office/people?q=${enc(q.value.trim())}&activityId=${enc(pickActivity.value)}`);
      found.replaceChildren(...data.items.map((p) => {
        const b = h('button', { type: 'button', class: 'btn btn--outline' }, t('activities.scan.checkIn', { name: p.name, id: p.studentId }));
        b.addEventListener('click', async () => {
          b.setAttribute('aria-busy', 'true');
          await send({ userId: p.id });
          b.removeAttribute('aria-busy');
        });
        return h('li', {}, b);
      }));
      if (!data.items.length) found.append(h('li', { class: 'ac-hint' }, t('activities.scan.noPerson')));
    } catch (err) {
      say(acError(err));
    }
  }, 300);
  q.addEventListener('input', look);
  pickActivity.addEventListener('change', look);
  fillSessions();
  box.replaceChildren(
    h('p', { class: 'ac-hint' }, t('activities.scan.hint')),
    h('div', { class: 'ac-bar' }, field(t('activities.col.activity'), pickActivity), field(t('activities.hours.session'), pickSession)),
    counter, h('div', { class: 'ac-actions' }, cameraButton), video, out,
    h('h3', { class: 'ac-subtitle' }, t('activities.scan.searchTitle')), h('p', { class: 'ac-hint' }, t('activities.scan.searchHint')), field(t('activities.scan.searchLabel'), q), found);
}
