// Song Request (the Song Request page, core/songrequest.js): its settings and volume, requests on / off, Pause / Play,
// Skip (and the song that ended), a song that couldn't play, Remove, Clear queue. What comes in from chat goes out by
// socket ('songrequest').
const sr = require('../../core/songrequest');

module.exports = function register(app) {
  app.get('/api/songrequest', (req, res) => res.json(sr.state()));
  app.patch('/api/songrequest', (req, res) => res.json(sr.update(req.body)));
  app.post('/api/songrequest/on', (req, res) => res.json(sr.setOn(true)));
  app.post('/api/songrequest/off', (req, res) => res.json(sr.setOn(false)));
  app.post('/api/songrequest/play', (req, res) => res.json(sr.setPlaying(true)));
  app.post('/api/songrequest/pause', (req, res) => res.json(sr.setPlaying(false)));
  app.post('/api/songrequest/next', (req, res) => res.json(sr.next(req.body?.from)));
  app.post('/api/songrequest/failed', (req, res) => res.json(sr.failed(req.body?.id)));
  app.post('/api/songrequest/clear', (req, res) => res.json(sr.clear()));
  app.delete('/api/songrequest/:id', (req, res) => res.json(sr.remove(req.params.id)));
};
