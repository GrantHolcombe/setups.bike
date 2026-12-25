// Build only: replaces the <script> and <link rel="stylesheet"> tags Vite puts in index.html for
// the app with landing/boot.js, inlined, which loads the same files when they're needed. Stops the
// build if Vite's tags ever change shape, so the site can't ship without its app.
import fs from 'node:fs';
import path from 'node:path';

const SCRIPT = /[ \t]*<script type="module"[^>]*\ssrc="([^"]+)"[^>]*><\/script>\n?/g;
const STYLESHEET = /[ \t]*<link rel="stylesheet"[^>]*\shref="([^"]+)"[^>]*>\n?/g;

export function landingBoot() {
  return {
    name: 'landing-boot',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const take = (pattern) => {
          const urls = [...html.matchAll(pattern)].map((m) => m[1]);
          html = html.replace(pattern, '');
          return urls;
        };
        const js = take(SCRIPT);
        const css = take(STYLESHEET);
        if (js.length !== 1 || html.includes('modulepreload') || html.split('</body>').length !== 2) {
          throw new Error(`landing-boot: expected one app script in index.html, no modulepreload and one </body>; found ${js.length} scripts`);
        }
        const boot = fs.readFileSync(path.join(import.meta.dirname, 'boot.js'), 'utf8')
          .replace(/^\s*\/\/.*$/gm, '')
          .replace(/\s\/\/ .*$/gm, '')
          .replace(/\s*\n\s*/g, '\n')
          .replace("/*app-js*/''", () => JSON.stringify(js[0]))
          .replace('/*app-css*/[]', () => JSON.stringify(css))
          .trim();
        // the comment stripping above is only regexes: make sure what ships still parses
        try { new Function(boot); } catch (err) {
          throw new Error(`landing-boot: landing/boot.js doesn't parse once its comments are stripped: ${err.message}`, { cause: err });
        }
        return html.replace('</body>', () => `  <script>${boot}</script>\n  </body>`);
      },
    },
  };
}
