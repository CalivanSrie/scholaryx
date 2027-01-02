// Builds DOM nodes with textContent only — never innerHTML — so data cannot inject markup.

const SVG_NS = 'http://www.w3.org/2000/svg';

export const $ = (selector, root = document) => root.querySelector(selector);

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style') el.style.cssText = String(value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

export const mailHref = (email) => `mailto:${encodeURIComponent(email).replace('%40', '@')}`;

export const iconHref = (name) => `${document.documentElement?.dataset?.icons || '/assets/icons.svg'}#${name}`;

export function icon(name, extraClass = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', `icon ${extraClass}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', iconHref(name));
  svg.append(use);
  return svg;
}

export function debounce(fn, ms = 250) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function redraw(root, draw, fallback = '') {
  const at = document.activeElement;
  const inside = Boolean(at) && at !== document.body && root.contains(at);
  const key = inside ? at.dataset.focus : '';
  draw();
  if (!inside || at.isConnected) return;
  const same = key ? [...root.querySelectorAll('[data-focus]')].find((el) => el.dataset.focus === key && !el.disabled) : null;
  const next = same || (fallback ? root.querySelector(fallback) : null);
  if (next) next.focus({ preventScroll: Boolean(same) });
}

export function holdFocus(layer) {
  const back = document.activeElement;
  const others = [...document.body.children].filter((el) => el !== layer && el.id !== 'toasts' && !el.inert);
  others.forEach((el) => { el.inert = true; });
  return () => {
    others.forEach((el) => { el.inert = false; });
    if (back && back !== document.body && back.isConnected && typeof back.focus === 'function') back.focus();
  };
}
