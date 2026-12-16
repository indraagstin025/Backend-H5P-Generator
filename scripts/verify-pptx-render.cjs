const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { unzipSync } = require('fflate');
const sharp = require('sharp');
const { renderWithPowerPoint } = require('../dist/converter/renderer.js');

(async () => {
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'h5p-render-verified-'));
  const source = path.resolve(process.argv[2] || '../File PPTX Tester/ppt game.pptx');
  const before = await fs.readFile(source);
  const count = Object.keys(unzipSync(before)).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length;
  const images = await renderWithPowerPoint(source, out);
  assert.equal(images.length, count);
  assert.equal(createHash('sha256').update(await fs.readFile(source)).digest('hex'), createHash('sha256').update(before).digest('hex'));
  const tiles = [];
  for (let index = 0; index < images.length; index++) {
    const metadata = await sharp(images[index]).metadata();
    assert.equal(metadata.width, 1920);
    tiles.push({ input: await sharp(images[index]).resize(480, 270, { fit: 'contain' }).png().toBuffer(), left: (index % 4) * 480, top: Math.floor(index / 4) * 270 });
  }
  await sharp({ create: { width: 1920, height: Math.ceil(images.length / 4) * 270, channels: 3, background: '#ddd' } }).composite(tiles).png().toFile(path.join(out, 'overview.png'));
  console.log(JSON.stringify({ count: images.length, directory: out }));
})().catch(error => { console.error(error); process.exitCode = 1; });
