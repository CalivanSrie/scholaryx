import { h } from '../../core/dom.js';
import { api } from '../../core/api.js';
import { t } from '../../core/i18n.js';
import { toast } from '../../core/toast.js';
import { confirmBox } from '../confirm.js';
import { myRecordPhoto, recordPhotoOf, withdrawRecordPhoto, recordPhotoSrc, recordPhotoText } from '../record-photo.js';
import { caseOf, reasonOf } from './pending.js';

export async function loadPhotos(own, userId) {
  try {
    return await (own ? myRecordPhoto() : recordPhotoOf(userId));
  } catch {
    return null;
  }
}

export async function photoOutcome() {
  try {
    const list = (await api('/workflow/mine?limit=20')).items;
    const last = list.find((c) => c.type === 'record.photo');
    if (!last || (last.status !== 'rejected' && last.status !== 'returned')) return null;
    return { status: last.status, reason: reasonOf(await caseOf(last.id)) };
  } catch {
    return null;
  }
}

function picture(photo, label, { pending = false } = {}) {
  const box = h('figure', { class: `rec-photo${pending ? ' rec-photo--wait' : ''}` });
  if (!photo) {
    box.append(h('div', { class: 'rec-photo__none' }, t('recpage.noPhoto')), h('figcaption', {}, label));
    return box;
  }
  if (photo && photo.kind === 'removal') {
    box.append(h('div', { class: 'rec-photo__none' }, t('recpage.removalAsk')), h('figcaption', {}, label, h('span', { class: 'status-tag rec-tag rec-tag--wait' }, t('recpage.waiting'))));
    return box;
  }
  const img = h('img', { class: 'rec-photo__img', src: recordPhotoSrc(photo), alt: label, width: 150, height: 200, decoding: 'async' });
  img.addEventListener('error', () => {
    img.replaceWith(h('div', { class: 'rec-photo__none' }, t('recpage.photoUnavailable')));
  }, { once: true });
  box.append(img, h('figcaption', {}, label, pending ? h('span', { class: 'status-tag rec-tag rec-tag--wait' }, t('recpage.waiting')) : null));
  return box;
}

export function photoCard({ photos, own, outcome, onChange, onWithdrawn }) {
  if (!photos) return null;
  const { current, pending } = photos;
  const tools = [];
  if (own && !pending) {
    tools.push(h('button', { type: 'button', class: 'btn btn--soft btn--sm', onclick: onChange }, t(current ? 'recpage.changePhoto' : 'recpage.addPhoto')));
  }
  if (own && pending) {
    const withdraw = h('button', { type: 'button', class: 'btn btn--outline btn--sm' }, t('recpage.withdrawPhoto'));
    withdraw.addEventListener('click', async () => {
      if (!(await confirmBox(t('recpage.withdrawPhotoConfirm'), { confirmLabel: t('recpage.withdrawPhoto') }))) return;
      withdraw.setAttribute('aria-busy', 'true');
      try {
        await withdrawRecordPhoto(pending.id);
        toast(t('recpage.withdrawn'));
        await onWithdrawn();
      } catch (err) {
        toast(recordPhotoText(err), { tone: 'error' });
      } finally {
        withdraw.removeAttribute('aria-busy');
      }
    });
    tools.push(withdraw);
  }
  return h('div', { class: 'rec-photos' },
    h('div', { class: 'rec-photos__pair' },
      picture(current, t('recpage.currentPhoto')),
      pending ? picture(pending, t('recpage.pendingPhoto'), { pending: true }) : null),
    outcome && !pending ? h('p', { class: 'rec-card__reason' }, t(outcome.status === 'rejected' ? 'recpage.photoRejected' : 'recpage.photoReturned'), outcome.reason ? ` ${outcome.reason}` : '') : null,
    pending ? h('p', { class: 'rec-group__note' }, t('recpage.photoPendingNote')) : null,
    tools.length ? h('div', { class: 'rec-actions-row' }, tools) : null);
}
