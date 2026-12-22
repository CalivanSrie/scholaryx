'use strict';

const { ROOT, loadConfig } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');

const envState = loadSecretsEnv(ROOT);

const { createDb } = require('../server/db');
const { createFeatures } = require('../server/lib/features');
const { createAccess } = require('../server/lib/access');
const { initVault } = require('../server/lib/vault');
const { refuseWhileRunning } = require('../server/lib/running-server');
const languages = require('../server/lib/languages');
const docgen = require('../server/lib/docgen');
const { lockedMode } = require('../server/lib/site-mode');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const STUDENT = arg('student', '69000001');
const BY = arg('by', 'demo-registrar');
const TEMPLATE = 'student_status';
const SOURCE = 'demo';
const PURPOSE = { en: 'Scholarship application', th: 'ประกอบการขอทุนการศึกษา' };

async function main() {
  const config = loadConfig();
  refuseWhileRunning(config.database, config.root, 'the demo certificate');
  const settings = createSettings({ appConfig: config.app, envState });
  if (lockedMode() === 'demo') settings.siteMode = 'demo';
  const features = createFeatures({ settings });
  const db = await createDb(config.database, { root: config.root });
  const access = createAccess(config.app, { features });
  await access.reload(db);
  initVault(settings);

  const student = await db.findUserByLogin(STUDENT);
  const by = await db.findUserByLogin(BY);
  if (!student) throw new Error(`No account ${STUDENT}. Add the demo student first, or name another with --student <id>.`);
  if (!by) throw new Error(`No account ${BY}. Add the demo registrar first, or name another with --by <id>.`);
  if (!access.can(by, 'docgen.issue', { orgUnitId: student.orgUnitId || '' })) {
    throw new Error(`${BY} may not issue certificates for ${STUDENT} (needs the permission docgen.issue over the student's unit).`);
  }

  const earlier = await db.listIssuedDocuments({ subjectUserId: student.id, templateKey: TEMPLATE, limit: 100 });
  const kept = earlier.find((d) => d.source === SOURCE && !d.revokedAt);
  if (kept) {
    console.log(`Nothing to do: ${STUDENT} already has the demo certificate ${kept.code}.`);
    return;
  }

  const engine = docgen.createDocgen({ db, access, settings, branding: config.branding || {}, features });
  const lang = languages.defaultLang(settings);
  const origin = String(((settings.get().site || {}).publicUrl) || '').replace(/\/+$/, '');
  const made = await engine.issue({
    templateKey: TEMPLATE, subjectUserId: student.id, lang, fields: { purpose: languages.pick(PURPOSE, lang) }, issuedBy: by, source: SOURCE, origin,
  });
  settings.audit({ action: 'document_issued', name: `${TEMPLATE} · ${student.studentId} · ${made.document.code}`, by: by.id, byName: by.name });
  console.log(`Issued ${TEMPLATE} to ${STUDENT} by ${BY}: code ${made.document.code} (${made.document.lang}).`);
}

main().then(() => process.exit(0), (err) => {
  console.error(err.message);
  process.exit(1);
});
