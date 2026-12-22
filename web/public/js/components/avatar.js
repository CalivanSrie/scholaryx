// The round profile picture: the person's photo when they have one, otherwise their first letter.
import { h } from '../core/dom.js';
import { initial } from '../core/format.js';

/** Fills an .avatar element for this user. */
export function renderAvatar(el, user) {
  if (user.avatar && user.avatar.v) {
    const img = h('img', {
      class: 'avatar__img',
      src: `/api/me/avatar?v=${encodeURIComponent(user.avatar.v)}`,
      alt: '',
      decoding: 'async',
    });
    // If the picture cannot be loaded, fall back to the letter.
    img.addEventListener('error', () => {
      el.textContent = initial(user.name);
    }, { once: true });
    el.replaceChildren(img);
  } else {
    el.textContent = initial(user.name);
  }
}
