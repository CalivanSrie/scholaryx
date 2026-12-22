'use strict';

const { REGISTRY, defineType } = require('./types');
const { createEngine, versionOf } = require('./engine');

let current = null;

function bind(engine) {
  current = engine;
  return engine;
}

function engine() {
  if (!current) throw new Error('workflow: the approval engine has not started (server/api/workflow.js)');
  return current;
}

module.exports = {
  registerType: (type, def) => defineType(REGISTRY, type, def),
  start: (opts) => engine().start(opts),
  changePayload: (caseId, payload, by) => engine().changePayload(caseId, payload, by),
  cancel: (caseId, by, opts) => engine().cancel(caseId, by, opts),
  revise: (caseId, change, by) => engine().revise(caseId, change, by),
  sendBack: (caseId, by, opts) => engine().sendBack(caseId, by, opts),
  ready: () => Boolean(current) && current.ready(),
  types: REGISTRY,
  createEngine,
  versionOf,
  bind,
  engine,
};
