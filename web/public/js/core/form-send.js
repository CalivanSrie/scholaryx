// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
export function formSender(form, onError) {
  let sending = false;
  return async (work) => {
    if (sending) return;
    sending = true;
    const button = form.querySelector('button[type="submit"]');
    if (button) button.setAttribute('aria-busy', 'true');
    try {
      await work();
    } catch (err) {
      onError(err);
    } finally {
      sending = false;
      if (button) button.removeAttribute('aria-busy');
    }
  };
}
