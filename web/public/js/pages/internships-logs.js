import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { showRefusal, clearRefusal } from '../core/field-errors.js';
import { enc, inError, field, span, when, counter } from './internships-common.js';

const TEXT_MAX = 3000;

function weekRow(i, w, log, data, { own, supervisor, reload }) {
  const status = log ? log.status : 'empty';
  const head = h('div', { class: 'in-card__head' },
    h('strong', {}, t('internships.weekN', { n: w.week })), h('span', { class: 'in-hint' }, span(w.from, w.to)),
    h('span', { class: `in-status in-status--log-${status}` }, t(`internships.log.${status}`)), log ? h('span', { class: 'in-hint' }, t('internships.hoursN', { n: log.hours })) : null);
  const error = h('p', { class: 'in-warn', role: 'alert', hidden: true });
  const inputs = {};
  const show = (err, words = inError) => showRefusal({ inputs, err, box: error, text: words });
  const future = w.from > data.today;
  const locked = log && (log.status === 'reviewed' || (log.status === 'submitted' && log.editUntil && Date.now() > Date.parse(log.editUntil)));
  const parts = [head];
  if (own && !future && !locked && data.status === 'approved') {
    let cur = log;
    const text = h('textarea', { rows: '5', maxlength: String(TEXT_MAX) });
    text.value = log ? log.text : '';
    const hours = h('input', { type: 'number', min: '0', max: String(data.logHoursMax), step: '1', inputmode: 'numeric', value: String(log ? log.hours : 0) });
    const save = h('button', { type: 'submit', class: 'btn btn--outline btn--sm' }, t('internships.save'));
    const send = h('button', { type: 'button', class: 'btn btn--primary btn--sm', hidden: Boolean(log && log.status !== 'draft') }, t('internships.submitLog'));
    Object.assign(inputs, { text, hours });
    for (const el of [text, hours]) el.addEventListener('input', () => { error.hidden = true; });
    const form = h('form', { class: 'in-form', novalidate: true }, field(t('internships.logText'), text), counter(text, TEXT_MAX), field(t('internships.hours'), hours, t('internships.hoursHint', { max: data.logHoursMax })),
      log && log.status === 'submitted' && log.editUntil ? h('p', { class: 'in-hint' }, t('internships.editUntil', { at: when(log.editUntil) })) : null, error, h('div', { class: 'in-actions' }, save, send));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearRefusal(inputs, error);
      save.setAttribute('aria-busy', 'true');
      try {
        const saved = await api(`/internships/${enc(i.id)}/logs/${w.week}`, { method: 'PUT', body: { version: cur ? cur.version : 0, text: text.value, hours: Number(hours.value) } });
        cur = saved.log;
        await reload();
      } catch (err) {
        show(err);
      } finally {
        save.removeAttribute('aria-busy');
      }
    });
    send.addEventListener('click', async () => {
      clearRefusal(inputs, error);
      if (!text.value.trim()) {
        show({ code: 'log_text', at: 'text' }, () => t('internships.logTextNeeded'));
        return;
      }
      send.setAttribute('aria-busy', 'true');
      try {
        const saved = await api(`/internships/${enc(i.id)}/logs/${w.week}`, { method: 'PUT', body: { version: cur ? cur.version : 0, text: text.value, hours: Number(hours.value) } });
        cur = saved.log;
        await api(`/internships/${enc(i.id)}/logs/${w.week}/submit`, { method: 'POST', body: { version: cur.version } });
        await reload();
      } catch (err) {
        show(err);
      } finally {
        send.removeAttribute('aria-busy');
      }
    });
    parts.push(form);
  } else if (log) {
    parts.push(h('p', { class: 'in-text' }, log.text || '-'));
  } else if (future) {
    parts.push(h('p', { class: 'in-hint' }, t('internships.futureWeek')));
  }
  if (log && log.comment) parts.push(h('p', { class: 'in-note' }, `${t('internships.comment')}: ${log.comment}`));
  if (supervisor && log && log.status === 'submitted') {
    const comment = h('textarea', { rows: '2', maxlength: '1000' });
    const review = h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, t('internships.markReviewed'));
    const form = h('form', { class: 'in-form' }, field(t('internships.comment'), comment), error, h('div', { class: 'in-actions' }, review));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      error.hidden = true;
      review.setAttribute('aria-busy', 'true');
      try {
        await api(`/internships/${enc(i.id)}/logs/${w.week}/review`, { method: 'POST', body: { version: log.version, comment: comment.value } });
        await reload();
      } catch (err) {
        show(err);
      } finally {
        review.removeAttribute('aria-busy');
      }
    });
    parts.push(form);
  }
  return h('li', { class: 'in-card' }, ...parts);
}

export async function renderLogs(box, i, { own = false, supervisor = false, onError = () => {} } = {}) {
  const reload = () => renderLogs(box, i, { own, supervisor, onError }).catch(onError);
  const data = await api(`/internships/${enc(i.id)}/logs`);
  const byWeek = new Map(data.items.map((l) => [l.week, l]));
  const total = data.items.filter((l) => l.status !== 'draft').reduce((n, l) => n + l.hours, 0);
  box.replaceChildren(
    h('h3', { class: 'in-subtitle' }, t('internships.logsTitle')),
    h('p', { class: 'in-hint' }, t('internships.logsSummary', { weeks: data.weeks.length, done: data.items.filter((l) => l.status !== 'draft').length, hours: total })),
    h('ol', { class: 'in-weeks' }, ...data.weeks.map((w) => weekRow(i, w, byWeek.get(w.week) || null, data, { own, supervisor, reload }))),
  );
}
