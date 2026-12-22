// University pages (/edu/…): the page works without this file. It only adds previous/next arrows to the
// slides and turns them every 6 seconds while nobody is touching them (never with reduced motion).
// Loaded late by core/lazy.js, so it does not slow the first paint.

const track = document.querySelector('.st-slides__track');
if (track && track.children.length > 1) {
  const { prev = '', next = '' } = track.parentElement.dataset;
  const label = { prev, next };
  const step = (dir) => {
    const width = track.clientWidth;
    const at = Math.round(track.scrollLeft / width);
    const last = track.children.length - 1;
    const next = dir > 0 ? (at >= last ? 0 : at + 1) : (at <= 0 ? last : at - 1);
    track.scrollTo({ left: next * width });
  };
  const arrow = (dir, name, path) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `st-slides__arrow st-slides__arrow--${name}`;
    button.setAttribute('aria-label', label[name]);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `/assets/icons.svg#${path}`);
    svg.append(use);
    button.append(svg);
    button.addEventListener('click', () => step(dir));
    return button;
  };
  track.parentElement.append(arrow(-1, 'prev', 'chevron-left'), arrow(1, 'next', 'chevron-right'));

  let paused = false;
  const pause = () => { paused = true; };
  const resume = () => { paused = false; };
  track.parentElement.addEventListener('pointerenter', pause);
  track.parentElement.addEventListener('pointerleave', resume);
  track.parentElement.addEventListener('focusin', pause);
  track.parentElement.addEventListener('focusout', resume);
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    setInterval(() => {
      if (!paused && !document.hidden) step(1);
    }, 6000);
  }
}

// core/lazy.js holds a form sent before this file arrives (the search box) until this signal.
document.dispatchEvent(new Event('scx:ready'));
