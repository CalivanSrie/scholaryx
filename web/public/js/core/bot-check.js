// The bot check (Cloudflare Turnstile) on public forms. Only used when the server gives a site key; with no key
// nothing is loaded and nothing is shown. Cloudflare's script is loaded once, on the first form that needs it.

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading = null;

const ready = () => typeof window.turnstile?.render === 'function';

function load() {
  if (ready()) return Promise.resolve(window.turnstile);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = SCRIPT;
      s.onload = () => (ready() ?resolve(window.turnstile) : reject(new Error('bot_check_unavailable')));
      s.onerror = () => {
        loading = null;
        s.remove();
        reject(new Error('bot_check_unavailable'));
      };
      document.head.append(s);
    });
  }
  return loading;
}

/**
 * Shows the check in `box` (inside a form, so its answer also goes with a plain post as "cf-turnstile-response").
 * Returns { token(), reset() }, or null when there is no site key or Cloudflare cannot be reached.
 */
export async function mountBotCheck(box, siteKey, lang) {
  if (!box || !siteKey) return null;
  box.hidden = false;
  try {
    const ts = await load();
    // "flexible" needs at least 300 px; a narrower form (a small phone, a high zoom) gets the compact box.
    const size = box.clientWidth >= 300 ? 'flexible' : 'compact';
    const id = ts.render(box, { sitekey: siteKey, language: lang === 'en' ? 'en' : 'th', theme: 'light', size });
    return { token: () => ts.getResponse(id) || '', reset: () => ts.reset(id) };
  } catch {
    return null;
  }
}
