// Generates Chaff's own icons (no external assets): app icon + tray state icons.
// Pure Node: tiny anti-aliased rasteriser + PNG encoder.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

// shapes: {kind:'circle', cx, cy, r, color} | {kind:'rrect', x, y, w, h, r, color} in unit coords (0..1)
function inside(s, x, y) {
  if (s.kind === 'circle') return (x - s.cx) ** 2 + (y - s.cy) ** 2 <= s.r * s.r;
  if (s.kind === 'ring') { const d = (x - s.cx) ** 2 + (y - s.cy) ** 2; return d <= s.r * s.r && d >= s.ri * s.ri; }
  const qx = Math.max(s.x + s.r - x, 0, x - (s.x + s.w - s.r));
  const qy = Math.max(s.y + s.r - y, 0, y - (s.y + s.h - s.r));
  return x >= s.x && x <= s.x + s.w && y >= s.y && y <= s.y + s.h && qx * qx + qy * qy <= s.r * s.r;
}
function render(size, shapes) {
  const ss = 4;
  const out = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size, y = (py + (sy + 0.5) / ss) / size;
          let cr = 0, cg = 0, cb = 0, ca = 0;
          for (const s of shapes) {
            if (!inside(s, x, y)) continue;
            const [sr, sg, sb, sa = 1] = s.color;
            cr = sr * sa + cr * (1 - sa); cg = sg * sa + cg * (1 - sa); cb = sb * sa + cb * (1 - sa);
            ca = sa + ca * (1 - sa);
          }
          r += cr; g += cg; b += cb; a += ca;
        }
      }
      const n = ss * ss, i = (py * size + px) * 4;
      const A = a / n;
      out[i] = A ? Math.round(r / n / A) : 0;
      out[i + 1] = A ? Math.round(g / n / A) : 0;
      out[i + 2] = A ? Math.round(b / n / A) : 0;
      out[i + 3] = Math.round(A * 255);
    }
  }
  return encodePng(size, size, out);
}

// Chaff mark: a scatter of foil flakes (dots) drifting from one bright point.
const flakes = [
  [0.30, 0.68, 0.085], [0.44, 0.52, 0.07], [0.57, 0.40, 0.06], [0.68, 0.30, 0.05],
  [0.76, 0.22, 0.04], [0.52, 0.66, 0.045], [0.64, 0.55, 0.04], [0.74, 0.45, 0.032],
  [0.38, 0.38, 0.035], [0.83, 0.36, 0.026],
];
const ink = [236, 240, 232];
const accent = [255, 176, 59];
function appIcon(size) {
  return render(size, [
    { kind: 'rrect', x: 0.04, y: 0.04, w: 0.92, h: 0.92, r: 0.22, color: [24, 33, 38] },
    ...flakes.map(([cx, cy, r], i) => ({ kind: 'circle', cx, cy, r, color: i === 0 ? accent : ink })),
  ]);
}
function trayIcon(size, dot) {
  const shapes = flakes.slice(0, 6).map(([cx, cy, r]) => ({ kind: 'circle', cx, cy, r: r * 1.35, color: [140, 146, 150] }));
  if (dot) shapes.push({ kind: 'circle', cx: 0.76, cy: 0.76, r: 0.22, color: dot });
  return render(size, shapes);
}

// macOS menu bar: template images, black and alpha only (the system tints them for light and dark
// menu bars), so the state is a shape instead of a colour: idle none, running a filled dot,
// working a ring, paused two bars. 16 pt, with an @2x twin.
const BLACK = [0, 0, 0];
function trayTemplate(size, state) {
  const shapes = flakes.slice(0, 6).map(([cx, cy, r]) => ({ kind: 'circle', cx, cy, r: r * 1.35, color: BLACK }));
  if (state === 'running') shapes.push({ kind: 'circle', cx: 0.78, cy: 0.78, r: 0.2, color: BLACK });
  if (state === 'working') shapes.push({ kind: 'ring', cx: 0.78, cy: 0.78, r: 0.21, ri: 0.11, color: BLACK });
  if (state === 'paused') shapes.push({ kind: 'rrect', x: 0.62, y: 0.58, w: 0.11, h: 0.38, r: 0.03, color: BLACK }, { kind: 'rrect', x: 0.84, y: 0.58, w: 0.11, h: 0.38, r: 0.03, color: BLACK });
  return render(size, shapes);
}

const dir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'icon.png'), appIcon(512));
fs.writeFileSync(path.join(dir, 'icon-256.png'), appIcon(256));
for (const [name, dot] of [['idle', null], ['running', [76, 201, 120]], ['working', [255, 176, 59]], ['paused', [230, 80, 70]]]) {
  fs.writeFileSync(path.join(dir, `tray-${name}.png`), trayIcon(32, dot));
  fs.writeFileSync(path.join(dir, `tray-${name}@2x.png`), trayIcon(64, dot));
  const t = `tray${name === 'idle' ? '' : name[0].toUpperCase() + name.slice(1)}Template`;
  fs.writeFileSync(path.join(dir, `${t}.png`), trayTemplate(16, name));
  fs.writeFileSync(path.join(dir, `${t}@2x.png`), trayTemplate(32, name));
}
console.log('icons written to', dir);
