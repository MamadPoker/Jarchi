// The Bot page (core/bot.js talks to TheJarchi, bot.jarchi.app): the main switch, the /mod notice, the thank-you
// messages' switches and texts, and Send a test. The bot's key stays in core/bot.js. And the streamer's own chat commands
// (core/commands.js): the list, save one (new, or its id), on / off, delete. The list also goes out by socket ('botCommands').
// Jarchi's own commands (!uptime, !title, !game, !lastlive): only their switches ('botBuiltins'), with the one for mods managing commands
// from chat (mods).
// The timed messages (core/timers.js): the same routes ('botTimers').
// The shoutouts (core/shoutouts.js): their settings, and the list's channels by name ('botShoutouts').
const bot = require('../../core/bot');
const commands = require('../../core/commands');
const timers = require('../../core/timers');
const shoutouts = require('../../core/shoutouts');

module.exports = function register(app) {
  app.get('/api/bot', async (req, res) => res.json(await bot.state()));
  app.post('/api/bot/on', async (req, res) => res.json(await bot.setOn(req.body?.on)));
  app.post('/api/bot/modded', async (req, res) => res.json(await bot.setModded()));
  app.put('/api/bot/settings', async (req, res) => res.json(await bot.save(req.body)));
  app.post('/api/bot/test', async (req, res) => res.json(await bot.test(req.body?.type)));
  app.get('/api/bot/commands', (req, res) => res.json(commands.list()));
  // -> { commands, saved: the one saved, as it's kept }
  const save = async (req, res) => {
    const saved = await commands.save(req.params.id, req.body);
    res.json({ commands: commands.list(), saved });
  };
  app.post('/api/bot/commands', save);
  app.put('/api/bot/commands/:id', save);
  app.post('/api/bot/commands/:id/on', (req, res) => res.json(commands.setOn(req.params.id, req.body?.on)));
  app.delete('/api/bot/commands/:id', (req, res) => res.json(commands.remove(req.params.id)));
  app.get('/api/bot/builtins', (req, res) => res.json(commands.builtins()));
  app.post('/api/bot/builtins/:name', (req, res) => res.json(commands.setBuiltin(req.params.name, req.body?.on)));
  app.get('/api/bot/timers', (req, res) => res.json(timers.list()));
  // -> { timers, saved: the one saved, as it's kept }
  const saveTimer = async (req, res) => {
    const saved = await timers.save(req.params.id, req.body);
    res.json({ timers: timers.list(), saved });
  };
  app.post('/api/bot/timers', saveTimer);
  app.put('/api/bot/timers/:id', saveTimer);
  app.post('/api/bot/timers/:id/on', (req, res) => res.json(timers.setOn(req.params.id, req.body?.on)));
  app.delete('/api/bot/timers/:id', (req, res) => res.json(timers.remove(req.params.id)));
  app.get('/api/bot/shoutouts', (req, res) => res.json(shoutouts.state()));
  app.put('/api/bot/shoutouts', async (req, res) => res.json(await shoutouts.save(req.body)));
  app.post('/api/bot/shoutouts/channels', async (req, res) => res.json(await shoutouts.add(req.body?.name)));
  app.delete('/api/bot/shoutouts/channels/:name', (req, res) => res.json(shoutouts.remove(req.params.name)));
};
