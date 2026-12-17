// When a downloaded update restarts Jarchi by itself (electron/main.js): it has waited 24 hours and the streamer isn't
// live. live(): true, false, or null when Kick or Twitch doesn't say. Only a clear "not live" counts: asked every minute
// through a long stream, one failed answer must not restart Jarchi in the middle of it.
const WAIT_MS = 24 * 3600e3;

/** @param {number} since when it was downloaded @param {() => Promise<boolean | null>} live */
const due = async (since, live, now = Date.now()) => now - since >= WAIT_MS && (await live().catch(() => null)) === false;

module.exports = { due, WAIT_MS };
