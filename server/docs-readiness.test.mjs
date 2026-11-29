import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { test } from 'node:test';

const repositoryRoot = new URL('../', import.meta.url);
const readRepositoryFile = (path) => readFile(new URL(path, repositoryRoot), 'utf8');

test('deployment documentation reflects the checked-in migrations and verified Liara gates', async () => {
  const [implementationStatus, liaraGuide, dockerGuide, parityGuide, serverReadme] = await Promise.all([
    readRepositoryFile('docs/implementation-status.md'),
    readRepositoryFile('docs/liara-deployment.md'),
    readRepositoryFile('docs/docker-deployment.md'),
    readRepositoryFile('docs/apk-reference-parity.md'),
    readRepositoryFile('server/README.md'),
  ]);
  const migrationFiles = await readdir(new URL('./db/migrations/', import.meta.url));
  const migrationNumbers = migrationFiles
    .map((name) => name.match(/^(\d{4})_.+\.sql$/)?.[1])
    .filter(Boolean)
    .sort();

  assert.equal(migrationNumbers.length, 18);
  assert.equal(migrationNumbers.at(-1), '0018');

  const deploymentDocs = [implementationStatus, liaraGuide, dockerGuide, parityGuide, serverReadme].join('\n');
  assert.doesNotMatch(deploymentDocs, /Production remains at 0013|13 migrations are recorded|all 16 migration markers|0014[–-]0016 remain pending/i);
  assert.match(implementationStatus, /2213efb3006b5d051a3957aeafe98c39834fdd31/);
  assert.match(implementationStatus, /PRs #10–#23 are merged/);
  assert.match(implementationStatus, /six source disclosure variables .* are all unset/);
  assert.match(implementationStatus, /0` allowlist rows and `0` non-empty allowlists/);
  assert.match(liaraGuide, /\/readyz=503.*schema_migrations_pending/);
  assert.match(liaraGuide, /Backup inventory برابر `\[\]`/i);
  assert.match(liaraGuide, /۱۳ migration از 0001 تا 0013 ثبت شده‌اند/);
  assert.match(liaraGuide, /0014 تا 0018 ثبت نشده‌اند/);
  assert.match(liaraGuide, /checksum/);
  assert.match(liaraGuide, /2,050,000 تومان در ماه/);
  assert.match(liaraGuide, /2,350,000 تومان در ماه/);
  assert.match(liaraGuide, /2,500 تومان به‌ازای هر GB/);
  assert.match(liaraGuide, /فرمان `liara db restore` در CLI نصب‌شده وجود ندارد/);
  assert.match(liaraGuide, /docs\.liara\.ir\/dbaas\/restore-using-console/);
  assert.match(liaraGuide, /دیتابیس جدید مقصد/);
  assert.match(liaraGuide, /SELECT version, checksum, applied_at FROM devicecontrol\.schema_migrations/);
  assert.match(liaraGuide, /liara app list --output json` فقط App فعال `mobile-tracker`/);
  assert.match(liaraGuide, /liara db list --output json` فقط دیتابیس PostgreSQL با نام `theglobalinformationnetwork`/);
  assert.match(liaraGuide, /هیچ Liara App\/DB جداگانه‌ای برای staging تأیید نشده است/);
  assert.match(liaraGuide, /هیچ دادهٔ واقعی کارمند وارد staging نشود/);
  assert.match(liaraGuide, /mobile-tracker-staging/);
  assert.match(liaraGuide, /mobile-tracker-staging-db/);
  assert.match(liaraGuide, /2,050,000 تومان در ماه/);
  assert.match(liaraGuide, /محل پردازش دقیق و امکان انتخاب یک region یکسان.*تأیید نشده است/);
  assert.match(liaraGuide, /جدول رسمی قیمت Liara/);
  assert.match(liaraGuide, /AUTH_JWT_SECRET.*مستقل/);
  assert.match(liaraGuide, /DEVICE_NOTIFICATION_APPROVED_PACKAGES.*خالی/);
  assert.match(liaraGuide, /rollback.*App/i);
  assert.match(liaraGuide, /DB مقصد جدید و جداگانه/);
  assert.match(liaraGuide, /synthetic account\/deviceها/);
  assert.match(liaraGuide, /در این مأموریت App\/DB\/bucket ایجاد نشده/);
  assert.match(dockerGuide, /same exact 18-entry version\/checksum manifest/);
  assert.match(dockerGuide, /exact ordered source migration version\/SHA-256 ledger/);
  assert.match(parityGuide, /exact ordered version\/SHA-256 ledger for all 18 migrations/);
  assert.match(serverReadme, /Production ledger query confirmed 0001–0013 applied/);
  assert.match(serverReadme, /`liara db restore --help` returns “Command db:restore not found”/);
  assert.match(serverReadme, /docs\.liara\.ir\/dbaas\/restore-using-console/);
});
