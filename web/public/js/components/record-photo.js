import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { api, uploadBytes, ApiError } from '../core/api.js';
import { errorText } from '../core/errors.js';

const OUT_W = 600;
const OUT_H = 800;
const MIN_SQUARE = 240;
const MAX_PHOTO_IN = 20 * 1024 * 1024;
const PHOTO_SIZES = [[900, 1200], [750, 1000], [600, 800]];
const AVATAR_SIZES = [[512, 512], [384, 384], [256, 256]];
const PHOTO_MAX_BYTES = 2.5 * 1024 * 1024;
const AVATAR_MAX_BYTES = 1024 * 1024;
const ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';

const ERRORS = {
  photo_shape: 'recphoto.error.photoShape',
  avatar_missing: 'recphoto.error.avatarMissing',
  crop_invalid: 'recphoto.error.cropInvalid',
  photo_pending: 'recphoto.error.photoPending',
  not_pending: 'recphoto.error.notPending',
  case_closed: 'recphoto.error.notPending',
  already_decided: 'recphoto.error.alreadyDecided',
  nothing_to_remove: 'recphoto.error.nothingToRemove',
  records_students_only: 'recphoto.error.studentsOnly',
  avatar_by_record: 'recphoto.error.avatarByRecord',
  photo_too_small: 'recphoto.error.tooSmall',
  image_unreadable: 'recphoto.error.unreadable',
  file_too_large: 'recphoto.error.tooLarge',
};

export const recordPhotoText = (err) => (err && ERRORS[err.code] ? t(ERRORS[err.code]) : errorText(err));

export const myRecordPhoto = () => api('/records/me/photo');

export const recordPhotoOf = (userId) => api(`/records/${encodeURIComponent(userId)}/photo`);

export const withdrawRecordPhoto = (id) => api(`/records/photos/${encodeURIComponent(id)}/withdraw`, { method: 'POST', body: {} });

export const requestRecordPhotoRemoval = () => api('/records/me/photo/removal', { method: 'POST', body: {} });

export function recordPhotoSrc(photo, part = 'photo') {
  if (!photo || !photo.id || photo.kind === 'removal') return '';
  const q = new URLSearchParams({ v: photo.v || '' });
  if (part === 'avatar') q.set('part', 'avatar');
  return `/api/records/photos/${encodeURIComponent(photo.id)}?${q}`;
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function moveWithKeys(el, move) {
  el.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 40 : 8;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!d) return;
    e.preventDefault();
    move(d[0], d[1]);
  });
}

function moveWithPointer(canvas, move) {
  let last = null;
  canvas.addEventListener('pointerdown', (e) => {
    last = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!last) return;
    const scale = canvas.width / Math.max(1, canvas.getBoundingClientRect().width);
    move((e.clientX - last.x) * scale, (e.clientY - last.y) * scale);
    last = { x: e.clientX, y: e.clientY };
  });
  const stop = () => { last = null; };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
}

const NUDGES = [
  ['recphoto.moveLeft', 'chevron-left', -40, 0],
  ['recphoto.moveUp', 'chevron-down', 0, -40],
  ['recphoto.moveDown', 'chevron-down', 0, 40],
  ['recphoto.moveRight', 'chevron-right', 40, 0],
];

let seq = 0;

export function recordPhotoPicker({ onSent = () => {}, onCancel = null } = {}) {
  const id = `recphoto-${++seq}`;
  const root = h('section', { class: 'recphoto', 'aria-labelledby': `${id}-title` });
  const title = h('h2', { class: 'recphoto__title', id: `${id}-title` }, t('recphoto.title'));
  const status = h('p', { class: 'recphoto__step', 'aria-live': 'polite' });
  const error = h('p', { class: 'form-error recphoto__error', role: 'alert', hidden: true });
  const body = h('div', { class: 'recphoto__body' });
  root.append(title, status, error, body);

  let picture = null;
  let base = null;
  let frame = null;
  let square = null;
  let made = null;
  let removable = false;
  let choices = null;
  const urls = [];

  const showError = (err) => {
    error.textContent = err ? recordPhotoText(err) : '';
    error.hidden = !err;
  };
  const freeUrls = () => {
    while (urls.length) URL.revokeObjectURL(urls.pop());
  };
  const cancelButton = () => (onCancel ? h('button', { type: 'button', class: 'btn btn--outline', 'data-cancel': '', onclick: () => { freeUrls(); onCancel(); } }, t('recphoto.cancel')) : null);

  function offerRemoval() {
    if (!removable || !choices || !body.contains(choices) || choices.querySelector('[data-remove]')) return;
    const button = h('button', { type: 'button', class: 'btn btn--danger-soft', 'data-remove': '', onclick: confirmRemoval }, t('recphoto.remove'));
    choices.insertBefore(button, choices.querySelector('[data-cancel]'));
  }

  function confirmRemoval() {
    showError(null);
    status.textContent = t('recphoto.removeTitle');
    const back = h('button', { type: 'button', class: 'btn btn--outline', onclick: pick }, t('recphoto.back'));
    const send = h('button', { type: 'button', class: 'btn btn--danger', 'aria-describedby': `${id}-removal` }, t('recphoto.removeSend'));
    send.addEventListener('click', async () => {
      showError(null);
      send.setAttribute('aria-busy', 'true');
      back.setAttribute('aria-busy', 'true');
      send.textContent = t('recphoto.sending');
      try {
        const out = await requestRecordPhotoRemoval();
        removable = false;
        status.textContent = t('recphoto.removeSent');
        body.replaceChildren();
        onSent(out.photo);
      } catch (err) {
        send.removeAttribute('aria-busy');
        back.removeAttribute('aria-busy');
        send.textContent = t('recphoto.removeSend');
        showError(err);
      }
    });
    body.replaceChildren(
      h('p', { class: 'recphoto__hint', id: `${id}-removal` }, t('recphoto.removeHint')),
      h('div', { class: 'recphoto__actions' }, back, send),
    );
    back.focus();
  }

  function pick() {
    showError(null);
    freeUrls();
    status.textContent = '';
    const input = (capture) => {
      const el = h('input', { type: 'file', accept: ACCEPT, class: 'visually-hidden', tabindex: '-1', 'aria-hidden': 'true', ...(capture ? { capture: 'user' } : {}) });
      el.addEventListener('change', () => {
        const file = el.files && el.files[0];
        if (file) load(file);
      });
      return el;
    };
    const fromFiles = input(false);
    const fromCamera = input(true);
    choices = h('div', { class: 'recphoto__actions' },
      h('button', { type: 'button', class: 'btn btn--primary', 'aria-describedby': `${id}-rules`, onclick: () => fromFiles.click() }, t('recphoto.choose')),
      h('button', { type: 'button', class: 'btn btn--soft', onclick: () => fromCamera.click() }, t('recphoto.camera')),
      cancelButton());
    body.replaceChildren(
      h('p', { class: 'recphoto__hint', id: `${id}-rules` }, t('recphoto.rules')),
      choices,
      fromFiles, fromCamera,
    );
    offerRemoval();
  }

  async function load(file) {
    showError(null);
    if (file.size > MAX_PHOTO_IN) return showError({ code: 'file_too_large' });
    try {
      const { openPhoto } = await import('../core/image-webp.js');
      if (picture && picture.close) picture.close();
      picture = await openPhoto(file);
    } catch (err) {
      return showError(err);
    }
    const W = picture.width;
    const H = picture.height;
    base = W / H > 3 / 4 ? { w: H * 0.75, h: H } : { w: W, h: W * 4 / 3 };
    if (base.w < OUT_W) return showError({ code: 'photo_too_small' });
    frame = { zoom: 1, x: (W - base.w) / 2, y: (H - base.h) / 2 };
    square = { size: OUT_W, x: 0, y: Math.round((OUT_H - OUT_W) / 3) };
    return placePhoto();
  }

  const frameRect = () => {
    const w = base.w / frame.zoom;
    const h2 = base.h / frame.zoom;
    frame.x = clamp(frame.x, 0, picture.width - w);
    frame.y = clamp(frame.y, 0, picture.height - h2);
    return { x: frame.x, y: frame.y, w, h: h2 };
  };

  function canvasStep({ label, describe, draw, move, range }) {
    const canvas = h('canvas', { class: 'recphoto__canvas', width: OUT_W, height: OUT_H, tabindex: '0', role: 'img', 'aria-label': label, 'aria-describedby': `${id}-move` });
    const paint = () => draw(canvas.getContext('2d'));
    const shift = (dx, dy) => {
      move(dx, dy);
      paint();
    };
    moveWithKeys(canvas, shift);
    moveWithPointer(canvas, shift);
    const nudge = h('div', { class: 'recphoto__nudge', role: 'group', 'aria-label': label },
      NUDGES.map(([key, glyph, dx, dy]) => h('button', { type: 'button', class: 'btn btn--outline btn--sm recphoto__nudge-btn', 'aria-label': t(key), onclick: () => shift(dx, dy) }, icon(glyph, glyph === 'chevron-down' && dy < 0 ? 'recphoto__up' : ''))));
    const slider = h('input', { type: 'range', id: `${id}-range`, min: range.min, max: range.max, step: range.step, value: range.value });
    slider.addEventListener('input', () => {
      range.set(Number(slider.value));
      paint();
    });
    paint();
    return h('div', { class: 'recphoto__stage' },
      h('div', { class: 'recphoto__frame' }, canvas),
      h('div', { class: 'recphoto__tools' },
        h('p', { class: 'recphoto__hint', id: `${id}-move` }, describe),
        nudge,
        h('label', { class: 'recphoto__range', for: `${id}-range` }, range.label),
        slider));
  }

  function placePhoto() {
    showError(null);
    status.textContent = t('recphoto.stepPhoto');
    const maxZoom = Math.max(1, Math.min(4, base.w / OUT_W));
    const stage = canvasStep({
      label: t('recphoto.frameLabel'),
      describe: t('recphoto.moveHint'),
      draw: (ctx) => {
        const r = frameRect();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, OUT_W, OUT_H);
        ctx.drawImage(picture, r.x, r.y, r.w, r.h, 0, 0, OUT_W, OUT_H);
      },
      move: (dx, dy) => {
        const r = frameRect();
        frame.x -= dx * (r.w / OUT_W);
        frame.y -= dy * (r.h / OUT_H);
      },
      range: {
        label: t('recphoto.zoom'), min: 1, max: maxZoom, step: 0.01, value: frame.zoom,
        set: (v) => {
          const r = frameRect();
          const cx = r.x + r.w / 2;
          const cy = r.y + r.h / 2;
          frame.zoom = clamp(v, 1, maxZoom);
          frame.x = cx - base.w / frame.zoom / 2;
          frame.y = cy - base.h / frame.zoom / 2;
        },
      },
    });
    body.replaceChildren(stage, h('div', { class: 'recphoto__actions' },
      h('button', { type: 'button', class: 'btn btn--outline', onclick: pick }, t('recphoto.back')),
      h('button', { type: 'button', class: 'btn btn--primary', onclick: placeSquare }, t('recphoto.next'))));
    stage.querySelector('canvas').focus();
  }

  function placeSquare() {
    showError(null);
    status.textContent = t('recphoto.stepSquare');
    const fit = () => {
      square.size = clamp(square.size, MIN_SQUARE, OUT_W);
      square.x = clamp(square.x, 0, OUT_W - square.size);
      square.y = clamp(square.y, 0, OUT_H - square.size);
    };
    const stage = canvasStep({
      label: t('recphoto.squareLabel'),
      describe: t('recphoto.moveHint'),
      draw: (ctx) => {
        fit();
        const r = frameRect();
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, OUT_W, OUT_H);
        ctx.drawImage(picture, r.x, r.y, r.w, r.h, 0, 0, OUT_W, OUT_H);
        ctx.fillStyle = 'rgba(11, 22, 64, 0.55)';
        ctx.fillRect(0, 0, OUT_W, square.y);
        ctx.fillRect(0, square.y + square.size, OUT_W, OUT_H - square.y - square.size);
        ctx.fillRect(0, square.y, square.x, square.size);
        ctx.fillRect(square.x + square.size, square.y, OUT_W - square.x - square.size, square.size);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 4;
        ctx.strokeRect(square.x + 2, square.y + 2, square.size - 4, square.size - 4);
      },
      move: (dx, dy) => {
        square.x += dx;
        square.y += dy;
      },
      range: {
        label: t('recphoto.squareSize'), min: MIN_SQUARE, max: OUT_W, step: 1, value: square.size,
        set: (v) => {
          const cx = square.x + square.size / 2;
          const cy = square.y + square.size / 2;
          square.size = v;
          square.x = cx - v / 2;
          square.y = cy - v / 2;
        },
      },
    });
    body.replaceChildren(stage, h('div', { class: 'recphoto__actions' },
      h('button', { type: 'button', class: 'btn btn--outline', onclick: placePhoto }, t('recphoto.back')),
      h('button', { type: 'button', class: 'btn btn--primary', onclick: preview }, t('recphoto.next'))));
    stage.querySelector('canvas').focus();
  }

  async function preview() {
    showError(null);
    const next = body.querySelector('.btn--primary');
    if (next) next.setAttribute('aria-busy', 'true');
    try {
      const { cropToWebp } = await import('../core/image-webp.js');
      const r = frameRect();
      const sizes = PHOTO_SIZES.filter(([w]) => w === OUT_W || w <= r.w);
      const photo = await cropToWebp(picture, { crop: r, sizes, maxBytes: PHOTO_MAX_BYTES, name: 'photo.webp' });
      const k = r.w / OUT_W;
      const sq = { x: r.x + square.x * k, y: r.y + square.y * k, w: square.size * k, h: square.size * k };
      const avatar = await cropToWebp(picture, { crop: sq, sizes: AVATAR_SIZES, maxBytes: AVATAR_MAX_BYTES, name: 'profile.webp' });
      const width = await widthOf(photo);
      const scale = width / OUT_W;
      const size = Math.min(width, Math.round(square.size * scale));
      const crop = [
        clamp(Math.round(square.x * scale), 0, width - size),
        clamp(Math.round(square.y * scale), 0, Math.round(width * 4 / 3) - size),
        size,
      ];
      made = { photo, avatar, crop };
    } catch (err) {
      if (next) next.removeAttribute('aria-busy');
      return showError(err);
    }
    return check();
  }

  async function widthOf(file) {
    const b = new DataView(await file.slice(0, 30).arrayBuffer());
    const kind = String.fromCharCode(b.getUint8(12), b.getUint8(13), b.getUint8(14), b.getUint8(15));
    if (kind === 'VP8 ') return b.getUint16(26, true) & 0x3fff;
    if (kind === 'VP8L') return 1 + (b.getUint8(21) | ((b.getUint8(22) & 0x3f) << 8));
    if (kind === 'VP8X') return 1 + (b.getUint8(24) | (b.getUint8(25) << 8) | (b.getUint8(26) << 16));
    return OUT_W;
  }

  function check() {
    status.textContent = t('recphoto.stepCheck');
    freeUrls();
    const photoUrl = URL.createObjectURL(made.photo);
    const avatarUrl = URL.createObjectURL(made.avatar);
    urls.push(photoUrl, avatarUrl);
    const send = h('button', { type: 'button', class: 'btn btn--primary' }, t('recphoto.send'));
    send.addEventListener('click', async () => {
      showError(null);
      send.setAttribute('aria-busy', 'true');
      send.textContent = t('recphoto.sending');
      try {
        const out = await uploadBytes('/records/me/photo', new Blob([made.photo, made.avatar], { type: 'application/octet-stream' }), 'photo.webp', { 'X-Photo-Crop': made.crop.join(',') });
        freeUrls();
        if (picture && picture.close) picture.close();
        status.textContent = t('recphoto.sent');
        body.replaceChildren();
        onSent(out.photo);
      } catch (err) {
        send.removeAttribute('aria-busy');
        send.textContent = t('recphoto.send');
        showError(err instanceof ApiError ? err : { code: err && err.code });
      }
    });
    body.replaceChildren(
      h('div', { class: 'recphoto__previews' },
        h('figure', { class: 'recphoto__preview' },
          h('img', { class: 'recphoto__img recphoto__img--photo', src: photoUrl, alt: t('recphoto.photoAlt') }),
          h('figcaption', {}, t('recphoto.photoAlt'))),
        h('figure', { class: 'recphoto__preview' },
          h('img', { class: 'recphoto__img recphoto__img--avatar', src: avatarUrl, alt: t('recphoto.avatarAlt') }),
          h('figcaption', {}, t('recphoto.avatarAlt')))),
      h('p', { class: 'recphoto__hint' }, t('recphoto.afterApproval')),
      h('div', { class: 'recphoto__actions' },
        h('button', { type: 'button', class: 'btn btn--outline', onclick: placeSquare }, t('recphoto.back')),
        send),
    );
    send.focus();
  }

  pick();
  myRecordPhoto().then((mine) => {
    removable = mine.canRemove === true;
    offerRemoval();
  }).catch(() => {
    removable = false;
  });
  return root;
}
