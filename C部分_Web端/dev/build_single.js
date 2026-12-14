/* 把 index.html + css + js + vendor 打成一个可独立分发的单文件：node dev/build_single.js
 * 输出：../C部分_Web端_单文件版.html（与原 demo 同目录，可直接双击打开） */
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const inlineCss = href => read(href).replace(/url\((['"]?)(images\/[^)'"]+)\1\)/g, (m, q, p) => {
  const f = path.join(root, path.dirname(href), p);
  return fs.existsSync(f) ? `url(data:image/png;base64,${fs.readFileSync(f).toString('base64')})` : m;
});

let html = read('index.html');
html = html.replace(/<link rel="stylesheet" href="([^"]+)">/g, (m, href) => `<style>\n${inlineCss(href)}\n</style>`);
html = html.replace(/<script src="([^"]+)"><\/script>/g, (m, src) => `<script>\n${read(src).replace(/<\/script/gi, '<\\/script')}\n</script>`);

const out = path.join(root, '..', 'C部分_Web端_单文件版.html');
fs.writeFileSync(out, html);
console.log(`已生成 ${out}（${(fs.statSync(out).size / 1024).toFixed(0)} KB）`);
