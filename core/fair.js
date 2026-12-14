// A fair whole number from 0 to n - 1, for whatever picks a winner viewers see (the giveaway, Song Battle's bracket):
// crypto, not Math.random, and values past the last full multiple of n are drawn again, so every number has exactly the
// same chance. The panel has the same function (randInt in panel/js/luck.js) for the wheel and the coins.
function randInt(n) {
  const max = 2 ** 32 - (2 ** 32 % n),
    b = new Uint32Array(1);
  do crypto.getRandomValues(b);
  while (b[0] >= max);
  return b[0] % n;
}

module.exports = { randInt };
