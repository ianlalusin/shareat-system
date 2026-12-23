import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// deploy ships every workspace's dependencies to the server; the website is static, build-only.
test('website package.json has no dependencies', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies, undefined);
});
