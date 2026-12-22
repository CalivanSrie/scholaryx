// Single doorway to the server. Pages never call fetch directly.
import { prepareUpload } from './upload-rules.js';
import { appHeaders } from './app-shell.js';

/** When this page last reached the server (each call keeps the session from going idle). */
export let lastContact = Date.now();

export class ApiError extends Error {
  constructor(status, code, data = null, retryAfter = 0) {
    super(code);
    this.status = status;
    this.code = code;
    this.data = data; // e.g. { fields } for form errors, { detail } for connection tests
    this.retryAfter = retryAfter; // seconds to wait, when the server says "too many"
  }
}

const GUEST_PAGES = ['/login', '/forgot', '/reset', '/invite', '/verify'];

let inFlight = 0;
const idleWaiters = [];

async function counted(work) {
  inFlight += 1;
  try {
    return await work();
  } finally {
    inFlight -= 1;
    if (!inFlight) idleWaiters.splice(0).forEach((done) => done());
  }
}

export const callsWaiting = () => inFlight > 0;

/** Resolves once no call the person started is still waiting for the server. */
export function whenIdle() {
  return inFlight ? new Promise((done) => idleWaiters.push(done)) : Promise.resolve();
}

/**
 * Sends one file as raw bytes for one kind of upload (core/upload-rules.js).
 * Photos are converted to WebP first; the server checks the real type and content again.
 */
export function uploadFile(path, chosen, purpose) {
  holdPressed();
  return counted(() => prepareAndSend(path, chosen, purpose));
}

async function prepareAndSend(path, chosen, purpose) {
  let file;
  try {
    file = await prepareUpload(chosen, purpose);
  } catch (err) {
    throw new ApiError(0, err.code || 'image_unreadable');
  }
  return sendBytes(path, file, file.name, {});
}

export function uploadBytes(path, body, name, headers = {}) {
  holdPressed();
  return counted(() => sendBytes(path, body, name, headers));
}

async function sendBytes(path, body, name, headers) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        ...headers,
        'Content-Type': 'application/octet-stream',
        'X-Scholaryx-Upload': '1',
        'X-File-Name': encodeURIComponent(name),
        ...appHeaders(),
      },
      body,
    });
  } catch {
    throw new ApiError(0, 'offline');
  }
  lastContact = Date.now(); // the server counts this as use of the session
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || 'request_failed', data, Number(res.headers.get('Retry-After')) || 0);
  return data;
}

/**
 * @param {object} [options]
 * @param {boolean} [options.background]  a refresh the page makes on its own (not the person using it):
 *   the server does not count it as use of the session, so an unattended screen still signs out when idle
 */
export function api(path, options = {}) {
  if (!options.background && (options.method || 'GET') !== 'GET') holdPressed();
  return options.background ? call(path, options) : counted(() => call(path, options));
}

function holdPressed() {
  const event = typeof window !== 'undefined' ? window.event : undefined;
  if (!event || event.type !== 'click' || !event.target || typeof event.target.closest !== 'function') return;
  const button = event.target.closest('button');
  if (!button || button.getAttribute('aria-busy') === 'true') return;
  button.setAttribute('aria-busy', 'true');
  setTimeout(async () => {
    do {
      await whenIdle();
      await new Promise((done) => setTimeout(done, 0));
    } while (callsWaiting());
    button.removeAttribute('aria-busy');
  }, 0);
}

function told(ok) {
  if (typeof document !== 'undefined') document.dispatchEvent(new CustomEvent('scx:sent', { detail: { ok } }));
}

async function call(path, options = {}) {
  const { method = 'GET', background = false } = options;
  if (method === 'GET' || background) return send(path, options);
  try {
    const data = await send(path, options);
    told(true);
    return data;
  } catch (err) {
    told(false);
    throw err;
  }
}

async function send(path, { method = 'GET', body, redirectOn401 = true, background = false } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(background ? { 'X-Scholaryx-Background': '1' } : {}),
        ...appHeaders(),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, 'offline');
  }

  if (!background) lastContact = Date.now(); // the server counts this as use of the session
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok) {
    if (res.status === 401 && redirectOn401 && !GUEST_PAGES.includes(location.pathname)) {
      location.replace(data && data.error === 'idle_timeout' ? '/login?reason=idle' : '/login');
    }
    // Two-step sign-in must be turned on first (admins, staff).
    if (res.status === 403 && data && data.error === 'two_factor_setup_required' && location.pathname !== '/profile') {
      location.replace('/profile');
    }
    // A temporary password must be replaced before anything else works.
    if (res.status === 403 && data && data.error === 'password_change_required' && location.pathname !== '/profile') {
      location.replace('/profile');
    }
    throw new ApiError(res.status, (data && data.error) || 'request_failed', data, Number(res.headers.get('Retry-After')) || 0);
  }
  return data;
}
