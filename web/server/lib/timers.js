'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const { outsideRun } = require('./job-run');

const owner = new AsyncLocalStorage();

function sweepEvery(fn, ms) {
  const timer = outsideRun(() => setInterval(fn, ms));
  timer.unref();
  const timers = owner.getStore();
  if (timers) timers.push(timer);
  return timer;
}

const withTimers = (timers, fn) => owner.run(timers, fn);

module.exports = { sweepEvery, withTimers };
