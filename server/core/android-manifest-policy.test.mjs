import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const manifestUrl = new URL('../../android/app/src/main/AndroidManifest.xml', import.meta.url);

test('Android manifest requests no private-data, location, media, app-inventory or accessibility permissions', async () => {
  const manifest = await readFile(manifestUrl, 'utf8');
  const permissions = [...manifest.matchAll(/<uses-permission\s+android:name="([^"]+)"\s*\/>/g)].map((match) => match[1]);
  assert.deepEqual(permissions.sort(), ['android.permission.INTERNET', 'android.permission.RECEIVE_BOOT_COMPLETED']);
  assert.doesNotMatch(manifest, /<queries>|QUERY_ALL_PACKAGES|READ_SMS|RECEIVE_SMS|READ_CONTACTS|WRITE_CONTACTS|READ_CALL_LOG|WRITE_CALL_LOG|READ_PHONE_STATE|ACCESS_FINE_LOCATION|ACCESS_COARSE_LOCATION|ACCESS_BACKGROUND_LOCATION|CAMERA|RECORD_AUDIO|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|MANAGE_EXTERNAL_STORAGE|BIND_ACCESSIBILITY_SERVICE/);
  assert.match(manifest, /android:name="\.DeviceNotificationListenerService"[\s\S]*?android:permission="android\.permission\.BIND_NOTIFICATION_LISTENER_SERVICE"/);
});
