'use strict';

/**
 * DEMO ONLY: gives the sample faculty and unit websites (made-up) contact details,
 * so the footers and the /contact page have something to show:
 *
 *   npm run sample:contacts          fill the sample sites that have none yet
 *   npm run sample:contacts -- --dry  only say what would change
 *
 * Only a site still marked as sample data (updatedBy "ข้อมูลตัวอย่าง") whose contact details are all empty
 * is changed, so nothing typed by a person is ever replaced. Every number, address and page is made up:
 * the phone is the sample university's 0 2000 0000, emails and websites are on its demo domain
 * example.edu, or SCX_DEMO_EMAIL_DOMAIN in .env (the same one npm run demo:university uses); Facebook pages are
 * <SCX_DEMO_SOCIAL_PREFIX>.<unit> (default exampleuniversity).
 *
 * With PostgreSQL the site files live in the database (server/lib/site-sync.js), so the folder is first
 * brought up to date from it and the changed files are then sent back to it, as the server does at start.
 * A running server shows the new details at once (it reads site.json on every page).
 */

const { loadConfig, ROOT } = require('../server/lib/config');
const { loadSecretsEnv, createSettings } = require('../server/lib/settings');
const { createDb } = require('../server/db');
const { siteDirFor } = require('../server/lib/landing');
const { createFacultySites } = require('../server/lib/faculty-sites');
const { createSiteSync, supported } = require('../server/lib/site-sync');
const { refuseNpmFlags } = require('./lib/npm-flags');

const SAMPLE_MARK = 'ข้อมูลตัวอย่าง';
// Read when used: .env is loaded in main().
const domain = () => process.env.SCX_DEMO_EMAIL_DOMAIN || 'example.edu';
const socialPrefix = () => process.env.SCX_DEMO_SOCIAL_PREFIX || 'exampleuniversity';

// code: [phone extension (as on its sample contact block), Facebook page name]
const SAMPLES = {
  eng: ['100', 'eng'],
  business: ['110', 'business'],
  it: ['120', 'it'],
  arts: ['130', 'liberalarts'],
  education: ['140', 'education'],
  sci: ['150', 'scitech'],
  human: ['160', 'human'],
  agri: ['170', 'agri'],
  nursing: ['180', 'nursing'],
  arit: ['150', 'arit'],
  culture: ['140', 'culture'],
  research: ['130', 'research'],
  registrar: ['160', 'registrar'],
  president: ['170', 'president'],
  central: ['180', 'central'],
  planning: ['190', 'planning'],
  student: ['200', 'student'],
  pr: ['210', 'pr'],
  'demo-school': ['220', 'demoschool'],
};

const contactFor = (code) => {
  const [ext, page] = SAMPLES[code];
  return {
    phone: `0 2000 0000 ต่อ ${ext}`,
    email: `${code}@${domain()}`,
    facebook: `https://www.facebook.com/${socialPrefix()}.${page}`,
    link: `https://${code}.${domain()}/`,
  };
};

async function main() {
  refuseNpmFlags('sample:contacts', { '--dry': 'dry-run' }, '--dry');
  const dry = process.argv.includes('--dry');
  const envState = loadSecretsEnv(ROOT); // before loadConfig: the .env file may choose the database
  const config = loadConfig();
  const siteDir = siteDirFor(config.root);
  let sync = null;
  // The json database never holds the site files, so it is not even opened.
  if (config.database.adapter !== 'json') {
    const settings = createSettings({ appConfig: config.app, envState });
    const db = await createDb(config.database, { root: config.root });
    if (supported(db)) {
      sync = createSiteSync({ db, siteDir, settings });
      await sync.restore();
    }
  }
  const sites = createFacultySites(siteDir);

  let changed = 0;
  for (const site of sites.list()) {
    const empty = Object.values(site.contact).every((v) => !v);
    if (!SAMPLES[site.code] || site.updatedBy !== SAMPLE_MARK || !empty) {
      console.log(`  ${site.code}: left as it is`);
      continue;
    }
    const contact = contactFor(site.code);
    if (!dry) sites.save({ ...site, contact });
    changed += 1;
    console.log(`  ${site.code}: ${contact.phone} · ${contact.email}`);
  }
  if (sync && changed && !dry) await sync.pushAll(); // sends the changed site.json files to the database
  console.log(dry ? `${changed} site(s) would get contact details.` : `${changed} site(s) now have contact details.`);
  process.exit(0); // the PostgreSQL pool would keep the script open
}

main().catch((err) => {
  console.error(`[sample:contacts] ${err.message}`);
  process.exit(1);
});
