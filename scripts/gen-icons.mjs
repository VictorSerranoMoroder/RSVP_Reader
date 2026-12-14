// Renders the PWA PNG icons from the same design as web/public/icons/icon.svg.
import { createCanvas } from '@napi-rs/canvas';
import fs from 'node:fs';
import path from 'node:path';

const out = path.resolve(import.meta.dirname, '../web/public/icons');
function draw(size, { maskable = false } = {}) {
  const c = createCanvas(size, size);
  const g = c.getContext('2d');
  const s = size / 512;
  const round = (x, y, w, h, r) => {
    g.beginPath();
    g.roundRect(x * s, y * s, w * s, h * s, r * s);
    g.fill();
  };
  g.fillStyle = '#1d1e21';
  if (maskable) g.fillRect(0, 0, size, size);
  else round(0, 0, 512, 512, 112);
  const k = maskable ? 0.8 : 1; // keep inside the maskable safe zone
  g.save();
  g.translate(size / 2, size / 2);
  g.scale(k, k);
  g.translate(-size / 2, -size / 2);
  g.fillStyle = '#ff7b6b';
  round(244, 96, 24, 72, 12);
  round(244, 344, 24, 72, 12);
  g.beginPath();
  g.arc(256 * s, 256 * s, 56 * s, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#d6d6d2';
  round(112, 244, 96, 24, 12);
  round(304, 244, 96, 24, 12);
  g.restore();
  return c.toBuffer('image/png');
}
fs.writeFileSync(path.join(out, 'icon-192.png'), draw(192));
fs.writeFileSync(path.join(out, 'icon-512.png'), draw(512));
fs.writeFileSync(path.join(out, 'icon-maskable-512.png'), draw(512, { maskable: true }));
fs.writeFileSync(path.join(out, 'apple-touch-icon.png'), draw(180, { maskable: true }));
console.log('icons written to', out);
