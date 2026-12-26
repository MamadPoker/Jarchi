// The Channel points page (core/rewards.js): the channel's Kick rewards and last redemptions, a new reward or a change to
// one Jarchi made (saved on Kick), on / off, delete, and the streamer's answer to a waiting redemption. Each answers with the page as it is now, which also goes out by socket.
const rewards = require('../../core/rewards');

module.exports = function register(app) {
  app.get('/api/rewards', async (req, res) => res.json(await rewards.load())); // asks Kick again
  app.post('/api/rewards', async (req, res) => res.json(await rewards.save('', req.body)));
  app.put('/api/rewards/:id', async (req, res) => res.json(await rewards.save(req.params.id, req.body)));
  app.post('/api/rewards/:id/on', async (req, res) => res.json(await rewards.setOn(req.params.id, req.body?.on)));
  app.post('/api/rewards/redemptions/:id', async (req, res) => res.json(await rewards.decide(req.params.id, req.body?.accept)));
  app.delete('/api/rewards/:id', async (req, res) => res.json(await rewards.remove(req.params.id)));
};
