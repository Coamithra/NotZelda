// Contact sheet helper for looking at art: node -e "require('./sheet').show(file, [[name,buf]...], scale)"
const { Buf, rgb, writePng } = require("./lib");
exports.show = (file, items, S = 4, cols = 12, bg = "#7f9a6a") => {
  const cw = Math.max(...items.map(i => i[1].w)) + 4, ch = Math.max(...items.map(i => i[1].h)) + 4, rows = Math.ceil(items.length / cols);
  const o = new Buf(cw * cols * S, ch * rows * S), b = rgb(bg), b2 = b.map(v => v * .9);
  o.each((x, y) => o.set(x, y, ((Math.floor(x / S / cw) + Math.floor(y / S / ch)) & 1) ? b : b2));
  items.forEach(([n, s], i) => { const X = (i % cols) * cw + 2, Y = Math.floor(i / cols) * ch + 2; s.each((x, y) => { const a = s.a(x, y); if (a) { const c = s.get(x, y); for (let j = 0; j < S; j++) for (let k = 0; k < S; k++) { const px = (X + x) * S + k, py = (Y + y) * S + j, u = o.get(px, py); o.set(px, py, c.map((v, q) => v * a / 255 + u[q] * (1 - a / 255))); } } }); });
  writePng(file, o);
};
