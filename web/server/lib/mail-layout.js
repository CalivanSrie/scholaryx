'use strict';

const { checkBrandColors } = require('./branding');
const { creditText, creditHtml } = require('./credit');

/**
 * One look for every email, in the style of a university letter: the university's name on a navy band,
 * "เรียน …" and "ขอแสดงความนับถือ", a box with the details, one button, Thai first and English below,
 * and the sender's details at the foot. Tables and inline styles only, since email programs drop most CSS;
 * no pictures, so nothing is blocked or tracked. A plain-text copy carries the same words for programs that
 * show no HTML.
 */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const FONT = "'Sarabun','IBM Plex Sans Thai','Noto Sans Thai','Leelawadee UI',Tahoma,Arial,sans-serif";
const TONES = {
  good: ['#E6F6EE', '#11734B'],
  warn: ['#FFF4E0', '#94570A'],
  info: ['#E8F2FD', '#1460A8'],
};

/**
 * @param {object} o
 * @param {{ appName?: string, institution?: { name?: string, nameLocal?: string }, colors?: object }} o.branding
 * @param {string} o.siteUrl        the site address set in the back office ('' when not set)
 * @param {{ th: string, en: string }} o.heading
 * @param {{ th?: string, en?: string }} [o.greeting]   who the letter is to, e.g. { th: 'คุณสมชาย', en: 'Somchai' }
 * @param {{ th: string[], en: string[] }} o.body
 * @param {Array<{ th: string, en: string, value: string, tone?: 'good'|'warn'|'info' }>} [o.rows]
 * @param {string} [o.quote]        text shown as written (an answer from staff)
 * @param {{ url: string, th: string, en: string }} [o.action]
 * @param {{ th: string[], en: string[] }} [o.after]   lines under the button
 */
const WORDS = {
  th: { dear: (n) => `เรียน ${n}`, regards: 'ขอแสดงความนับถือ', auto: 'อีเมลนี้ส่งโดยอัตโนมัติ กรุณาอย่าตอบกลับ', copy: 'หากกดปุ่มไม่ได้ ให้คัดลอกลิงก์นี้ไปเปิดในเบราว์เซอร์' },
  en: { dear: (n) => `Dear ${n},`, regards: 'Kind regards,', auto: 'This email was sent automatically. Please do not reply.', copy: 'If the button does not work, copy this link into your browser:' },
};

const inLang = (v, lang) => {
  if (v == null) return '';
  if (typeof v !== 'object' || Array.isArray(v)) return v;
  return v[lang] != null && v[lang] !== '' ? v[lang] : v.en != null && v.en !== '' ? v.en : v.th != null ? v.th : '';
};
const bothLangs = (v) => {
  if (v == null || typeof v !== 'object' || Array.isArray(v)) return String(v ?? '');
  const th = inLang(v, 'th');
  const en = inLang(v, 'en');
  return th === en || !en ? th : !th ? en : `${th} · ${en}`;
};

function renderSingle({ branding = {}, siteUrl = '', heading, greeting = null, body, rows = [], quote = '', action = null, after = null, lang }) {
  const app = branding.appName || 'Scholaryx';
  const inst = branding.institution || {};
  const words = WORDS[lang] || WORDS.en;
  const sign = lang === 'th' ? inst.nameLocal || inst.name || app : inst.name || inst.nameLocal || app;
  const safe = checkBrandColors(branding.colors || {}).used;
  const navy = safe.navy;
  const navySoft = safe.navySoft;
  const primary = safe.primaryStrong;
  const accent = safe.accent;
  const site = siteUrl.replace(/\/+$/, '');
  const siteHost = site.replace(/^https?:\/\//, '');
  const lines = (list) => (Array.isArray(list) ? list : []).filter((l) => l !== '' && l != null);
  const title = inLang(heading, lang);
  const who = greeting ? inLang(greeting, lang) : '';
  const bodyLines = lines(inLang(body, lang));
  const afterLines = after ? lines(inLang(after, lang)) : [];
  const label = (r) => inLang(r, lang);
  const valueOf = (r) => String(inLang(r.value, lang) ?? '');

  const text = [
    who ? words.dear(who) : '',
    who ? '' : null,
    ...bodyLines,
    ...(rows.length ? ['', ...rows.map((r) => `${label(r)}: ${valueOf(r)}`)] : []),
    ...(quote ? ['', quote] : []),
    ...(action ? ['', `${inLang(action, lang)}: ${action.url}`] : []),
    ...(afterLines.length ? ['', ...afterLines] : []),
    '',
    words.regards,
    sign,
    '',
    '—',
    `${sign}${site ? ` · ${site}` : ''}`,
    words.auto,
    creditText(),
  ].filter((l) => l !== null).filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== '')).join('\n');

  const p = (s, style = '') => `<p style="margin:0 0 12px;${style}">${esc(s)}</p>`;
  const rowsHtml = rows.length ? `
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:4px 0 20px;border:1px solid #DCE3EE;border-radius:10px;border-collapse:separate;">
            ${rows.map((r, i) => {
    const tone = TONES[r.tone];
    const value = tone ? `<span style="display:inline-block;padding:2px 10px;border-radius:999px;background:${tone[0]};color:${tone[1]};font-weight:700;">${esc(valueOf(r))}</span>` : `<strong style="color:#14213D;">${esc(valueOf(r))}</strong>`;
    return `<tr>
              <td style="padding:10px 14px;${i ? 'border-top:1px solid #E7ECF3;' : ''}width:38%;color:#5B6B85;font-size:13px;vertical-align:top;">${esc(label(r))}</td>
              <td style="padding:10px 14px;${i ? 'border-top:1px solid #E7ECF3;' : ''}font-size:15px;vertical-align:top;word-break:break-word;">${value}</td>
            </tr>`;
  }).join('')}
          </table>` : '';
  const quoteHtml = quote ? `
          <div style="margin:4px 0 20px;padding:14px 16px;border-left:4px solid ${accent};background:#F5F8FC;border-radius:0 8px 8px 0;color:#14213D;font-size:15px;line-height:1.75;white-space:pre-wrap;word-break:break-word;">${esc(quote)}</div>` : '';
  const actionHtml = action ? `
          <table role="presentation" cellspacing="0" cellpadding="0" style="margin:8px 0 10px;">
            <tr><td style="border-radius:8px;background:${primary};">
              <a href="${esc(action.url)}" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:15px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:8px;">${esc(inLang(action, lang))}</a>
            </td></tr>
          </table>
          <p style="margin:0 0 20px;font-size:12px;line-height:1.6;color:#8A97AD;">${esc(words.copy)}<br><a href="${esc(action.url)}" style="color:${primary};word-break:break-all;">${esc(action.url)}</a></p>` : '';

  const html = `<!doctype html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background:#EEF1F6;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(bodyLines[0] || title)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#EEF1F6;">
  <tr><td align="center" style="padding:28px 12px;">
    <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid #DCE3EE;border-radius:14px;border-collapse:separate;overflow:hidden;font-family:${FONT};color:#1F2A44;">
      <tr><td style="background:${navy};background-image:linear-gradient(135deg,${navy},${navySoft});padding:24px 32px;">
        <div style="font-size:19px;font-weight:700;line-height:1.4;color:#FFFFFF;">${esc(sign)}</div>
      </td></tr>
      <tr><td style="height:4px;line-height:4px;font-size:0;background:${accent};">&nbsp;</td></tr>
      <tr><td style="padding:30px 32px 8px;font-size:15px;line-height:1.75;">
          <div style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;color:${primary};">${esc(app.toUpperCase())}</div>
          <h1 style="margin:0 0 22px;font-size:22px;line-height:1.4;color:${navy};">${esc(title)}</h1>
          ${who ? p(words.dear(who)) : ''}
          ${bodyLines.map((l) => p(l)).join('')}
          ${rowsHtml}${quoteHtml}${actionHtml}
          ${afterLines.map((l) => p(l, 'font-size:13px;color:#5B6B85;')).join('')}
          <p style="margin:18px 0 2px;">${esc(words.regards)}</p>
          <p style="margin:0 0 24px;font-weight:700;color:${navy};">${esc(sign)}</p>
      </td></tr>
      <tr><td style="background:#F6F8FB;border-top:1px solid #E7ECF3;padding:18px 32px 22px;font-size:12px;line-height:1.7;color:#7A889E;">
        <strong style="color:#4A5875;">${esc(sign)}</strong>${site ? ` · <a href="${esc(site)}" style="color:${primary};text-decoration:none;">${esc(siteHost)}</a>` : ''}<br>
        ${esc(words.auto)}<br>
        <span style="color:#9AA6B8;">${creditHtml()}</span>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
  return { text, html };
}

function renderMail({ branding = {}, siteUrl = '', heading, greeting = null, body, rows = [], quote = '', action = null, after = null, lang = '' }) {
  if (lang) return renderSingle({ branding, siteUrl, heading, greeting, body, rows, quote, action, after, lang });
  rows = rows.map((r) => (r.value != null && typeof r.value === 'object' ? { ...r, value: bothLangs(r.value) } : r));
  const app = branding.appName || 'Scholaryx';
  const inst = branding.institution || {};
  const instTh = inst.nameLocal || inst.name || '';
  const instEn = inst.name && inst.name !== instTh ? inst.name : '';
  const safe = checkBrandColors(branding.colors || {}).used;
  const navy = safe.navy;
  const navySoft = safe.navySoft;
  const primary = safe.primaryStrong;
  const accent = safe.accent;
  const signTh = instTh || app;
  const signEn = inst.name || app;
  const site = siteUrl.replace(/\/+$/, '');
  const siteHost = site.replace(/^https?:\/\//, '');
  const lines = (list) => (list || []).filter((l) => l !== '' && l != null);

  const text = [
    greeting && greeting.th ? `เรียน ${greeting.th}` : '',
    greeting && greeting.th ? '' : null,
    ...lines(body.th),
    ...(rows.length ? ['', ...rows.map((r) => `${r.th} · ${r.en}: ${r.value}`)] : []),
    ...(quote ? ['', quote] : []),
    ...(action ? ['', `${action.th} · ${action.en}: ${action.url}`] : []),
    ...(after ? ['', ...lines(after.th)] : []),
    '',
    'ขอแสดงความนับถือ',
    signTh,
    '',
    '— English —',
    greeting && greeting.en ? `Dear ${greeting.en},` : '',
    ...lines(body.en),
    ...(after ? ['', ...lines(after.en)] : []),
    '',
    'Kind regards,',
    signEn,
    '',
    '—',
    `${signTh}${site ? ` · ${site}` : ''}`,
    'อีเมลนี้ส่งโดยอัตโนมัติ กรุณาอย่าตอบกลับ · This email was sent automatically. Please do not reply.',
    creditText(),
  ].filter((l) => l !== null).filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== '')).join('\n');

  const p = (s, style = '') => `<p style="margin:0 0 12px;${style}">${esc(s)}</p>`;
  const rowsHtml = rows.length ? `
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:4px 0 20px;border:1px solid #DCE3EE;border-radius:10px;border-collapse:separate;">
            ${rows.map((r, i) => {
    const tone = TONES[r.tone];
    const value = tone ? `<span style="display:inline-block;padding:2px 10px;border-radius:999px;background:${tone[0]};color:${tone[1]};font-weight:700;">${esc(r.value)}</span>` : `<strong style="color:#14213D;">${esc(r.value)}</strong>`;
    return `<tr>
              <td style="padding:10px 14px;${i ? 'border-top:1px solid #E7ECF3;' : ''}width:38%;color:#5B6B85;font-size:13px;vertical-align:top;">${esc(r.th)}<br><span lang="en" style="color:#8A97AD;font-size:12px;">${esc(r.en)}</span></td>
              <td style="padding:10px 14px;${i ? 'border-top:1px solid #E7ECF3;' : ''}font-size:15px;vertical-align:top;word-break:break-word;">${value}</td>
            </tr>`;
  }).join('')}
          </table>` : '';
  const quoteHtml = quote ? `
          <div style="margin:4px 0 20px;padding:14px 16px;border-left:4px solid ${accent};background:#F5F8FC;border-radius:0 8px 8px 0;color:#14213D;font-size:15px;line-height:1.75;white-space:pre-wrap;word-break:break-word;">${esc(quote)}</div>` : '';
  const actionHtml = action ? `
          <table role="presentation" cellspacing="0" cellpadding="0" style="margin:8px 0 10px;">
            <tr><td style="border-radius:8px;background:${primary};">
              <a href="${esc(action.url)}" style="display:inline-block;padding:13px 26px;font-family:${FONT};font-size:15px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:8px;">${esc(action.th)} · <span lang="en">${esc(action.en)}</span></a>
            </td></tr>
          </table>
          <p style="margin:0 0 20px;font-size:12px;line-height:1.6;color:#8A97AD;">หากกดปุ่มไม่ได้ ให้คัดลอกลิงก์นี้ไปเปิดในเบราว์เซอร์<br><a href="${esc(action.url)}" style="color:${primary};word-break:break-all;">${esc(action.url)}</a></p>` : '';
  const afterHtml = (list, style) => (after ? lines(list).map((l) => p(l, style)).join('') : '');

  const html = `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(heading.th)}</title></head>
<body style="margin:0;padding:0;background:#EEF1F6;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(lines(body.th)[0] || heading.th)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#EEF1F6;">
  <tr><td align="center" style="padding:28px 12px;">
    <table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid #DCE3EE;border-radius:14px;border-collapse:separate;overflow:hidden;font-family:${FONT};color:#1F2A44;">
      <tr><td style="background:${navy};background-image:linear-gradient(135deg,${navy},${navySoft});padding:24px 32px;">
        <div style="font-size:19px;font-weight:700;line-height:1.4;color:#FFFFFF;">${esc(instTh || app)}</div>
        ${instEn ? `<div lang="en" style="font-size:13px;line-height:1.5;color:#C5D3EE;">${esc(instEn)}</div>` : ''}
      </td></tr>
      <tr><td style="height:4px;line-height:4px;font-size:0;background:${accent};">&nbsp;</td></tr>
      <tr><td style="padding:30px 32px 8px;font-size:15px;line-height:1.75;">
          <div style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;color:${primary};">${esc(app.toUpperCase())}</div>
          <h1 style="margin:0;font-size:22px;line-height:1.4;color:${navy};">${esc(heading.th)}</h1>
          <div lang="en" style="margin:0 0 22px;font-size:14px;color:#6B7A93;">${esc(heading.en)}</div>
          ${greeting && greeting.th ? p(`เรียน ${greeting.th}`) : ''}
          ${lines(body.th).map((l) => p(l)).join('')}
          ${rowsHtml}${quoteHtml}${actionHtml}
          ${afterHtml(after && after.th, 'font-size:13px;color:#5B6B85;')}
          <p style="margin:18px 0 2px;">ขอแสดงความนับถือ</p>
          <p style="margin:0 0 24px;font-weight:700;color:${navy};">${esc(signTh)}</p>
          <div lang="en" style="margin:0 0 24px;padding-top:18px;border-top:1px solid #E7ECF3;font-size:14px;line-height:1.7;color:#4A5875;">
            ${greeting && greeting.en ? p(`Dear ${greeting.en},`) : ''}
            ${lines(body.en).map((l) => p(l)).join('')}
            ${afterHtml(after && after.en, 'font-size:13px;color:#6B7A93;')}
            <p style="margin:12px 0 0;">Kind regards,<br><strong style="color:${navy};">${esc(signEn)}</strong></p>
          </div>
      </td></tr>
      <tr><td style="background:#F6F8FB;border-top:1px solid #E7ECF3;padding:18px 32px 22px;font-size:12px;line-height:1.7;color:#7A889E;">
        <strong style="color:#4A5875;">${esc(signTh)}</strong>${site ? ` · <a href="${esc(site)}" style="color:${primary};text-decoration:none;">${esc(siteHost)}</a>` : ''}<br>
        อีเมลนี้ส่งโดยอัตโนมัติ กรุณาอย่าตอบกลับ<br>
        <span lang="en">This email was sent automatically. Please do not reply.</span><br>
        <span style="color:#9AA6B8;">${creditHtml()}</span>
      </td></tr>
    </table>
  </td></tr>
</table>
</body>
</html>`;
  return { text, html };
}

module.exports = { renderMail, inLang };
