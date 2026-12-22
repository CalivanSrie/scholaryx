'use strict';

/**
 * The kit in git is blank (web/config has no university). Test servers get a sample university instead,
 * laid over it the same way an install's own config is: <private folder>/config/*.json.
 */

const fs = require('node:fs');
const path = require('node:path');

const FIXTURES = path.join(__dirname, '..', 'fixtures');
const SAMPLE_SEED = path.join(FIXTURES, 'seed.json');

function useSampleConfig(privateDir) {
  fs.cpSync(path.join(FIXTURES, 'config'), path.join(privateDir, 'config'), { recursive: true });
}

module.exports = { FIXTURES, SAMPLE_SEED, useSampleConfig };
