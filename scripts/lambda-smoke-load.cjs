// Smoke check for one Lambda folder. Run it from inside the folder after `npm ci`:
//   node ../../scripts/lambda-smoke-load.cjs
// It loads index.js the way Lambda's nodejs24.x runtime does, checks it exports a `handler` function, and loads every
// dependency in package.json (with require(), or import() for ES-module ones like jose, which
// the Lambdas load with import()). Catches broken lockfiles and dependency upgrades that change a
// package's module format, without calling the handler, the database or any API.
// Used by .github/workflows/checks.yml (job "lambdas") for every folder in lambdas/.
const path = require('path');
const { spawnSync } = require('child_process');

const dir = process.cwd();
const name = path.basename(dir);
const fail = (msg, err) => {
  console.error(`${name}: ${msg}${err ? `\n  ${err.stack || err}` : ''}`);
  process.exit(1);
};
process.on('unhandledRejection', (err) => fail('a promise rejected while loading', err));

(async () => {
  let mod;
  try {
    mod = require(path.join(dir, 'index.js'));
  } catch (err) {
    fail('index.js failed to load', err);
  }
  if (typeof mod.handler !== 'function') fail('index.js has no exported handler function');

  // Each dependency in its own process, from inside the Lambda folder (so it uses the Lambda's
  // node_modules and doesn't race the import() calls index.js already started): require() first,
  // import() for ES-module-only packages.
  const deps = Object.keys(require(path.join(dir, 'package.json')).dependencies || {});
  for (const dep of deps) {
    const code = `import { createRequire } from 'node:module';
const req = createRequire(process.cwd() + '/index.js');
try { req(${JSON.stringify(dep)}); } catch { await import(${JSON.stringify(dep)}); }`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) fail(`dependency ${dep} failed to load`, r.stderr.trim());
  }
  // let any import() started at the top of index.js settle
  await new Promise((r) => setTimeout(r, 200));
  console.log(`${name}: ok (handler, ${deps.length} dependencies: ${deps.join(', ')})`);
})();
