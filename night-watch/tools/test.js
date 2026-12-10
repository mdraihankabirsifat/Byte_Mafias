'use strict';

const { spawnSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const { join, resolve } = require('node:path');

const project = resolve(__dirname, '..');
const given = ['compiler.night0.test.js', 'night0.integration.test.js'];
const edges = ['curated.integration.test.js', 'local-edge-fixtures.test.js'];
const others = readdirSync(join(project, 'test'))
  .filter(name => name.endsWith('.test.js') && !given.includes(name) && !edges.includes(name))
  .sort();

for (const [label, files] of [
  ['Given cases (Night 0)', given],
  ['Edge-case fixtures under night-watch', edges],
  ['Remaining unit and integration tests', others],
]) {
  if (files.length === 0) continue;
  console.log('\n' + label);
  const result = spawnSync(
    process.execPath,
    ['--test', ...process.argv.slice(2), ...files.map(name => join('test', name))],
    { cwd: project, stdio: 'inherit' },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    break;
  }
}
