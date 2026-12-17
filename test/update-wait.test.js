const test = require('node:test');
const assert = require('node:assert/strict');
const { due, WAIT_MS } = require('../electron/update-wait');

test('a downloaded update restarts Jarchi by itself after 24 hours, only on a clear "not live"', async () => {
  const says = (v) => async () => v;
  const never = async () => assert.fail('not asked before the 24 hours are up');
  assert.equal(await due(1000, never, 1000 + WAIT_MS - 1), false);
  assert.equal(await due(1000, says(false), 1000 + WAIT_MS), true);
  assert.equal(await due(0, says(false)), true); // Windows shut down with it waiting: right at the next start
  assert.equal(await due(0, says(true)), false);
  assert.equal(await due(0, says(null)), false); // Kick or Twitch doesn't say
  assert.equal(await due(0, says(undefined)), false); // an answer that's no answer (an error from the server)
  assert.equal(await due(0, () => Promise.reject(new Error('no answer'))), false);
});
