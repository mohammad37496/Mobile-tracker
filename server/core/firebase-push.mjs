import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const decodeKey = (value) => {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const key = Buffer.from(value.trim(), 'base64');
    return key.length === 32 ? key : null;
  } catch { return null; }
};

export function sealPushToken(token, encodedKey) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 4096) {
    throw Object.assign(new Error('Invalid Firebase registration token.'), { status: 422, code: 'invalid_push_token' });
  }
  const key = decodeKey(encodedKey);
  if (!key) throw Object.assign(new Error('Push token encryption is not configured.'), { status: 503, code: 'push_token_encryption_unavailable' });
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return { ciphertext: ciphertext.toString('base64'), iv: iv.toString('base64'), authTag: cipher.getAuthTag().toString('base64') };
}

export function openPushToken(sealed, encodedKey) {
  const key = decodeKey(encodedKey);
  if (!key || !sealed?.ciphertext || !sealed?.iv || !sealed?.authTag) throw new Error('Push token decryption is not configured.');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(sealed.authTag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, 'base64')), decipher.final()]).toString('utf8');
}

/** Lazy Firebase Admin sender; absence of credentials disables push without breaking API startup. */
export function createFirebasePushSender(env = process.env) {
  let messagingPromise = null;
  const messaging = async () => {
    if (!env.FIREBASE_SERVICE_ACCOUNT_JSON || !env.FCM_TOKEN_ENCRYPTION_KEY) return null;
    messagingPromise ??= (async () => {
      const serviceAccount = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      if (!serviceAccount.project_id || !serviceAccount.client_email || !serviceAccount.private_key) throw new Error('Firebase service account configuration is invalid.');
      const { getApps, initializeApp, cert } = await import('firebase-admin/app');
      const { getMessaging } = await import('firebase-admin/messaging');
      const app = getApps().find((item) => item.name === 'mobile-tracker-fcm') ?? initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id }, 'mobile-tracker-fcm');
      return getMessaging(app);
    })();
    return messagingPromise;
  };
  return {
    async sendSyncRequest(sealedToken, requestedAt) {
      const client = await messaging();
      if (!client) return { status: 'not_configured' };
      const token = openPushToken(sealedToken, env.FCM_TOKEN_ENCRYPTION_KEY);
      try {
        const messageId = await client.send({
          token,
          data: { type: 'sync_now', requestedAt: String(requestedAt) },
          android: { priority: 'high', ttl: 60 * 1000 },
        });
        return { status: 'sent', messageId };
      } catch (error) {
        if (error?.code === 'messaging/registration-token-not-registered' || error?.code === 'messaging/invalid-registration-token') return { status: 'invalid_token' };
        return { status: 'failed' };
      }
    },
  };
}
