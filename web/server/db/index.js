'use strict';

const path = require('node:path');

const BUILT_IN = {
  json: () => require('./adapters/json'),
  postgres: () => require('./adapters/postgres'),
};

/** Every adapter must provide these. Details: server/db/CONTRACT.md */
const REQUIRED_METHODS = [
  'findUserByLogin',
  'findUserById',
  'createUser',
  'listAnnouncements',
  'listCategories',
  'listItems',
  'getItem',
  'incrementItemUse',
  'listRequests',
  'getRequest',
  'createRequest',
  'countRequests',
  // Staff back office
  'listAllRequests',
  'getRequestById',
  'updateRequest',
  'countRequestsByStatus',
  'addFile',
  'listFiles',
  'getFile',
  'createAnnouncement',
  'updateAnnouncement',
  'deleteAnnouncement',
  'createItem',
  'updateItem',
  'deleteItem',
  // Messages from the public contact pages (/contact, /qa, /feedback)
  'createMessage',
  'listMessages',
  'countMessages',
  'getMessage',
  'updateMessage',
  'deleteMessage',
  'listOrgUnits',
  'createOrgUnit',
  'updateOrgUnit',
  'deleteOrgUnit',
  'listRoles',
  'createRole',
  'updateRole',
  'deleteRole',
];

async function createDb(dbConfig, { root }) {
  const name = dbConfig.adapter;
  let factory;
  let options;

  if (BUILT_IN[name]) {
    factory = BUILT_IN[name]();
    options = dbConfig[name] || {};
  } else if (typeof name === 'string' && (name.startsWith('./') || name.startsWith('../'))) {
    factory = require(path.resolve(root, name));
    options = dbConfig.custom || {};
  } else {
    throw new Error(`Unknown database adapter "${name}". Use: ${Object.keys(BUILT_IN).join(', ')}, or a path like ./adapters/mine.js`);
  }

  const adapter = await factory(options, { root });
  const missing = REQUIRED_METHODS.filter((m) => typeof adapter[m] !== 'function');
  if (missing.length) throw new Error(`Database adapter "${name}" is missing: ${missing.join(', ')}`);
  return adapter;
}

class ConflictError extends Error {
  constructor(field) {
    super(`conflict:${field}`);
    this.code = 'SCX_CONFLICT';
    this.field = field;
  }
}

module.exports = { createDb, ConflictError, REQUIRED_METHODS };
