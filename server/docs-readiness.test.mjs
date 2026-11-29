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
  assert.match(implementationStatus, /0515829931b8532e37ff8ce2946d50a8ca4baf9d/);
  assert.match(implementationStatus, /PR #10 merged/);
  assert.match(implementationStatus, /PR #11 merged/);
  assert.match(implementationStatus, /PR #12 merged/);
  assert.match(implementationStatus, /PR #13 merged/);
  assert.match(implementationStatus, /PR14 merged/);
  assert.match(implementationStatus, /52ba0d1e14512aa05bc91ed8c4dcb466db8a74b3/);
  assert.match(liaraGuide, /\/readyz=503.*schema_migrations_pending/);
  assert.match(liaraGuide, /backup list[^\n]*`\[\]`/i);
  assert.match(liaraGuide, /ledger دقیق migrationهای Production از این بررسی تأیید نشده است/);
  assert.match(liaraGuide, /فرمان `liara db restore` در CLI نصب‌شده وجود ندارد/);
  assert.match(liaraGuide, /docs\.liara\.ir\/dbaas\/restore-using-console/);
  assert.match(liaraGuide, /دیتابیس جدید مقصد/);
  assert.match(liaraGuide, /liara app list --output json` فقط App فعال `mobile-tracker`/);
  assert.match(liaraGuide, /liara db list --output json` فقط دیتابیس PostgreSQL با نام `theglobalinformationnetwork`/);
  assert.match(liaraGuide, /هیچ Liara App\/DB جداگانه‌ای برای staging تأیید نشده است/);
  assert.match(liaraGuide, /هیچ دادهٔ واقعی کارمند وارد staging نشود/);
  assert.match(liaraGuide, /mobile-tracker-staging/);
  assert.match(liaraGuide, /mobile-tracker-staging-db/);
  assert.match(liaraGuide, /۵۴۸٬۰۰۰ تومان برای ۳۰ روز/);
  assert.match(liaraGuide, /محل پردازش دقیق و امکان انتخاب یک region یکسان.*تأیید نشده است/);
  assert.match(liaraGuide, /جدول رسمی قیمت Liara/);
  assert.match(liaraGuide, /AUTH_JWT_SECRET.*مستقل/);
  assert.match(liaraGuide, /DEVICE_NOTIFICATION_APPROVED_PACKAGES.*خالی/);
  assert.match(liaraGuide, /rollback.*App/i);
  assert.match(liaraGuide, /DB مقصد جدید و جداگانه/);
  assert.match(liaraGuide, /synthetic account\/deviceها/);
  assert.match(liaraGuide, /در این مأموریت App\/DB\/bucket ایجاد نشده/);
  assert.match(dockerGuide, /all 18 migration markers/);
  assert.match(parityGuide, /all 18 migration markers/);
  assert.match(serverReadme, /exact Production migration ledger was not queried\/verified/);
  assert.match(serverReadme, /`liara db restore --help` returns “Command db:restore not found”/);
  assert.match(serverReadme, /docs\.liara\.ir\/dbaas\/restore-using-console/);
});
