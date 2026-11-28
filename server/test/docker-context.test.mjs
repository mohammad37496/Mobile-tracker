import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('Docker build context excludes Android source, local signing material and Firebase credentials', async () => {
  const patterns = (await readFile(resolve(root, '.dockerignore'), 'utf8'))
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));

  for (const pattern of [
    '.env',
    '.env.*',
    '**/.env',
    '**/.env.*',
    '**/.npmrc',
    'analysis-output',
    'reference',
    '*.apk',
    '*.aab',
    'android/',
    'gradle/',
    'web/dist/',
    'local.properties',
    'google-services.json',
    '*.jks',
    '*.keystore',
    '*.p12',
    '*.key',
    '*.crt',
    '*.cer',
    '*.pfx',
    '*.pem',
    '*.mobileprovision',
    '*.secret',
    '*.token',
    '*service-account*.json',
    'firebase-adminsdk*.json',
  ]) {
    assert.ok(patterns.includes(pattern), `Docker context must exclude ${pattern}`);
  }

  await Promise.all([
    access(resolve(root, 'server/Dockerfile')),
    access(resolve(root, 'server/package-lock.json')),
    access(resolve(root, 'web/package-lock.json')),
  ]);
});
