import { boot, start } from '../core/boot.js';
import { api } from '../core/api.js';
import { $, h } from '../core/dom.js';
import { t } from '../core/i18n.js';
import { emptyState } from '../components/states.js';
import { setOverview } from './academics-ui.js';
import { setUpTerms, termsChanged } from './academics-terms.js';
import { setUpCourses } from './academics-courses.js';
import { setUpCurricula } from './academics-curricula.js';
import { setUpSections, sectionsTermsChanged } from './academics-sections.js';
import { setUpMine } from './academics-mine.js';

const STAFF_VIEWS = ['terms', 'courses', 'curricula', 'sections'];
const ready = new Set();
let shown = [];

start(async () => {
  const { me } = await boot({ page: 'academics', titleKey: 'academics.pageTitle' });
  const perms = new Set((me && me.permissions) || []);
  const staff = perms.has('academics.manage') || perms.has('academics.view');
  const reach = (me && me.academics) || {};
  const mine = Boolean(reach.teaching || reach.enrolled);
  if (staff) setOverview(await api('/academics/overview'));
  shown = [...(mine || !staff ? ['mine'] : []), ...(staff ? STAFF_VIEWS : [])];
  const mineLabel = t(reach.teaching ? 'academics.nav.mine' : 'academics.nav.enrolled');
  const tabs = $('#ac-tabs');
  tabs.querySelectorAll('[role="tab"]').forEach((tab) => {
    tab.hidden = !shown.includes(tab.dataset.view);
    if (tab.dataset.view === 'mine') tab.textContent = mineLabel;
    tab.addEventListener('click', () => {
      if (location.hash !== `#${tab.dataset.view}`) history.replaceState(null, '', `#${tab.dataset.view}`);
      show(tab.dataset.view);
    });
  });
  tabs.hidden = shown.length < 2;
  if (!staff) $('#ac-title').textContent = mineLabel;
  if (!staff && !mine) {
    $('#view-mine').replaceChildren(h('ul', { class: 'staff-list' }, emptyState(t('academics.mine.empty'))));
    $('#view-mine').hidden = false;
    ready.add('mine');
    return;
  }
  window.addEventListener('hashchange', () => show(fromHash()));
  show(fromHash());
});

function fromHash() {
  const asked = location.hash.slice(1);
  if (shown.includes(asked)) return asked;
  return shown.includes('terms') ? 'terms' : shown[0];
}

function onTerms() {
  termsChanged();
  sectionsTermsChanged();
}

function show(name) {
  document.querySelectorAll('#ac-tabs [role="tab"]').forEach((tab) => tab.setAttribute('aria-selected', String(tab.dataset.view === name)));
  document.querySelectorAll('.ac-view').forEach((v) => { v.hidden = v.id !== `view-${name}`; });
  if (ready.has(name)) return;
  ready.add(name);
  const root = $(`#view-${name}`);
  if (name === 'mine') setUpMine(root);
  if (name === 'terms') setUpTerms(root, { onTerms });
  if (name === 'courses') setUpCourses(root);
  if (name === 'curricula') setUpCurricula(root);
  if (name === 'sections') setUpSections(root);
}
