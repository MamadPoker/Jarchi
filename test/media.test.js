// core/media.js: images and GIFs over 512 px are shrunk (animated ones keep their frames), smaller ones stay byte for
// byte; links are downloaded once, Giphy and Tenor pages give their GIF (their MP4 when the GIF is over 10 MB).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

process.env.JARCHI_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jarchi-media-'));
const media = require('../core/media');

const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'); // 1 x 1
const MP4 = Buffer.from('\0\0\0\x18ftypisom\0\0\0\0', 'latin1');
const frame = (color, width = 1000, height = 600) =>
  sharp({ create: { width, height, channels: 4, background: color } })
    .png()
    .toBuffer();

test('shrink: over 512 px -> 512 on the longest side, same format; animated stays animated; small ones untouched', async () => {
  let m = await sharp(await media.shrink(await frame('#f00'))).metadata();
  assert.deepEqual([m.format, m.width, m.height], ['png', 512, 307]);
  m = await sharp(
    await media.shrink(
      await sharp(await frame('#f00', 600, 2000))
        .jpeg()
        .toBuffer(),
    ),
  ).metadata();
  assert.deepEqual([m.format, m.width, m.height], ['jpeg', 154, 512]);
  for (const format of ['gif', 'webp']) {
    const anim = await sharp([await frame('#f00'), await frame('#00f'), await frame('#0f0')], { join: { animated: true } })
      .toFormat(format, { delay: [100, 200, 300], loop: 0 })
      .toBuffer();
    m = await sharp(await media.shrink(anim), { animated: true }).metadata();
    assert.deepEqual([m.format, m.width, m.pageHeight, m.pages, m.delay], [format, 512, 307, 3, [100, 200, 300]], format);
  }
  assert.equal(await media.shrink(GIF), GIF, 'a small image is never enlarged or re-encoded');
  assert.equal(await media.shrink(MP4), MP4, 'videos and sounds pass through');
  await assert.rejects(media.shrink(Buffer.from('GIF89a broken', 'latin1')), { code: 'bad_file' });
});

// The internet, for the link tests: url -> [body, headers].
const web = {};
const realFetch = global.fetch;
test.before(() => {
  global.fetch = async (url) => {
    const [body, headers] = web[String(url)] ?? [];
    if (!body) return new Response('not found', { status: 404 });
    const res = new Response(body, { headers });
    Object.defineProperty(res, 'url', { value: String(url) });
    return res;
  };
});
test.after(() => (global.fetch = realFetch));

test('links: a file, Giphy and Tenor pages, and what fails', async () => {
  web['https://example.com/media/party.gif'] = [GIF, { 'content-type': 'image/gif' }];
  assert.deepEqual(await media.download('https://example.com/media/party.gif'), { buf: GIF, name: 'party.gif' });

  // Giphy: the id at the end of the page's address -> media.giphy.com, without loading the page.
  web['https://media.giphy.com/media/JIX9t2j0ZTN9S/giphy.gif'] = [GIF];
  assert.deepEqual(await media.download('https://giphy.com/gifs/cat-funny-JIX9t2j0ZTN9S'), { buf: GIF, name: 'cat-funny-JIX9t2j0ZTN9S' });

  // Tenor: og:image (the GIF), here over 10 MB, so og:video (the MP4).
  web['https://tenor.com/view/cat-cute-gif-26060295'] = [
    '<html><head><meta class="dynamic" property="og:image" content="https://media1.tenor.com/m/abc/cat.gif">' +
      '<meta class="dynamic" property="og:video" content="https://media.tenor.com/abc/cat.mp4"></head></html>',
    { 'content-type': 'text/html; charset=utf-8' },
  ];
  web['https://media1.tenor.com/m/abc/cat.gif'] = [Buffer.alloc(11 * 1024 * 1024, 1)];
  web['https://media.tenor.com/abc/cat.mp4'] = [MP4];
  assert.deepEqual((await media.download('https://tenor.com/view/cat-cute-gif-26060295')).buf, MP4);

  web['https://example.com/page'] = ['<html><meta property="og:image" content="https://example.com/media/party.gif"></html>', { 'content-type': 'text/html' }];
  await assert.rejects(media.download('https://example.com/page'), { code: 'not_media' }, 'only Giphy and Tenor pages are read');
  web['https://example.com/notes.txt'] = ['just text', { 'content-type': 'text/plain' }];
  await assert.rejects(media.download('https://example.com/notes.txt'), { code: 'not_media' });
  web['https://example.com/huge.gif'] = [Buffer.alloc(11 * 1024 * 1024, 1)];
  await assert.rejects(media.download('https://example.com/huge.gif'), { code: 'too_large' });
  await assert.rejects(media.download('https://example.com/gone.gif'), { code: 'link_failed' });
  await assert.rejects(media.download('ftp://example.com/a.gif'), { code: 'bad_link' });
  await assert.rejects(media.download('not a link'), { code: 'bad_link' });
});

test('https links (channel points rewards): Giphy and Tenor pages too, but https all the way, also after a redirect', async () => {
  const secure = (url) => media.download(url, { https: true });
  web['https://example.com/ok.gif'] = [GIF, { 'content-type': 'text/html' }];
  assert.deepEqual(await secure('https://example.com/ok.gif'), { buf: GIF, name: 'ok.gif' }, 'by its bytes');
  assert.deepEqual((await secure('https://giphy.com/gifs/cat-funny-JIX9t2j0ZTN9S')).buf, GIF);
  assert.deepEqual((await secure('https://tenor.com/view/cat-cute-gif-26060295')).buf, MP4);
  web['http://example.com/ok.gif'] = [GIF];
  await assert.rejects(secure('http://example.com/ok.gif'), { code: 'link_https' });
  await assert.rejects(secure('http://giphy.com/gifs/cat-funny-JIX9t2j0ZTN9S'), { code: 'link_https' });
  await assert.rejects(secure('https://example.com/page'), { code: 'not_media' });
  await assert.rejects(secure('javascript:alert(1)'), { code: 'bad_link' });
  web['https://tenor.com/view/http-1'] = ['<meta property="og:image" content="http://example.com/ok.gif">', { 'content-type': 'text/html' }];
  await assert.rejects(secure('https://tenor.com/view/http-1'), { code: 'link_https' }, 'the file on the page');
  const mocked = global.fetch;
  global.fetch = async () => mocked('http://example.com/ok.gif'); // the https link sent on to http
  await assert.rejects(secure('https://example.com/moved.gif'), { code: 'link_https' });
  global.fetch = mocked;
});

test('shrinkOld: uploads from before the 512 px rule shrink once, under the same names; small and broken ones stay', async () => {
  const { DATA_DIR, UPLOADS_DIR } = require('../core/config');
  const put = (name, buf) => fs.writeFileSync(path.join(UPLOADS_DIR, name), buf);
  const read = (name) => fs.readFileSync(path.join(UPLOADS_DIR, name));
  const broken = Buffer.from('GIF89a broken', 'latin1');
  put(
    'raid-image-1.gif',
    await sharp([await frame('#f00'), await frame('#00f')], { join: { animated: true } })
      .gif({ delay: [100, 200], loop: 0 })
      .toBuffer(),
  );
  put('sub-image-2.png', await frame('#0f0', 600, 2000));
  put('follow-image-3.gif', GIF);
  put('kicks-image-4.gif', broken);
  put('sub-image-5.mp4', MP4);
  await media.shrinkOld();
  let m = await sharp(read('raid-image-1.gif'), { animated: true }).metadata();
  assert.deepEqual([m.format, m.width, m.pageHeight, m.pages, m.delay], ['gif', 512, 307, 2, [100, 200]], 'still animated');
  m = await sharp(read('sub-image-2.png')).metadata();
  assert.deepEqual([m.format, m.width, m.height], ['png', 154, 512]);
  assert.deepEqual([read('follow-image-3.gif'), read('kicks-image-4.gif'), read('sub-image-5.mp4')], [GIF, broken, MP4]);
  assert.ok(fs.existsSync(path.join(DATA_DIR, 'uploads-shrunk.txt')));
  assert.deepEqual(
    fs.readdirSync(UPLOADS_DIR).filter((f) => f.endsWith('.tmp')),
    [],
  );

  const big = await frame('#f00');
  put('sub-image-6.png', big);
  await media.shrinkOld();
  assert.deepEqual(read('sub-image-6.png'), big, 'only once');
});
