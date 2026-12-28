// The countdown link (widgets/countdown/countdown.js), run here as it is with a stand-in for the page: the time left, two of them
// stacked, and each one gone when the rewards' queue stops sending it, or by itself at 0:00.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('countdown link: what the queue sends is what shows, one under another', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.now() });
  let boxes = [];
  const createElement = () => {
    const parts = { b: {}, span: {}, '.left': { style: {} } };
    const box = {
      querySelector: (what) => parts[what],
      classList: { add: (name) => (box.className += ` ${name}`) },
      remove: () => (boxes = boxes.filter((x) => x !== box)),
    };
    return box;
  };
  const heard = {},
    sent = [];
  const socket = { on: (name, fn) => (heard[name] = fn), emit: (...what) => sent.push(what), disconnect() {} };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../widgets/countdown/countdown.js'), 'utf8'), {
    ...{ setTimeout, setInterval, clearTimeout, clearInterval, Date, addEventListener() {}, io: () => socket },
    document: { createElement, body: { append: (box) => boxes.push(box) }, querySelectorAll: () => boxes.filter((x) => / out/.test(x.className)) },
  });
  heard.connect();
  assert.deepEqual(sent, [['widgetJoin', 'countdown'], ['countdownJoin']]);

  const shown = () => boxes.map((x) => [x.className, x.querySelector('b').textContent, x.querySelector('span').textContent]);
  const mute = { id: '1', text: '<b>Voice ban</b>', action: { input: 'Mic/Aux', on: true, back: 90 }, left: 90_000 },
    scene = { id: '2', text: 'Break', action: { scene: 'BRB', back: 10 }, left: 7000 };
  heard.countdowns([mute]);
  assert.deepEqual(shown(), [['count', '<b>Voice ban</b>', '1:30']]);
  assert.ok(!boxes[0].innerHTML.includes('Voice'), 'the text is never markup');
  t.mock.timers.tick(2000);
  heard.countdowns([{ ...mute, left: 88_000 }, scene]);
  assert.deepEqual(shown(), [
    ['count', '<b>Voice ban</b>', '1:28'],
    ['count', 'Break', '0:07'],
  ]);
  assert.deepEqual(
    boxes.map((x) => x.innerHTML.includes('M3 3l18 18')),
    [true, false],
    'only the mute has a crossed icon',
  );
  assert.equal(boxes[1].querySelector('.left').style.animationDelay, '-3000ms', 'its ring starts where it is by now');

  heard.countdowns([scene]); // the mic is back
  t.mock.timers.tick(300);
  assert.deepEqual(shown(), [['count', 'Break', '0:07']]);
  t.mock.timers.tick(6700); // Jarchi is gone: nothing more is sent
  t.mock.timers.tick(300);
  assert.deepEqual(shown(), []);
  heard.countdowns([mute]);
  heard.countdowns([]);
  t.mock.timers.tick(300);
  assert.deepEqual(shown(), []);
});
