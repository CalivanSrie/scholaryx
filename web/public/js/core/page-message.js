// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
import { toast } from './toast.js';
import { inSight, showRefusal } from './field-errors.js';

const notes = new WeakMap();

export function tell(box, text, { bad = false, here = false } = {}) {
  if (!box) return;
  const words = text || '';
  box.textContent = words;
  box.hidden = !words;
  const before = notes.get(box);
  if (before && (words || before.bad)) {
    before.note.remove();
    notes.delete(box);
  }
  if (!words || here || inSight(box)) return;
  const note = toast(words, { tone: bad ? 'error' : 'info', duration: 8000 });
  if (note) notes.set(box, { note, bad });
}

export function tellRefusal(box, { inputs, err, text }) {
  const words = showRefusal({ inputs, err, text });
  tell(box, words, { bad: true, here: Object.values(inputs).some((el) => el && el.dataset.refusal) });
}
