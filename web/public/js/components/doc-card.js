import { h, icon } from '../core/dom.js';
import { t, pick, secondTitle } from '../core/i18n.js';
import { formatNumber } from '../core/format.js';
import { sendRequest, submitForm } from './request-action.js';
import { featureOn } from '../core/features.js';

/**
 * One document or form in a list.
 * Documents the university issues get a "Request" button.
 * Forms get "Download", plus "Submit" when allowSubmit is true.
 */
export function docCard(item, { allowSubmit = false } = {}) {
  const isForm = item.kind === 'form';
  const online = isForm && Array.isArray(item.fields) && item.fields.length > 0; // filled in on the web
  let uses = item.uses || 0;
  const usesText = h('span', {}, icon('star'), t('hub.uses', { count: formatNumber(uses) }));
  const bumpUses = () => {
    uses += 1;
    usesText.lastChild.textContent = t('hub.uses', { count: formatNumber(uses) });
  };

  const actions = h('div', { class: 'doc-card__actions' });

  if (isForm && item.hasFile && featureOn('documents')) {
    const download = h('a', {
      class: 'btn btn--soft btn--sm',
      href: `/api/items/${encodeURIComponent(item.id)}/download`,
      download: true,
    }, icon('download'), h('span', {}, t('hub.download')));
    download.addEventListener('click', bumpUses);
    actions.append(download);
  }

  if ((!isForm || allowSubmit || online) && featureOn('requests') && !item.noRequest) {
    const send = h('button', { type: 'button', class: 'btn btn--primary btn--sm' },
      icon(online ? 'form' : 'send'), h('span', {}, t(online ? 'form.fillButton' : isForm ? 'hub.submit' : 'hub.request')));
    send.addEventListener('click', async () => {
      // Forms need the filled-in file attached; issued documents are just requested.
      if (isForm) submitForm(item, bumpUses);
      else if (await sendRequest(item)) bumpUses();
    });
    actions.append(send);
  }

  const second = secondTitle(item.title);
  return h('li', { class: 'doc-card' },
    h('span', { class: `tile ${isForm ? 'tile--form' : ''}` }, icon(item.icon || (isForm ? 'clipboard' : 'docs'))),
    h('div', { class: 'doc-card__body' },
      h('p', { class: 'doc-card__title' }, pick(item.title)),
      second ? h('p', { class: 'doc-card__sub', lang: second.lang }, second.text) : null,
      h('p', { class: 'doc-card__meta' },
        usesText,
        h('span', {}, icon(online ? 'form' : isForm ? 'pen' : 'building'), t(online ? 'hub.kind.online' : isForm ? 'hub.kind.form' : 'hub.kind.issued')),
      ),
    ),
    actions,
  );
}
