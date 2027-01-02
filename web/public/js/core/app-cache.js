// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
function shell() {
  const cap = window.Capacitor;
  const plugin = ((cap && cap.PluginHeaders) || []).find((p) => p && p.name === 'ScxShell');
  const able = plugin && (plugin.methods || []).some((m) => m && m.name === 'clearCache');
  return able ? (method) => cap.nativePromise('ScxShell', method, {}) : null;
}

export async function cacheInfo() {
  const ask = shell();
  return ask ? ask('cacheInfo').catch(() => null) : null;
}

export async function offerCacheClear({ row, button, size, sizeText, onCleared, onFailed }) {
  const ask = shell();
  const info = ask ? await cacheInfo() : null;
  if (!info) return;
  const show = (now) => { size.textContent = sizeText(now.bytes); };
  show(info);
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true');
    try {
      show(await ask('clearCache'));
      onCleared();
    } catch {
      onFailed();
    } finally {
      button.removeAttribute('aria-busy');
    }
  });
  row.hidden = false;
}
