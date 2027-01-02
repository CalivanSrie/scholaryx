// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { api } from '../core/api.js';
import { phoneNotices, stopPhoneNotices } from '../core/app-shell.js';

export async function loadPhoneNotices() {
  return api('/me/device-notices').catch(() => ({ available: false, devices: [] }));
}

export async function stopNoticesOf(id) {
  const { devices } = await api('/me/device-notices/stop', { method: 'POST', body: { id } });
  return devices;
}

export async function offerPhoneNotices({ row, button, state, words, onText, onError, onChanged = () => {} }) {
  const ask = phoneNotices();
  if (!ask) return;
  const [phone, server] = await Promise.all([ask('info').catch(() => null), loadPhoneNotices()]);
  if (!phone || !server.available) return;
  let on = Boolean(phone.on && phone.allowed && server.devices.some((d) => d.here));
  if (phone.on && !on) await stopPhoneNotices();
  const show = () => {
    button.setAttribute('aria-checked', String(on));
    state.textContent = words(on ? 'on' : 'off');
  };
  const turnOn = async () => {
    const { allowed } = await ask('allow');
    if (!allowed) {
      onText('blocked');
      return;
    }
    const { key, known } = await api('/me/device-notices', { method: 'POST', body: {} });
    try {
      await ask('start', { key, known });
    } catch (err) {
      await api('/me/device-notices/stop', { method: 'POST', body: {} }).catch(() => {});
      throw err;
    }
    on = true;
    onText('turnedOn');
  };
  const turnOff = async () => {
    await stopPhoneNotices();
    on = false;
    await api('/me/device-notices/stop', { method: 'POST', body: {} });
    onText('turnedOff');
  };
  button.addEventListener('click', async () => {
    if (button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true');
    try {
      await (on ? turnOff() : turnOn());
    } catch (err) {
      onError(err);
    } finally {
      button.removeAttribute('aria-busy');
      show();
      onChanged();
    }
  });
  show();
  row.hidden = false;
}
