'use strict';

const { cleanSteps } = require('./flows');

const TYPE_NAME = /^[a-z][a-z0-9_-]{0,29}(\.[a-z0-9][a-z0-9_-]{0,29}){1,2}$/;
const REGISTRY = new Map();

async function subjectUnit(c, { db }) {
  const subject = await db.findUserById(c.subjectUserId);
  return subject ? subject.orgUnitId || '' : null;
}

function defineType(registry, type, def = {}) {
  if (typeof type !== 'string' || !TYPE_NAME.test(type)) throw new Error(`workflow: bad type name "${type}"`);
  const name = def.name && typeof def.name === 'object' ? { en: String(def.name.en || def.name.th || type), th: String(def.name.th || def.name.en || type) } : { en: type, th: type };
  const entry = {
    type,
    feature: typeof def.feature === 'string' && def.feature ? def.feature : 'workflow',
    name,
    defaultSteps: cleanSteps(def.defaultSteps),
    unitOf: typeof def.unitOf === 'function' ? def.unitOf : null,
    describe: typeof def.describe === 'function' ? def.describe : null,
    facts: typeof def.facts === 'function' ? def.facts : null,
    filed: typeof def.filed === 'function' ? def.filed : null,
    onDecided: typeof def.onDecided === 'function' ? def.onDecided : null,
    actions: typeof def.actions === 'function' || Array.isArray(def.actions) ? def.actions : null,
    guard: typeof def.guard === 'function' ? def.guard : null,
    eligible: typeof def.eligible === 'function' ? def.eligible : null,
    personal: typeof def.personal === 'function' ? def.personal : null,
    currentUnit: typeof def.currentUnit === 'function' ? def.currentUnit : null,
    cancellable: typeof def.cancellable === 'function' ? def.cancellable : null,
    href: typeof def.href === 'function' ? def.href : null,
    hiddenFrom: typeof def.hiddenFrom === 'function' ? def.hiddenFrom : null,
    ownerMask: typeof def.ownerMask === 'function' ? def.ownerMask : null,
    ownNotice: typeof def.ownNotice === 'function' ? def.ownNotice : null,
    quiet: def.quiet === true,
    tells: def.tells === true,
    noMail: def.noMail === true,
    forceProof: def.forceProof === true,
    requiredSteps: Array.isArray(def.requiredSteps) ? def.requiredSteps.filter((x) => typeof x === 'string' && x) : [],
  };
  registry.set(type, entry);
  return entry;
}

module.exports = { REGISTRY, defineType, subjectUnit, TYPE_NAME };
