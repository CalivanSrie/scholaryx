'use strict';

/**
 * Ports for the test servers. With no port given, the operating system picks one nobody uses, so checks
 * running at the same time (another worktree, another terminal) never meet on one port.
 */

const net = require('node:net');

/** Resolves with `port` once it is seen free on 127.0.0.1 (port 0: one the system picks); rejects naming it when it is taken. */
function claim(port, name) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', (err) => {
      if (err.code === 'EADDRINUSE' || err.code === 'EACCES') reject(new Error(`Port ${port} (${name}) is already in use or not allowed: stop the program on it, or give another port.`));
      else reject(err);
    });
    probe.listen(port, '127.0.0.1', () => {
      const free = probe.address().port;
      probe.close(() => resolve(free));
    });
  });
}

/** The port for a test server: `given` (from --port or an environment variable named `name`) when set, else a free one. */
async function testPort(given, name = 'port') {
  if (given === undefined || given === null || given === '') return claim(0, 'picked by the system');
  const port = Number(given);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`${name} must be a port number from 1 to 65535, not "${given}".`);
  return claim(port, name);
}

/** Why the test server on `port` did not start, from its output. */
function startError(port, log) {
  if (/EADDRINUSE|already in use/.test(log)) return new Error(`The test server could not start: port ${port} was taken by another program just before. Run the check again.`);
  return new Error(`The test server on port ${port} did not start:\n${log.slice(-2000)}`);
}

/** Waits until server/index.js (spawned as `child`) answers on `port`; fails at once if it stops. */
async function waitForServer(child, port, log, { tries = 1500 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/branding`, { signal: AbortSignal.timeout(2000) });
      await res.arrayBuffer();
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw startError(port, log());
}

async function dropClosedConnections() {
  for (let i = 0; i < 2; i += 1) await new Promise((resolve) => { setImmediate(resolve); });
}

module.exports = { testPort, startError, waitForServer, dropClosedConnections };
