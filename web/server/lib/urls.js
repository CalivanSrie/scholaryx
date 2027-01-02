'use strict';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** https anywhere, or http only on this computer (for testing). No passwords inside the address. */
function isAllowedUrl(value) {
  if (typeof value !== 'string' || value.length > 2000) return false;
  try {
    const u = new URL(value);
    if (u.username || u.password) return false;
    if (u.protocol === 'https:') return true;
    return u.protocol === 'http:' && LOCAL_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
}

const originOf = (value) => new URL(value).origin;

const pageOf = (address) => address.split(/[?#]/)[0].replace(/(?<!\/)\/+$/, '') || '/';

module.exports = { isAllowedUrl, originOf, pageOf };
