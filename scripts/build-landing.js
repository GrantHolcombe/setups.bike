// Builds index.html (project root, where Vite expects it) from landing/index.template.html: inlines the head script
// (landing/head.js) and the page CSS (landing/landing.css), puts the static landing page
// (landing/landing.html) after #root, and fills its {{key}} values from legal/site.config.json,
// the same file the legal pages use. Runs before `npm start` and `npm run build`, after
// build-legal.js (the legal pages must exist for the link check).
// Stops with an error on an unknown {{key}}, a leftover {{...}}, or a link or image that points
// at a file public/ doesn't have, so a broken landing page never reaches the live site.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');
const config = JSON.parse(read('legal', 'site.config.json'));
const publicDir = path.join(root, 'public');

const fail = (msg) => {
  console.error(`build-landing: ${msg}`);
  process.exit(1);
};

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const fragment = read('landing', 'landing.html').replace(/\{\{(\w+)\}\}/g, (match, key) => {
  if (key.startsWith('_') || !(key in config)) fail(`landing.html uses {{${key}}}, which isn't in legal/site.config.json`);
  return escape(config[key]);
});

// local links and images (href/src/srcset) must point at files in public/
for (const [, attr, url] of fragment.matchAll(/\b(href|src|srcset)="([^"]*)"/g)) {
  if (/^(https?:|mailto:|#|\/?\?)/.test(url)) continue;
  // a srcset lists several files: "/a.webp 300w, /b.webp 600w"
  const urls = attr === 'srcset' ? url.split(',').map((s) => s.trim().split(/\s+/)[0]) : [url];
  for (const u of urls) {
    const file = u.replace(/^\//, '').split(/[?#]/)[0];
    if (!fs.existsSync(path.join(publicDir, file))) fail(`landing.html ${attr}="${url}" points at public/${file}, which doesn't exist`);
  }
}

// light minification: drop comments and indentation (the readable copies are in landing/)
const css = read('landing', 'landing.css')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s*\n\s*/g, '')
  .replace(/\s*([{}:;,>])\s*/g, '$1')
  .replace(/;}/g, '}');
const headScript = read('landing', 'head.js')
  .replace(/^\s*\/\/.*$/gm, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s*\n\s*/g, '\n')
  .trim();

const template = read('landing', 'index.template.html');
for (const marker of ['/*head-script*/', '/*landing-css*/', '<!--landing-->']) {
  if (template.split(marker).length !== 2) fail(`index.template.html needs exactly one ${marker}`);
}
const html = template
  .replace('/*head-script*/', () => headScript)
  .replace('/*landing-css*/', () => css)
  .replace('<!--landing-->', () => fragment.trimEnd());

const leftover = html.match(/\{\{[^}]*\}\}/);
if (leftover) fail(`index.html still has ${leftover[0]}`);

fs.writeFileSync(path.join(root, 'index.html'), html);
console.log(`build-landing: wrote index.html (${Math.round(html.length / 1024)} KB)`);
