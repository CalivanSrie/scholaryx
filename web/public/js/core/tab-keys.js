const TAB = '[role="tab"]';

function usable(tab) {
  return !tab.hidden && !tab.disabled && !tab.closest('[hidden]') && tab.getAttribute('aria-disabled') !== 'true';
}

function tabsOf(list) {
  return [...list.querySelectorAll(TAB)].filter((tab) => tab.closest('[role="tablist"]') === list);
}

let made = 0;

function idOf(el, base) {
  if (!el.id) {
    made += 1;
    el.id = `${base}-${made}`;
  }
  return el.id;
}

function setAttr(el, name, value) {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

function panelOf(list, tab) {
  const doc = list.ownerDocument;
  const named = tab.getAttribute('aria-controls');
  if (named && doc.getElementById(named)) return doc.getElementById(named);
  const prefix = list.id && list.id.endsWith('-tabs') ? list.id.slice(0, -5) : '';
  const view = tab.dataset.view;
  if (prefix && view && doc.getElementById(`${prefix}-view-${view}`)) return doc.getElementById(`${prefix}-view-${view}`);
  const shared = list.dataset.tabpanel || (prefix ? `${prefix}-views` : '');
  return (shared && doc.getElementById(shared)) || null;
}

export function wire(list) {
  const tabs = tabsOf(list);
  const current = tabs.find((tab) => tab.getAttribute('aria-selected') === 'true');
  tabs.forEach((tab) => {
    const panel = panelOf(list, tab);
    if (!panel) return;
    const tabId = idOf(tab, 'tab');
    setAttr(tab, 'aria-controls', idOf(panel, 'tabpanel'));
    setAttr(panel, 'role', 'tabpanel');
    const shared = tabs.filter((other) => other !== tab && panelOf(list, other) === panel).length > 0;
    if (!shared || tab === current) setAttr(panel, 'aria-labelledby', tabId);
    if (!panel.hasAttribute('tabindex')) panel.tabIndex = 0;
  });
}

export function rove(list) {
  wire(list);
  const tabs = tabsOf(list);
  const open = tabs.filter(usable);
  const current = open.find((tab) => tab.getAttribute('aria-selected') === 'true') || open[0];
  tabs.forEach((tab) => {
    const want = tab === current ? 0 : -1;
    if (tab.tabIndex !== want) tab.tabIndex = want;
  });
}

function step(event) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const tab = event.target.closest && event.target.closest(TAB);
  const list = tab && tab.closest('[role="tablist"]');
  if (!list) return;
  const vertical = list.getAttribute('aria-orientation') === 'vertical';
  const back = vertical ? 'ArrowUp' : 'ArrowLeft';
  const forward = vertical ? 'ArrowDown' : 'ArrowRight';
  if (![back, forward, 'Home', 'End'].includes(event.key)) return;
  const open = tabsOf(list).filter(usable);
  if (!open.length) return;
  const at = open.indexOf(tab);
  let next;
  if (event.key === 'Home') next = open[0];
  else if (event.key === 'End') next = open[open.length - 1];
  else next = open[(at + (event.key === forward ? 1 : open.length - 1)) % open.length];
  event.preventDefault();
  if (next === tab) return;
  next.focus();
  next.click();
  if (next.ownerDocument.activeElement !== next) {
    list.dispatchEvent(new CustomEvent('scx:tablayout', { bubbles: true }));
    next.focus();
  }
}

function touchesTabs(change) {
  if (change.type !== 'childList') return Boolean(change.target.matches && change.target.matches(`${TAB}, [role="tablist"]`));
  return [...change.addedNodes].some((n) => n.nodeType === 1 && (n.matches(`${TAB}, [role="tablist"]`) || n.querySelector(TAB)));
}

export function setUpTabKeys(root = document) {
  const doc = root.ownerDocument || root;
  if (doc.documentElement.dataset.tabKeys) return;
  doc.documentElement.dataset.tabKeys = '1';
  doc.addEventListener('keydown', step);
  const all = () => doc.querySelectorAll('[role="tablist"]').forEach(rove);
  all();
  let queued = false;
  new MutationObserver((changes) => {
    if (queued || !changes.some(touchesTabs)) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      all();
    });
  }).observe(doc.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-selected', 'hidden', 'disabled', 'role'] });
}
