// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
(function () {
  var cap = window.Capacitor;
  var known = ((cap && cap.PluginHeaders) || []).some(function (p) { return p && p.name === 'SystemBars'; });
  if (!known) return;
  var now = '';

  function settle() {
    var probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;height:env(safe-area-inset-top,0px)';
    document.documentElement.appendChild(probe);
    var style = probe.getBoundingClientRect().height > 0 ? 'DARK' : 'DEFAULT';
    document.documentElement.removeChild(probe);
    if (style === now) return;
    now = style;
    cap.nativePromise('SystemBars', 'setStyle', { style: style }).catch(function () {});
  }

  window.addEventListener('load', settle);
  window.addEventListener('resize', settle);
})();
