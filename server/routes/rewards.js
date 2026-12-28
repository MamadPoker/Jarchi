// The Channel points page (core/rewards.js): the channel's Kick and Twitch rewards and last redemptions, its main switch, a
// new reward or a change to one Jarchi made (saved on the platforms it's on), on / off, delete, what a reward shows on stream,
// and the streamer's answer to a waiting redemption. Each answers with the page as it is now, which also goes out by socket.
// And its "Connect to OBS" card (connectors/obs.js): the password only ever comes in, in the body; no answer has it.
const rewards = require('../../core/rewards');
const rewardQueue = require('../../core/rewardqueue');
const obs = require('../../connectors/obs');

module.exports = function register(app, { raw, received }) {
  // Asks Kick and Twitch again, and OBS (what's in it comes by socket): the page opened, or its window is back from one of them.
  app.get('/api/rewards', async (req, res) => {
    obs.read();
    res.json(await rewards.load());
  });
  app.post('/api/rewards/main', (req, res) => res.json(rewards.setMain(req.body?.on)));
  app.post('/api/rewards', async (req, res) => res.json(await rewards.save('', req.body)));
  app.put('/api/rewards/:id', async (req, res) => res.json(await rewards.save(req.params.id, req.body)));
  // A file for "On stream" (kind: image, a video too, or sound) -> { file, name, ms? }, for the editor to save with the reward.
  // A sound's link can be a SoundCloud track's: nothing is downloaded -> { source, link, name }.
  app.post('/api/rewards/files/:kind', raw, async (req, res) => {
    const link = req.params.kind === 'sound' && req.get('x-link'),
      song = link && (await rewards.song(link));
    if (song) return res.json(song);
    const { buf, name } = await received(req, { https: true });
    res.json(await rewards.keepFile(req.params.kind, buf, name));
  });
  app.put('/api/rewards/:id/show', (req, res) => res.json(rewards.setShow(req.params.id, req.body)));
  app.post('/api/rewards/skip', (req, res) => res.json(rewardQueue.skip())); // the one on stream now
  app.post('/api/rewards/:id/on', async (req, res) => res.json(await rewards.setOn(req.params.id, req.body?.on)));
  app.post('/api/rewards/redemptions/:id', async (req, res) => res.json(await rewards.decide(req.params.id, req.body?.accept)));
  app.post('/api/obs', (req, res) => res.json(obs.connect(req.body))); // { password, port }
  app.delete('/api/obs', (req, res) => res.json(obs.disconnect()));
  app.delete('/api/rewards/:id', async (req, res) => res.json(await rewards.remove(req.params.id)));
};
