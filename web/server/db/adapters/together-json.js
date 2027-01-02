// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

module.exports = function togetherJson({ write, casesOf, conflict }) {
  let onSave = null;

  function persist() {
    const next = onSave;
    if (!next) return write();
    onSave = null;
    return next();
  }

  function refuseCase([name, given, , options]) {
    if (name === 'createCase') {
      if (casesOf().some((c) => c.id === given.id)) throw conflict('id');
      if (given.reference && casesOf().some((c) => c.reference === given.reference)) throw conflict('reference');
    }
    if (name === 'updateCase') {
      const cur = casesOf().find((c) => c.id === given);
      const expected = options && options.expectedUpdatedAt;
      if (!cur || (expected !== undefined && cur.updatedAt !== expected)) throw conflict('case');
    }
  }

  const saveTogether = (own) => async (steps) => {
    steps.forEach(refuseCase);
    const out = [];
    const run = (i) => {
      if (i === steps.length) return write();
      const [name, ...args] = steps[i];
      let saved = null;
      onSave = () => {
        saved = run(i + 1);
        return saved;
      };
      out[i] = own[name](...args);
      onSave = null;
      out[i].catch(() => {});
      if (!saved && i > 0) saved = run(i + 1);
      return saved;
    };
    run(0);
    const first = await out[0];
    if (out.length < steps.length && !(first && first.existing === true)) await run(1);
    return Promise.all(out);
  };

  return { persist, saveTogether };
};
