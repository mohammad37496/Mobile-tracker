import test from 'node:test';
import assert from 'node:assert/strict';
import { publicPrivacyDisclosure } from './public-privacy-disclosure.mjs';

const configured = {
  DEVICE_PRIVACY_CONTROLLER_NAME: 'شرکت نمونه با مسئولیت محدود',
  DEVICE_PRIVACY_CONTACT: 'privacy@example.invalid / واحد منابع انسانی',
  DEVICE_DATA_PROCESSOR_NAME: 'ارائه‌دهنده میزبانی و پایگاه داده',
  DEVICE_DATA_REGION: 'منطقه ثبت‌شده در قرارداد ارائه‌دهنده',
  DEVICE_BACKUP_RETENTION: 'مدت نگهداری پشتیبان طبق قرارداد ارائه‌دهنده',
  DEVICE_AUDIT_RETENTION: 'مدت نگهداری رویدادهای امنیتی طبق سیاست سازمان',
};

test('public privacy disclosure exposes only explicit, bounded organization configuration', () => {
  const result = publicPrivacyDisclosure(configured);
  assert.equal(result.configured, true);
  assert.equal(result.controllerName, configured.DEVICE_PRIVACY_CONTROLLER_NAME);
  assert.equal(result.dataProcessorName, configured.DEVICE_DATA_PROCESSOR_NAME);
  assert.equal(result.dataRegion, configured.DEVICE_DATA_REGION);
  assert.equal(result.backupRetention, configured.DEVICE_BACKUP_RETENTION);
  assert.equal(result.auditRetention, configured.DEVICE_AUDIT_RETENTION);
});

test('missing, placeholder, control-character or overlong disclosure details fail closed', () => {
  assert.equal(publicPrivacyDisclosure({ ...configured, DEVICE_PRIVACY_CONTACT: '' }).configured, false);
  assert.equal(publicPrivacyDisclosure({ ...configured, DEVICE_DATA_REGION: 'نامشخص' }).configured, false);
  assert.equal(publicPrivacyDisclosure({ ...configured, DEVICE_BACKUP_RETENTION: 'x'.repeat(161) }).configured, false);
  assert.equal(publicPrivacyDisclosure({ ...configured, DEVICE_PRIVACY_CONTROLLER_NAME: 'شرکت\nنمونه' }).configured, false);
});
