'use strict';

const shift = Number(process.env.SCX_TEST_CLOCK_SHIFT || 0);
if (shift) {
  const realNow = Date.now;
  Date.now = () => realNow.call(Date) + shift;
}
