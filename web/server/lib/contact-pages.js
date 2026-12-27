'use strict';

/**
 * The contact pages of the university website, made on the server like /news and /programs (same header,
 * menu and footer as /edu/):
 *   /contact    how to reach the university (the footer's address, phone and e-mail), a message form, the
 *               social links, a map when the back office has one, and every faculty's and unit's contacts
 *   /qa         a question form, then the questions staff answered and chose to show (never who asked)
 *   /feedback   suggestions, praise and complaints, which may be sent without a name
 * Each form is a plain HTML form that works without JavaScript (posted to the page's own address, then a
 * "thank you"); /js/pages/site-contact.js only makes sending smoother. Checks: server/lib/messages.js.
 *
 * Every value from settings, the database or the visitor goes through esc() (text) or attr() (attributes).
 */

const { parts } = require('./landing-page');
const { FEEDBACK_TYPES, LIMITS } = require('./messages');
const { telHref } = require('./faculty-sites');

const { esc, attr, icon, linkAttrs, context, socialLinks, siteFrame, organization, dateText, readableUrl } = parts;
const UNIT_KINDS = ['faculty', 'institute', 'division', 'school'];
// Plain addresses only (no "?" or "&" that would add headers to a mailto: link), and https links only.
const EMAIL = /^[a-z0-9._%+-]{1,64}@[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/i;
const HTTPS = /^https:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:[/?#][^\s"'<>]*)?$/i;
const STYLES = ['/css/pages/site-contact.css'];
const SCRIPT = '/js/core/lazy.js?page=site-contact';
const SOCIAL_ICON = (key, cls = 'ct-icon ct-icon--social') => `<svg class="${cls}" aria-hidden="true"><use href="/assets/social.svg#${attr(key)}"/></svg>`;

/** Plain text with its paragraphs: blank lines start a new paragraph, single line breaks stay. */
const textBlock = (text, cls = '') => String(text || '').split(/\n{2,}/).filter(Boolean)
  .map((p) => `<p${cls ? ` class="${cls}"` : ''}>${p.split('\n').map(esc).join('<br>')}</p>`).join('');

/** The address this page posts to: itself, in the language it is shown in. */
const actionFor = (c) => c.hrefFor(c.lang);

/** The navy band at the top: where you are, then the page's name. */
function pageHead(c, site, title) {
  return `<div class="st-posthead">
      <div class="st-wrap st-posthead__inner">
        <nav class="st-crumbs st-crumbs--dark" aria-label="${attr(c.t('site.crumbs'))}"><a href="/${attr(site.folder)}/">${esc(c.t('site.home'))}</a><span aria-hidden="true">›</span><span aria-current="page">${esc(title)}</span></nav>
        <h1 class="st-posthead__title">${esc(title)}</h1>
      </div>
    </div>`;
}

// ---------- Forms ----------

/**
 * One field. f: the form state ({ values, errors }); o: { name, label, type, required, autocomplete, max,
 * inputmode, area, rows, wide, hint, options: [{ value, label }] }.
 */
function field(c, kind, f, o) {
  const id = `ct-${kind}-${o.name}`;
  const value = f.values[o.name] || '';
  const error = f.errors[o.name];
  const hintId = o.hint ? `${id}-hint` : '';
  const errorId = error ? `${id}-error` : '';
  const described = [hintId, errorId].filter(Boolean).join(' ');
  const common = `id="${id}" name="${attr(o.name)}"${o.required ? ' required aria-required="true"' : ''}${error ? ' aria-invalid="true"' : ''}${described ? ` aria-describedby="${described}"` : ''}`;
  let control;
  if (o.options) {
    control = `<select class="ct-input" ${common}>
          <option value="">${esc(c.t('contact.choose'))}</option>
          ${o.options.map((opt) => `<option value="${attr(opt.value)}"${opt.value === value ? ' selected' : ''}>${esc(opt.label)}</option>`).join('')}
        </select>`;
  } else if (o.area) {
    control = `<textarea class="ct-input ct-input--area" ${common} rows="${o.rows || 6}" maxlength="${o.max}">${esc(value)}</textarea>`;
  } else {
    control = `<input class="ct-input" ${common} type="${o.type || 'text'}" value="${attr(value)}" maxlength="${o.max}"${o.autocomplete ? ` autocomplete="${o.autocomplete}"` : ''}${o.inputmode ? ` inputmode="${o.inputmode}"` : ''}${o.type === 'email' || o.type === 'tel' ? ' spellcheck="false"' : ''}>`;
  }
  return `<div class="ct-field${o.wide ? ' ct-field--wide' : ''}">
        <label class="ct-label" for="${id}">${esc(o.label)}${o.required ? ` <span class="ct-req" aria-hidden="true">*</span>` : ''}</label>
        ${control}
        ${o.hint ? `<p class="ct-hint" id="${hintId}">${esc(o.hint)}</p>` : ''}
        ${error ? `<p class="ct-error" id="${errorId}">${esc(c.t(`contact.error.${error}`))}</p>` : ''}
      </div>`;
}

/** Wait time in words ("5 นาที"). */
const waitText = (c, seconds) => (seconds < 90 ? c.t('common.seconds', { n: seconds }) : c.t('common.minutes', { n: Math.ceil(seconds / 60) }));

const sentText = (c, kind, f) => (f.demo ? c.t('contact.sentDemo') : c.t(`${kind}.sentText`));
const privacyText = (c, kind, f) => (f.demo ? c.t('contact.privacyDemo') : c.t(`${kind}.privacy`));

/** The box above a form: "sent, thank you", or what to fix. */
function notice(c, kind, f, labels) {
  if (f.sent) {
    return `<div class="ct-alert ct-alert--ok" role="status" id="ct-${kind}-done" tabindex="-1">
        ${icon('check', 'icon ct-alert__icon')}
        <div><p class="ct-alert__title">${esc(c.t(`${kind}.sentTitle`))}</p><p>${esc(sentText(c, kind, f))}</p></div>
      </div>`;
  }
  if (f.wait) {
    return `<div class="ct-alert ct-alert--error" role="alert" id="ct-${kind}-problem" tabindex="-1">
        ${icon('alert', 'icon ct-alert__icon')}
        <div><p class="ct-alert__title">${esc(c.t('contact.tooManyTitle'))}</p><p>${esc(c.t('contact.tooManyText', { wait: waitText(c, f.wait) }))}</p></div>
      </div>`;
  }
  const keys = Object.keys(f.errors);
  if (!keys.length) return '';
  const formProblem = f.errors.form;
  const fieldsWrong = keys.filter((k) => k !== 'form' && labels[k]);
  return `<div class="ct-alert ct-alert--error" role="alert" id="ct-${kind}-problem" tabindex="-1">
        ${icon('alert', 'icon ct-alert__icon')}
        <div>
          <p class="ct-alert__title">${esc(c.t(fieldsWrong.length ? 'contact.fixTitle' : 'contact.sendAgainTitle'))}</p>
          ${formProblem ? `<p>${esc(c.t(`contact.error.${formProblem}`))}</p>` : ''}
          ${fieldsWrong.length ? `<ul class="ct-alert__list">${fieldsWrong.map((k) => `<li><a href="#ct-${kind}-${k}">${esc(labels[k])}</a>: ${esc(c.t(`contact.error.${f.errors[k]}`))}</li>`).join('')}</ul>` : ''}
        </div>
      </div>`;
}

/** The parts every form shares: its signed time stamp, the hidden field robots fill, the privacy note and the button. */
function formOpen(c, kind, f, labelledBy) {
  return `<form class="ct-form" id="ct-${kind}-form" action="${attr(actionFor(c))}" method="post" enctype="application/x-www-form-urlencoded" accept-charset="utf-8" aria-labelledby="${labelledBy}" data-kind="${kind}" data-sent-title="${attr(c.t(`${kind}.sentTitle`))}" data-sent-text="${attr(sentText(c, kind, f))}" data-sending="${attr(c.t('contact.sending'))}">
      <input type="hidden" name="_t" value="${attr(f.token)}">
      <div class="ct-hp" aria-hidden="true">
        <label for="ct-${kind}-website">${esc(c.t('contact.honeypot'))}</label>
        <input id="ct-${kind}-website" name="website" type="text" tabindex="-1" autocomplete="off" value="">
      </div>`;
}

function formClose(c, kind, buttonKey, f = {}) {
  // The bot check (server/lib/turnstile.js), only when it is set up; site-contact.js shows it. It needs JavaScript,
  // so a browser without it says so above the button, rather than only refusing the message once sent.
  const bot = f.turnstile ? `<div class="ct-bot" hidden data-sitekey="${attr(f.turnstile)}" data-lang="${attr(c.lang)}"></div>
      <noscript><div class="ct-alert ct-alert--error" role="note">${icon('alert', 'icon ct-alert__icon')}<p>${esc(c.t('contact.botNeedsScript'))}</p></div></noscript>
      ` : '';
  return `${bot}<p class="ct-privacy">${icon('shield', 'icon ct-privacy__icon')}<span>${esc(privacyText(c, kind, f))}</span></p>
      <p class="ct-required-note"><span class="ct-req" aria-hidden="true">*</span> ${esc(c.t('contact.requiredNote'))}</p>
      <div class="ct-actions">
        <button class="btn btn--primary btn--lg ct-send" type="submit">${icon('send')}<span>${esc(c.t(buttonKey))}</span></button>
      </div>
    </form>`;
}

// ---------- /contact ----------

/** A faculty's or unit's contacts: its own contact fields first, then its "contact" block. */
function unitOf(site, f) {
  const blocks = [f.blocks || [], ...(f.pages || []).filter((p) => p.published).map((p) => p.blocks || [])].flat();
  const block = blocks.find((b) => b && b.type === 'contact') || null;
  // The site's own contact fields ({ phone, email, facebook, link }, all optional strings) come first. They are
  // checked when the faculty site is saved; read defensively here all the same, since older sites have none.
  const contact = f.contact && typeof f.contact === 'object' ? f.contact : {};
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const emails = (v) => (Array.isArray(v) ? v : str(v).split(/[\s,;]+/)).map(str).filter((e) => EMAIL.test(e)).slice(0, 3);
  const https = (v) => (HTTPS.test(str(v)) ? str(v) : '');
  return {
    kind: f.kind,
    name: f.faculty,
    url: `/${site.folder}/${f.code}/`,
    phone: str(contact.phone).slice(0, 80) || (block ? str(block.phone) : ''),
    email: emails(contact.email).length ? emails(contact.email) : block ? emails(block.email) : [],
    website: f.website || (block ? block.website : ''),
    facebook: https(contact.facebook),
    link: https(contact.link),
  };
}

function unitCard(c, u) {
  const main = c.lang === 'en' ? u.name.en || u.name.th : u.name.th || u.name.en;
  const second = c.langs.length > 1 ? (c.lang === 'en' ? u.name.th : u.name.en) : '';
  const tel = telHref(u.phone);
  const rows = [
    u.phone ? `<li>${icon('phone', 'icon ct-icon')}<span>${tel ? `<a href="${attr(tel)}">${esc(u.phone)}</a>` : esc(u.phone)}</span></li>` : '',
    ...u.email.map((e) => `<li>${icon('mail', 'icon ct-icon')}<span><a href="mailto:${attr(e)}">${esc(e)}</a></span></li>`),
    `<li>${icon('home', 'icon ct-icon')}<span><a href="${attr(u.url)}">${esc(c.t('contact.unitPage'))}</a></span></li>`,
    u.website ? `<li>${icon('book', 'icon ct-icon')}<span><a ${linkAttrs(u.website)}>${esc(readableUrl(u.website).replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a></span></li>` : '',
    u.facebook ? `<li>${SOCIAL_ICON('facebook')}<span><a ${linkAttrs(u.facebook)}>Facebook</a></span></li>` : '',
    u.link ? `<li>${icon('chevron-right', 'icon ct-icon')}<span><a ${linkAttrs(u.link)}>${esc(readableUrl(u.link).replace(/^https?:\/\//, '').replace(/\/$/, ''))}</a></span></li>` : '',
  ].join('');
  return `<li class="ct-unit">
          <h4 class="ct-unit__name"><a href="${attr(u.url)}">${esc(main)}</a></h4>
          ${second && second !== main ? `<p class="ct-unit__other" lang="${c.lang === 'en' ? 'th' : 'en'}">${esc(second)}</p>` : ''}
          <ul class="ct-unit__list">${rows}</ul>
        </li>`;
}

/**
 * /contact. contact: the contact pages' settings; units: published faculty and unit sites (server/lib/faculty-sites.js);
 * form: { values, errors, sent, wait, token }.
 */
function renderContact({ site, contact, units = [], form, ...options }) {
  const c = context({ ...options, pagePath: '/contact' });
  const { t, lang, instName, appName } = c;
  const title = t('contact.title');
  const f = site.footer;
  const address = f.address[lang] || f.address[lang === 'en' ? 'th' : 'en'] || '';
  const tel = telHref(f.phone);
  const info = [
    address ? `<li>${icon('building', 'icon ct-icon')}<div><span class="ct-info__label">${esc(t('contact.address'))}</span><address>${address.split('\n').map(esc).join('<br>')}</address></div></li>` : '',
    f.phone ? `<li>${icon('phone', 'icon ct-icon')}<div><span class="ct-info__label">${esc(t('contact.phone'))}</span><span>${tel ? `<a href="${attr(tel)}">${esc(f.phone)}</a>` : esc(f.phone)}</span></div></li>` : '',
    f.email.length ? `<li>${icon('mail', 'icon ct-icon')}<div><span class="ct-info__label">${esc(t('contact.email'))}</span><span>${f.email.map((e) => `<a href="mailto:${attr(e)}">${esc(e)}</a>`).join('<br>')}</span></div></li>` : '',
  ].join('');
  const social = socialLinks(c, 'lp-social ct-social');
  const intro = contact.intro[lang] || contact.intro[lang === 'en' ? 'th' : 'en'] || t('contact.introDefault');
  const labels = { name: t('contact.fullName'), email: t('contact.email'), phone: t('contact.phone'), subject: t('contact.subject'), body: t('contact.message') };

  const formHtml = `${notice(c, 'contact', form, labels)}
      ${formOpen(c, 'contact', form, 'ct-form-title')}
      <div class="ct-grid2">
        ${field(c, 'contact', form, { name: 'name', label: labels.name, required: true, autocomplete: 'name', max: LIMITS.name, wide: true })}
        ${field(c, 'contact', form, { name: 'email', label: labels.email, type: 'email', required: true, autocomplete: 'email', max: LIMITS.email })}
        ${field(c, 'contact', form, { name: 'phone', label: labels.phone, type: 'tel', autocomplete: 'tel', inputmode: 'tel', max: LIMITS.phone })}
        ${field(c, 'contact', form, { name: 'subject', label: labels.subject, required: true, max: LIMITS.subject, wide: true })}
        ${field(c, 'contact', form, { name: 'body', label: labels.body, required: true, area: true, rows: 6, max: LIMITS.body, wide: true })}
      </div>
      ${formClose(c, 'contact', 'contact.send', form)}`;

  const groups = UNIT_KINDS.map((kind) => ({ kind, list: units.filter((u) => u.kind === kind) })).filter((g) => g.list.length);
  const unitsHtml = groups.length ? `<section class="ct-section" aria-labelledby="ct-units-title">
        <h2 class="ct-h2" id="ct-units-title">${esc(t('contact.unitsTitle'))}</h2>
        ${groups.map((g) => `<div class="ct-unitgroup">
          <h3 class="ct-h3">${esc(t(`units.kind.${g.kind}`))}</h3>
          <ul class="ct-units">${g.list.map((u) => unitCard(c, u)).join('')}</ul>
        </div>`).join('')}
      </section>` : '';

  const mapOpen = contact.mapLink || contact.map;
  const mapHtml = contact.map ? `<section class="ct-section" aria-labelledby="ct-map-title">
        <h2 class="ct-h2" id="ct-map-title">${esc(t('contact.mapTitle'))}</h2>
        <div class="ct-mapbox">
          <iframe class="ct-map" src="${attr(contact.map)}" title="${attr(t('contact.mapFrame', { name: instName || appName }))}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"></iframe>
        </div>
        <p class="ct-mapopen"><a class="btn btn--outline" href="${attr(mapOpen)}" target="_blank" rel="noopener noreferrer">${icon('building')}<span>${esc(t('contact.mapOpen'))}</span></a></p>
      </section>` : '';

  const content = `${pageHead(c, site, title)}
    <div class="st-wrap st-body ct-body">
      <div class="ct-intro">${textBlock(intro, 'ct-intro__text')}</div>
      <div class="ct-columns">
        <section class="ct-card ct-info" aria-labelledby="ct-info-title">
          <h2 class="ct-card__title" id="ct-info-title">${esc(instName || appName)}</h2>
          ${info ? `<ul class="ct-info">${info}</ul>` : ''}
          ${social ? `<div class="ct-follow"><h3 class="ct-h3" id="ct-follow-title">${esc(t('contact.follow'))}</h3>${social}</div>` : ''}
        </section>
        <section class="ct-card" aria-labelledby="ct-form-title">
          <h2 class="ct-card__title" id="ct-form-title">${esc(t('contact.formTitle'))}</h2>
          ${formHtml}
        </section>
      </div>
      ${mapHtml}
      ${unitsHtml}
    </div>`;

  const org = organization(c);
  return siteFrame(c, site, {
    title: `${title} · ${instName || appName}`,
    description: `${title} ${instName || appName}: ${[address.replace(/\n/g, ' '), f.phone, f.email[0]].filter(Boolean).join(' · ')}`,
    current: '/contact',
    content,
    styles: STYLES,
    script: SCRIPT,
    robots: form.sent || Object.keys(form.errors).length || form.wait ? 'noindex, follow' : 'index, follow',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'ContactPage',
      name: title,
      about: {
        ...org,
        ...(address ? { address: address.replace(/\n/g, ' ') } : {}),
        ...(f.phone ? { telephone: f.phone } : {}),
        ...(f.email[0] ? { email: f.email[0] } : {}),
      },
    },
  });
}

// ---------- /qa ----------

const QA_PER_PAGE = 10;

/** The topic in the page's language (topics are kept by their Thai name). */
const topicName = (c, categories, name) => {
  const hit = categories.find((x) => x.th === name || x.en === name);
  return hit ? (c.lang === 'en' ? hit.en || hit.th : hit.th || hit.en) : name;
};

/** /qa. published: answered questions staff chose to show (server/lib/messages.js forPublic), this page's share. */
function renderQa({ site, contact, form, published = [], page = 1, pages = 1, ...options }) {
  const c = context({ ...options, pagePath: '/qa' });
  const { t, lang, instName, appName } = c;
  const title = t('qa.title');
  const labels = { firstName: t('qa.firstName'), lastName: t('qa.lastName'), email: t('qa.email'), phone: t('qa.phone'), category: t('qa.category'), body: t('qa.detail') };
  const options2 = contact.categories.map((x) => ({ value: x.th || x.en, label: lang === 'en' ? x.en || x.th : x.th || x.en }));

  const formHtml = `${notice(c, 'qa', form, labels)}
      ${formOpen(c, 'qa', form, 'ct-qa-form-title')}
      <div class="ct-grid2">
        ${field(c, 'qa', form, { name: 'firstName', label: labels.firstName, required: true, autocomplete: 'given-name', max: 60 })}
        ${field(c, 'qa', form, { name: 'lastName', label: labels.lastName, required: true, autocomplete: 'family-name', max: 60 })}
        ${field(c, 'qa', form, { name: 'email', label: labels.email, type: 'email', required: true, autocomplete: 'email', max: LIMITS.email })}
        ${field(c, 'qa', form, { name: 'phone', label: labels.phone, type: 'tel', required: true, autocomplete: 'tel', inputmode: 'tel', max: LIMITS.phone })}
        ${field(c, 'qa', form, { name: 'category', label: labels.category, required: true, options: options2, wide: true })}
        ${field(c, 'qa', form, { name: 'body', label: labels.body, area: true, rows: 6, max: LIMITS.body, wide: true })}
      </div>
      ${formClose(c, 'qa', 'qa.send', form)}`;

  const to = (n) => {
    const base = c.hrefFor(lang);
    return n > 1 ? `${base}${base.includes('?') ? '&' : '?'}page=${n}` : base;
  };
  const pager = pages > 1 ? `<nav class="st-pager" aria-label="${attr(t('site.pages'))}">
          ${page > 1 ? `<a class="btn btn--outline btn--sm" href="${attr(to(page - 1))}" rel="prev">${icon('chevron-left')}${esc(t('site.prevPage'))}</a>` : '<span></span>'}
          <span class="st-pager__at">${esc(t('site.pageOf', { n: page, total: pages }))}</span>
          ${page < pages ? `<a class="btn btn--outline btn--sm" href="${attr(to(page + 1))}" rel="next">${esc(t('site.nextPage'))}${icon('chevron-right')}</a>` : '<span></span>'}
        </nav>` : '';
  const list = published.length ? `<ol class="ct-qa">${published.map((m) => `<li class="ct-qa__item">
          <article>
            <p class="ct-qa__meta">${m.category ? `<span class="st-card__tag">${esc(topicName(c, contact.categories, m.category))}</span>` : ''}<time datetime="${attr(m.createdAt)}">${esc(dateText(lang, m.createdAt))}</time></p>
            <div class="ct-qa__q"><span class="ct-qa__mark" aria-hidden="true">Q</span><div class="ct-qa__text"><span class="visually-hidden">${esc(t('qa.question'))}: </span>${textBlock(m.body || topicName(c, contact.categories, m.category))}</div></div>
            <div class="ct-qa__a"><span class="ct-qa__mark ct-qa__mark--a" aria-hidden="true">A</span><div class="ct-qa__text"><span class="visually-hidden">${esc(t('qa.answer'))}: </span>${textBlock(m.answer)}</div></div>
          </article>
        </li>`).join('')}</ol>` : `<p class="lp-empty">${esc(t('qa.empty'))}</p>`;

  const content = `${pageHead(c, site, title)}
    <div class="st-wrap st-body ct-body">
      <section class="ct-card ct-card--form" aria-labelledby="ct-qa-form-title">
        <h2 class="ct-card__title" id="ct-qa-form-title">${esc(t('qa.formTitle'))}</h2>
        ${form.demo ? '' : `<p class="ct-card__intro">${esc(t('qa.intro'))}</p>`}
        ${formHtml}
      </section>
      <section class="ct-section" aria-labelledby="ct-qa-list-title">
        <h2 class="ct-h2" id="ct-qa-list-title">${esc(t('qa.listTitle'))}</h2>
        ${list}
        ${pager}
      </section>
    </div>`;

  return siteFrame(c, site, {
    title: `${title}${page > 1 ? ` (${t('site.pageOf', { n: page, total: pages })})` : ''} · ${instName || appName}`,
    description: `${title} ${instName || appName}: ${published.slice(0, 3).map((m) => m.body || topicName(c, contact.categories, m.category)).join(' · ')}`.slice(0, 300),
    current: '/qa',
    content,
    styles: STYLES,
    script: SCRIPT,
    robots: page > 1 || form.sent || Object.keys(form.errors).length || form.wait ? 'noindex, follow' : 'index, follow',
    jsonLd: published.length ? {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: published.map((m) => ({
        '@type': 'Question',
        name: (m.body || topicName(c, contact.categories, m.category)).slice(0, 300),
        acceptedAnswer: { '@type': 'Answer', text: m.answer.slice(0, 2000) },
      })),
    } : organization(c),
  });
}

// ---------- /feedback ----------

function renderFeedback({ site, form, ...options }) {
  const c = context({ ...options, pagePath: '/feedback' });
  const { t, instName, appName } = c;
  const title = t('feedback.title');
  const labels = { category: t('feedback.type'), name: t('feedback.name'), email: t('contact.email'), phone: t('contact.phone'), subject: t('contact.subject'), body: t('feedback.detail') };
  const typeError = form.errors.category;
  const types = `<fieldset class="ct-field ct-field--wide ct-choices" id="ct-feedback-category"${typeError ? ' aria-invalid="true" aria-describedby="ct-feedback-category-error"' : ''}>
          <legend class="ct-label">${esc(labels.category)} <span class="ct-req" aria-hidden="true">*</span></legend>
          <div class="ct-choices__row">
            ${FEEDBACK_TYPES.map((type) => `<label class="ct-choice"><input type="radio" name="category" value="${type}" required${form.values.category === type ? ' checked' : ''}><span>${esc(t(`feedback.type.${type}`))}</span></label>`).join('')}
          </div>
          ${typeError ? `<p class="ct-error" id="ct-feedback-category-error">${esc(t(`contact.error.${typeError}`))}</p>` : ''}
        </fieldset>`;

  const formHtml = `${notice(c, 'feedback', form, labels)}
      ${formOpen(c, 'feedback', form, 'ct-feedback-form-title')}
      <div class="ct-grid2">
        ${types}
        ${field(c, 'feedback', form, { name: 'name', label: labels.name, autocomplete: 'name', max: LIMITS.name, wide: true })}
        ${field(c, 'feedback', form, { name: 'email', label: labels.email, type: 'email', autocomplete: 'email', max: LIMITS.email })}
        ${field(c, 'feedback', form, { name: 'phone', label: labels.phone, type: 'tel', autocomplete: 'tel', inputmode: 'tel', max: LIMITS.phone })}
        ${form.demo ? '' : `<p class="ct-field--wide ct-note">${esc(t('feedback.replyNote'))}</p>`}
        ${field(c, 'feedback', form, { name: 'subject', label: labels.subject, required: true, max: LIMITS.subject, wide: true })}
        ${field(c, 'feedback', form, { name: 'body', label: labels.body, required: true, area: true, rows: 7, max: LIMITS.body, wide: true })}
      </div>
      ${formClose(c, 'feedback', 'feedback.send', form)}`;

  const content = `${pageHead(c, site, title)}
    <div class="st-wrap st-body ct-body">
      <section class="ct-card ct-card--form" aria-labelledby="ct-feedback-form-title">
        <h2 class="ct-card__title" id="ct-feedback-form-title">${esc(t('feedback.formTitle'))}</h2>
        <p class="ct-card__intro">${esc(t('feedback.intro'))}</p>
        ${formHtml}
      </section>
    </div>`;

  return siteFrame(c, site, {
    title: `${title} · ${instName || appName}`,
    description: `${title} ${instName || appName}: ${t('feedback.intro')}`,
    current: '/feedback',
    content,
    styles: STYLES,
    script: SCRIPT,
    robots: form.sent || Object.keys(form.errors).length || form.wait ? 'noindex, follow' : 'index, follow',
    jsonLd: organization(c),
  });
}

module.exports = { renderContact, renderQa, renderFeedback, unitOf, QA_PER_PAGE };
