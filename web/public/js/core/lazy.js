// Loads a page's own script late: when the browser has finished the first paint and is idle, or at the
// visitor's first touch, click, key or scroll, whichever comes first. The page HTML and CSS arrive first.
//   <script type="module" src="/js/core/lazy.js?page=login"></script>  →  /js/pages/login.js
// A form sent before the script is ready is held and sent again once the page says it is ready
// (core/boot.js start() fires "scx:ready"), so a fast sign-in never goes out the wrong way.

const page = new URL(import.meta.url).searchParams.get('page') || '';
const EVENTS = ['pointerdown', 'keydown', 'touchstart', 'focusin', 'wheel', 'scroll'];
const IDLE_WAIT_MS = 1500; // at most this long after the page is shown

const scripts = (/^\/js\/~[\w-]+\//.exec(new URL(import.meta.url).pathname) || ['/js/'])[0];
const placed = (href) => href.replace(/^\/js\//, scripts);

let started = false;
let ready = false;
const held = [];
const pressed = [];

let fetched = false;

function fetchModules() {
  if (fetched) return;
  fetched = true;
  const tag = document.querySelector('script[data-modules]');
  for (const href of [`/js/pages/${page}.js`, ...(tag ? tag.dataset.modules : '').split(' ')]) {
    if (!/^\/js\/[a-z0-9/-]+\.js$/.test(href)) continue;
    const link = document.createElement('link');
    link.rel = 'modulepreload';
    link.href = placed(href);
    document.head.append(link);
  }
}

function load() {
  if (started) return;
  started = true;
  EVENTS.forEach((type) => removeEventListener(type, load, true));
  fetchModules();
  import(placed(`/js/pages/${page}.js`)).catch((err) => {
    console.error(err);
    ready = true;
    document.documentElement.dataset.pageReady = '1';
    document.documentElement.dataset.pageSettled = '1';
    if (held.length || pressed.length) location.reload();
  });
}

if (/^[a-z][a-z-]{0,40}$/.test(page)) {
  EVENTS.forEach((type) => addEventListener(type, load, { capture: true, passive: true }));

  document.addEventListener('submit', (event) => {
    if (ready) return;
    event.preventDefault();
    event.stopPropagation();
    if (!held.includes(event.target)) held.push(event.target);
    load();
  }, true);

  addEventListener('submit', (event) => {
    const form = event.target;
    if (event.defaultPrevented || form.hasAttribute('action') || form.getAttribute('method') !== 'post') return;
    event.preventDefault();
    location.reload();
  });

  document.addEventListener('click', (event) => {
    if (ready) return;
    const button = event.target.closest('button[type="button"][data-wait-loader]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    if (!pressed.includes(button)) pressed.push(button);
    button.setAttribute('aria-busy', 'true');
    load();
  }, true);

  document.querySelectorAll('button[data-wait-loader]').forEach((button) => { button.disabled = false; });

  document.addEventListener('scx:ready', () => {
    ready = true;
    document.documentElement.dataset.pageReady = '1';
    held.splice(0).forEach((form) => form.requestSubmit());
    pressed.splice(0).forEach((button) => {
      button.removeAttribute('aria-busy');
      button.click();
    });
  }, { once: true });

  if (document.documentElement.hasAttribute('data-langs')) {
    import('./i18n.js').then((m) => m.prefetchText()).catch(() => {});
    import('./brand.js').then((m) => m.prefetchBranding()).catch(() => {});
    requestAnimationFrame(() => setTimeout(fetchModules, 0));
  }

  const whenIdle = () => ('requestIdleCallback' in window ? requestIdleCallback(load, { timeout: IDLE_WAIT_MS }) : setTimeout(load, 200));
  if (scripts !== '/js/') load();
  else if (document.readyState === 'complete') whenIdle();
  else addEventListener('load', whenIdle, { once: true });
}
