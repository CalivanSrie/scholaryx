// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { FIXTURES, SAMPLE_SEED, useSampleConfig } = require('./lib/fixtures');

const WEB = path.resolve(__dirname, '..');
const SAMPLE_DIR = path.join(WEB, 'data', 'sample');
const TARGETS = { '': 'server/index.js', university: 'scripts/demo-university.js' };

function sampleEnv(dir, env = process.env) {
  const kept = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(SCX_|HOST$|NODE_ENV$)/i.test(name)));
  return {
    ...kept,
    HOST: '127.0.0.1',
    SCX_NO_DOTENV: '1',
    SCX_DB_ADAPTER: 'json',
    SCX_JSON_FILE: path.join(dir, 'db.json'),
    SCX_ADMISSIONS_JSON_FILE: path.join(dir, 'admissions.json'),
    SCX_SEED_FILE: SAMPLE_SEED,
    SCX_PRIVATE_DIR: path.join(dir, 'private'),
    SCX_UPLOAD_DIR: path.join(dir, 'uploads'),
    SCX_FORMS_DIR: path.join(dir, 'files'),
    SCX_SITE_DIR: path.join(dir, 'site'),
    SCX_BACKUP_DIR: path.join(dir, 'backups'),
    SCX_SITE_MODE_LOCK: 'real',
    SCX_TWO_FACTOR_ROLES: '',
  };
}

function prepareSample(dir) {
  const privateDir = path.join(dir, 'private');
  if (!fs.existsSync(path.join(privateDir, 'config'))) {
    fs.mkdirSync(privateDir, { recursive: true });
    useSampleConfig(privateDir);
    const file = path.join(privateDir, 'config', 'app.json');
    const app = JSON.parse(fs.readFileSync(file, 'utf8'));
    app.languages = { ...app.languages, default: 'en' };
    fs.writeFileSync(file, `${JSON.stringify(app, null, 2)}\n`);
  }
  const forms = path.join(dir, 'files');
  if (!fs.existsSync(forms)) fs.cpSync(path.join(FIXTURES, 'files'), forms, { recursive: true });
}

function main(args = process.argv.slice(2)) {
  const target = args.length > 1 ? undefined : TARGETS[args[0] || ''];
  if (!target) {
    console.error('Use "npm run sample" for the sample university, or "npm run sample -- university" for its pretend sign-in page.');
    process.exitCode = 1;
    return;
  }
  const env = sampleEnv(SAMPLE_DIR);
  prepareSample(SAMPLE_DIR);
  for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
  Object.assign(process.env, env);
  process.argv = [process.argv[0], path.join(WEB, target)];
  process.chdir(WEB);
  console.log(`Sample university: everything is kept in ${path.relative(path.dirname(WEB), SAMPLE_DIR)}, apart from your own data. This computer only.`);
  require(path.join(WEB, target));
}

if (require.main === module) main();

module.exports = { SAMPLE_DIR, sampleEnv, prepareSample };
