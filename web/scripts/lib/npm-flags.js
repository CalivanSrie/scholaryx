// Copyright 2026–2027 Natthaphak Phongsakhot (ArkadianHaus)
// SPDX-License-Identifier: MIT
'use strict';

const envKey = (name) => `npm_config_${String(name).replace(/-/g, '_')}`;

function eatenFlags(flags, { argv = process.argv.slice(2), env = process.env } = {}) {
  return Object.entries(flags)
    .filter(([flag, name]) => env[envKey(name)] !== undefined && !argv.some((a) => a === flag || a.startsWith(`${flag}=`)))
    .map(([flag]) => flag);
}

function refuseNpmFlags(script, flags, example, options = {}) {
  const eaten = eatenFlags(flags, options);
  if (!eaten.length) return;
  const err = new Error([
    `npm kept ${eaten.join(', ')} for itself (options after "npm run ${script}" without "--" go to npm, not to the script), so the script would run without ${eaten.length > 1 ? 'them' : 'it'}.`,
    'Nothing was changed.',
    `Put "--" before the options: npm run ${script} -- ${example}`,
  ].join('\n'));
  err.code = 'npm_flags';
  err.flags = eaten;
  throw err;
}

module.exports = { eatenFlags, refuseNpmFlags };
