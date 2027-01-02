// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
(function () {
  'use strict';
  var box = document.getElementById('old-browser');
  var knows = 'noModule' in document.createElement('script')
    && 'SecurityPolicyViolationEvent' in window
    && 'crossOriginIsolated' in window
    && typeof window.fetch === 'function'
    && (!window.isSecureContext || Boolean(window.crypto && window.crypto.subtle));
  if (box && !knows) box.removeAttribute('hidden');
}());
