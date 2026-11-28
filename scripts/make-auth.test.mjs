import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { ITERATIONS, SALT, passwordHash, writeAuth } from './make-auth.mjs';

test('writes a hash, never the password, and the hash is stable across runs', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eikaiwa-auth-'));
  try {
    const file = path.join(dir, 'auth.json');
    assert.equal(writeAuth(file, 'open sesame'), true);
    const text = await readFile(file, 'utf8');
    assert.ok(!text.includes('open sesame'));
    const auth = JSON.parse(text);
    assert.deepEqual(auth, { v: 1, salt: SALT, iterations: ITERATIONS, hash: passwordHash('open sesame') });
    assert.match(auth.hash, /^[0-9a-f]{64}$/);
    assert.equal(passwordHash('open sesame'), auth.hash);
    assert.notEqual(passwordHash('open sesame!'), auth.hash);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('surrounding spaces are ignored, as in the browser', () => {
  assert.equal(passwordHash('  open sesame \n'), passwordHash('open sesame'));
});

test('no password means no auth.json', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'eikaiwa-auth-'));
  try {
    const file = path.join(dir, 'auth.json');
    assert.equal(writeAuth(file, ''), false);
    assert.equal(writeAuth(file, '   '), false);
    await assert.rejects(readFile(file), { code: 'ENOENT' });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
