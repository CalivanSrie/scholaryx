import { api } from '../core/api.js';
import { h, icon } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { docRow } from './doc-list.js';

export async function renderMyDocuments(panel, userId) {
  if (!panel || !userId) return;
  let documents;
  try {
    ({ documents } = await api(`/docgen/documents?subjectUserId=${encodeURIComponent(userId)}&limit=100`, { background: true }));
  } catch {
    return;
  }
  if (!documents.length) return;
  panel.replaceChildren(
    h('h2', { class: 'mydocs__title', id: 'mydocs-title' }, icon('docs'), h('span', {}, t('docgen.mine.title'))),
    h('p', { class: 'mydocs__intro' }, t('docgen.mine.intro')),
    h('ul', { class: 'doc-list' }, documents.map((d) => docRow(d))),
  );
  panel.hidden = false;
}
