import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { setUpTabs } from './office-tabs.js';
import { officeResultsView } from './evaluation-results.js';
import { roundsView, progressView } from './evaluation-office-rounds.js';
import { formsView, settingsView } from './evaluation-office-forms.js';

const P = 'evo';

start(async () => {
  const { me } = await boot({ page: 'evaluation-office', titleKey: 'evaluation.officeTitle' });
  const office = Boolean(me && me.evaluation && me.evaluation.office);
  const { manage, view, root } = office ? await api('/evaluation/office') : { manage: false, view: false, root: false };
  const show = setUpTabs(P, 'evaluation-office', [manage ? 'rounds' : '', manage ? 'progress' : '', view ? 'results' : '', manage ? 'forms' : '', root ? 'settings' : ''], {
    rounds: (box) => roundsView(box),
    progress: (box) => progressView(box),
    results: (box) => officeResultsView(box, P),
    forms: (box) => formsView(box),
    settings: (box) => settingsView(box),
  });
  await show();
  window.addEventListener('hashchange', show);
});
