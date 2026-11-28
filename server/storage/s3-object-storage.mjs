import { createHash } from 'node:crypto';
import { createConnection } from 'node:net';
import { once } from 'node:events';
import {
  S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand,
  CopyObjectCommand, DeleteObjectCommand, DeleteObjectsCommand,
  GetBucketVersioningCommand, ListObjectVersionsCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const DEFAULT_ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/plain']);
const UPLOAD_URL_GRACE_MS = 60_000;

function requireExpiredUploadUrl(uploadUrlExpiresAt) {
  const expiresAt = Date.parse(uploadUrlExpiresAt ?? '');
  if (!Number.isFinite(expiresAt)) throw new Error('Upload URL expiry is required for object deletion.');
  if (expiresAt + UPLOAD_URL_GRACE_MS > Date.now()) {
    throw Object.assign(new Error('Upload URL remains valid during the deletion grace period.'), { code: 'upload_url_still_valid' });
  }
}

export function sniffMimeType(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return null;
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return 'image/png';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buffer.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf';
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    if (!buffer.includes(0)) return 'text/plain';
  } catch {}
  return null;
}

export function storageConfiguration(env = process.env) {
  const required = ['OBJECT_STORAGE_ENDPOINT','OBJECT_STORAGE_BUCKET','OBJECT_STORAGE_ACCESS_KEY_ID','OBJECT_STORAGE_SECRET_ACCESS_KEY','MALWARE_SCANNER_HOST'];
  const present = required.filter((key) => typeof env[key] === 'string' && env[key].trim());
  if (present.length === 0) return null;
  if (present.length !== required.length) throw Object.assign(new Error('Object storage and malware scanner configuration is incomplete.'), { code: 'storage_configuration_incomplete' });
  let endpoint;
  try { endpoint = new URL(env.OBJECT_STORAGE_ENDPOINT); } catch { throw new Error('OBJECT_STORAGE_ENDPOINT must be a valid HTTPS URL.'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw new Error('OBJECT_STORAGE_ENDPOINT must be HTTPS without embedded credentials or query parameters.');
  const scannerPort = Number(env.MALWARE_SCANNER_PORT || 3310);
  if (!Number.isInteger(scannerPort) || scannerPort < 1 || scannerPort > 65535) throw new Error('MALWARE_SCANNER_PORT is invalid.');
  const scannerTimeoutMs = Number(env.MALWARE_SCANNER_TIMEOUT_MS || 30000);
  if (!Number.isInteger(scannerTimeoutMs) || scannerTimeoutMs < 1000 || scannerTimeoutMs > 120000) throw new Error('MALWARE_SCANNER_TIMEOUT_MS is invalid.');
  const maxBytesValue = typeof env.OBJECT_STORAGE_MAX_FILE_BYTES === 'string' && env.OBJECT_STORAGE_MAX_FILE_BYTES.trim()
    ? Number(env.OBJECT_STORAGE_MAX_FILE_BYTES) : MAX_FILE_BYTES;
  if (!Number.isSafeInteger(maxBytesValue) || maxBytesValue < 1 || maxBytesValue > MAX_FILE_BYTES) {
    throw new Error('OBJECT_STORAGE_MAX_FILE_BYTES must be an integer between 1 and 52428800.');
  }
  return {
    endpoint: endpoint.toString().replace(/\/$/, ''),
    origin: endpoint.origin,
    bucket: env.OBJECT_STORAGE_BUCKET.trim(),
    region: env.OBJECT_STORAGE_REGION?.trim() || 'us-east-1',
    accessKeyId: env.OBJECT_STORAGE_ACCESS_KEY_ID,
    secretAccessKey: env.OBJECT_STORAGE_SECRET_ACCESS_KEY,
    scannerHost: env.MALWARE_SCANNER_HOST.trim(),
    scannerPort,
    scannerTimeoutMs,
    quarantinePrefix: (env.OBJECT_STORAGE_QUARANTINE_PREFIX || 'quarantine').replace(/^\/+|\/+$/g, ''),
    maxBytes: maxBytesValue,
    allowedMimeTypes: new Set((env.FILE_UPLOAD_ALLOWED_MIME_TYPES || [...DEFAULT_ALLOWED_MIME].join(',')).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean)),
  };
}

function clamdCommand(host, port, timeoutMs, parts) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    const chunks = [];
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(Object.assign(new Error('Malware scanner timed out.'), { code: 'malware_scanner_timeout' })));
    socket.on('error', () => finish(Object.assign(new Error('Malware scanner is unavailable.'), { code: 'malware_scanner_unavailable' })));
    socket.on('data', (data) => {
      chunks.push(data);
      const response = Buffer.concat(chunks);
      if (response.includes(0)) finish(null, response.toString('utf8').replace(/\0.*$/s, '').trim());
    });
    socket.on('connect', () => { for (const part of parts) socket.write(part); });
  });
}

function createMimeInspector() {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let prefix = Buffer.alloc(0);
  let validText = true;
  let hasNull = false;
  return {
    update(chunk) {
      if (prefix.length < 12) prefix = Buffer.concat([prefix, chunk.subarray(0, 12 - prefix.length)]);
      if (chunk.includes(0)) hasNull = true;
      if (validText) {
        try { decoder.decode(chunk, { stream: true }); } catch { validText = false; }
      }
    },
    finish() {
      if (prefix.length >= 3 && prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff) return 'image/jpeg';
      if (prefix.length >= 8 && prefix.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return 'image/png';
      if (prefix.length >= 12 && prefix.toString('ascii', 0, 4) === 'RIFF' && prefix.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
      if (prefix.toString('ascii', 0, 5) === '%PDF-') return 'application/pdf';
      if (prefix.length < 4 || hasNull || !validText) return null;
      try { decoder.decode(); return 'text/plain'; } catch { return null; }
    },
  };
}

async function writeWithBackpressure(socket, chunk) {
  if (!socket.write(chunk)) await once(socket, 'drain');
}

async function scanStreamWithClamAv(body, config) {
  let version;
  try { version = await clamdCommand(config.scannerHost, config.scannerPort, config.scannerTimeoutMs, [Buffer.from('zVERSION\0')]); }
  catch (error) { body.destroy?.(); throw error; }
  if (!version.startsWith('ClamAV ')) {
    body.destroy?.();
    throw Object.assign(new Error('Malware scanner version could not be verified.'), { code: 'malware_scanner_invalid_response' });
  }

  const socket = createConnection({ host: config.scannerHost, port: config.scannerPort });
  socket.setTimeout(config.scannerTimeoutMs, () => socket.destroy(Object.assign(new Error('Malware scanner timed out.'), { code: 'malware_scanner_timeout' })));
  try {
    await new Promise((resolve, reject) => {
      const onError = (error) => { socket.removeListener('connect', onConnect); reject(Object.assign(new Error('Malware scanner is unavailable.'), { code: 'malware_scanner_unavailable', cause: error })); };
      const onConnect = () => { socket.removeListener('error', onError); resolve(); };
      socket.once('error', onError);
      socket.once('connect', onConnect);
    });

    let response = '';
    let responseSettled = false;
    let resolveResponse;
    let rejectResponse;
    const responsePromise = new Promise((resolve, reject) => { resolveResponse = resolve; rejectResponse = reject; });
    responsePromise.catch(() => {});
    const failResponse = (error) => { if (!responseSettled) { responseSettled = true; rejectResponse(error); } };
    socket.on('error', (error) => failResponse(Object.assign(new Error('Malware scanner is unavailable.'), { code: 'malware_scanner_unavailable', cause: error })));
    socket.on('close', () => failResponse(Object.assign(new Error('Malware scanner closed before returning a verdict.'), { code: 'malware_scanner_invalid_response' })));
    socket.on('data', (data) => {
      if (responseSettled) return;
      response += data.toString('utf8');
      if (Buffer.byteLength(response) > 4096) return failResponse(Object.assign(new Error('Malware scanner response is too large.'), { code: 'malware_scanner_invalid_response' }));
      if (response.includes('\0')) { responseSettled = true; resolveResponse(response.slice(0, response.indexOf('\0')).trim()); }
    });

    await writeWithBackpressure(socket, Buffer.from('zINSTREAM\0'));
    const hash = createHash('sha256');
    const mime = createMimeInspector();
    let sizeBytes = 0;
    for await (const rawChunk of body) {
      const chunk = Buffer.from(rawChunk);
      if (!chunk.length) continue;
      sizeBytes += chunk.length;
      if (sizeBytes > config.maxBytes) throw Object.assign(new Error('Stored object exceeds the configured size limit.'), { code: 'stored_object_too_large' });
      hash.update(chunk);
      mime.update(chunk);
      const frame = Buffer.allocUnsafe(4);
      frame.writeUInt32BE(chunk.length);
      await writeWithBackpressure(socket, frame);
      await writeWithBackpressure(socket, chunk);
    }
    if (sizeBytes < 1) throw Object.assign(new Error('Stored object is empty.'), { code: 'stored_object_empty' });
    socket.end(Buffer.alloc(4));
    const verdict = await responsePromise;
    if (verdict.endsWith(' OK')) return { sizeBytes, sha256: hash.digest('hex'), mimeType: mime.finish() || '', scanStatus: 'clean', scannerVersion: version };
    if (verdict.includes(' FOUND')) return { sizeBytes, sha256: hash.digest('hex'), mimeType: mime.finish() || '', scanStatus: 'infected', scannerVersion: version };
    throw Object.assign(new Error('Malware scanner did not return a clean/infected verdict.'), { code: 'malware_scanner_invalid_response' });
  } catch (error) {
    body.destroy?.();
    throw error;
  } finally {
    if (!socket.destroyed) socket.destroy();
  }
}

export class S3ObjectStorage {
  constructor(config, client = null) {
    this.config = config;
    this.client = client || new S3Client({
      endpoint: config.endpoint,
      region: config.region,
      forcePathStyle: true,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
      maxAttempts: 2,
    });
    this.versioning = null;
  }

  async requireVersioning() {
    if (!this.versioning) {
      let pending;
      pending = this.client.send(new GetBucketVersioningCommand({ Bucket: this.config.bucket }))
        .then((result) => {
        if (result.Status !== 'Enabled') throw Object.assign(new Error('Object bucket versioning must be enabled.'), { code: 'object_versioning_required' });
        return true;
        })
        .catch((error) => { if (this.versioning === pending) this.versioning = null; throw error; });
      this.versioning = pending;
    }
    return this.versioning;
  }

  async createSignedUpload({ objectKey, method, contentType, sizeBytes, sha256, expiresAt }) {
    await this.requireVersioning();
    if (method !== 'PUT' || !objectKey.startsWith('device-files/') || objectKey.includes('..')) throw new Error('Invalid upload object key.');
    const expiresIn = Math.min(600, Math.max(60, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)));
    const checksum = Buffer.from(sha256, 'hex').toString('base64');
    const command = new PutObjectCommand({
      Bucket: this.config.bucket, Key: objectKey, ContentType: contentType,
      ContentLength: sizeBytes, ChecksumSHA256: checksum,
    });
    const url = await getSignedUrl(this.client, command, { expiresIn });
    return {
      url, method: 'PUT',
      requiredHeaders: { 'content-type': contentType, 'content-length': String(sizeBytes), 'x-amz-checksum-sha256': checksum },
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    };
  }

  async inspectObject({ objectKey }) {
    await this.requireVersioning();
    const head = await this.client.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: objectKey, ChecksumMode: 'ENABLED' }));
    if (!head.VersionId || head.VersionId === 'null') throw Object.assign(new Error('Stored object has no immutable version identifier.'), { code: 'object_version_missing' });
    if (!Number.isSafeInteger(head.ContentLength) || head.ContentLength < 1 || head.ContentLength > this.config.maxBytes) {
      return { objectVersionId: head.VersionId, sizeBytes: head.ContentLength || 0, mimeType: '', sha256: '', scanStatus: 'rejected', scannerVersion: 'not_scanned', scannedAt: new Date().toISOString() };
    }
    const object = await this.client.send(new GetObjectCommand({ Bucket: this.config.bucket, Key: objectKey, VersionId: head.VersionId }));
    const scan = await scanStreamWithClamAv(object.Body, this.config);
    return {
      objectVersionId: head.VersionId, sizeBytes: scan.sizeBytes, mimeType: scan.mimeType,
      sha256: scan.sha256, scanStatus: scan.scanStatus, scannerVersion: scan.scannerVersion,
      scannedAt: new Date().toISOString(),
    };
  }

  async quarantineObject({ objectKey }) {
    await this.requireVersioning();
    const head = await this.client.send(new HeadObjectCommand({ Bucket: this.config.bucket, Key: objectKey }));
    if (!head.VersionId) throw Object.assign(new Error('Cannot quarantine an unversioned object.'), { code: 'object_version_missing' });
    const destination = this.config.quarantinePrefix + '/' + objectKey.replace(/^\/+/, '') + '/' + head.VersionId.replace(/[^A-Za-z0-9._-]/g, '_');
    await this.client.send(new CopyObjectCommand({
      Bucket: this.config.bucket, Key: destination,
      CopySource: encodeURIComponent(this.config.bucket + '/' + objectKey).replace(/%2F/gi, '/') + '?versionId=' + encodeURIComponent(head.VersionId),
      MetadataDirective: 'REPLACE', Metadata: { quarantine_reason: 'verification_failed' },
    }));
    // Keep the source key until its presigned PUT URL has expired plus grace.
    // The unconsumed upload intent remains the cleanup record; deleting here
    // would allow a still-valid URL to create an orphaned later version.
  }

  async deleteObject({ objectKey, objectVersionId, uploadUrlExpiresAt }) {
    if (!objectKey || !objectVersionId) throw new Error('Exact object key and version are required for deletion.');
    requireExpiredUploadUrl(uploadUrlExpiresAt);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: objectKey, VersionId: objectVersionId }));
  }

  async deleteObjectKey({ objectKey, uploadUrlExpiresAt }) {
    if (typeof objectKey !== 'string' || !objectKey.startsWith('device-files/') || objectKey.includes('..')) {
      throw new Error('Exact opaque device file key is required for cleanup.');
    }
    return this.deleteObjectPrefix({ prefix: objectKey, matches: (key) => key === objectKey, uploadUrlExpiresAt });
  }

  async deleteQuarantineObjects({ objectKey, uploadUrlExpiresAt }) {
    if (typeof objectKey !== 'string' || !objectKey.startsWith('device-files/') || objectKey.includes('..')) {
      throw new Error('Exact opaque device file key is required for quarantine cleanup.');
    }
    const prefix = this.config.quarantinePrefix + '/' + objectKey + '/';
    return this.deleteObjectPrefix({ prefix, matches: (key) => key.startsWith(prefix), uploadUrlExpiresAt });
  }

  async deleteObjectPrefix({ prefix, matches, uploadUrlExpiresAt }) {
    requireExpiredUploadUrl(uploadUrlExpiresAt);
    await this.requireVersioning();
    let keyMarker;
    let versionIdMarker;
    while (true) {
      const page = await this.client.send(new ListObjectVersionsCommand({
        Bucket: this.config.bucket, Prefix: prefix, KeyMarker: keyMarker,
        VersionIdMarker: versionIdMarker, MaxKeys: 1000,
      }));
      const versions = [...(page.Versions || []), ...(page.DeleteMarkers || [])]
        .filter((item) => typeof item.Key === 'string' && matches(item.Key) && item.VersionId)
        .map((item) => ({ Key: item.Key, VersionId: item.VersionId }));
      if (versions.length) {
        const deleted = await this.client.send(new DeleteObjectsCommand({
          Bucket: this.config.bucket, Delete: { Objects: versions, Quiet: true },
        }));
        if (deleted.Errors?.length) throw Object.assign(new Error('One or more object versions could not be deleted.'), { code: 'object_version_cleanup_failed' });
      }
      if (!page.IsTruncated) return;
      if (!page.NextKeyMarker && !page.NextVersionIdMarker) throw Object.assign(new Error('Object version pagination is invalid.'), { code: 'object_version_pagination_invalid' });
      if (page.NextKeyMarker === keyMarker && page.NextVersionIdMarker === versionIdMarker) throw Object.assign(new Error('Object version pagination did not advance.'), { code: 'object_version_pagination_invalid' });
      keyMarker = page.NextKeyMarker;
      versionIdMarker = page.NextVersionIdMarker;
    }
  }

  async createSignedDownload({ objectKey, objectVersionId, displayName, mimeType, expiresIn = 120 }) {
    if (!objectKey || !objectVersionId || typeof displayName !== 'string' || /[\r\n]/.test(displayName)) throw new Error('Exact object version and safe filename are required.');
    const ttl = Math.min(300, Math.max(30, Number(expiresIn) || 120));
    const filename = encodeURIComponent(displayName.replace(/[\\/\u0000-\u001f]/g, '_'));
    const command = new GetObjectCommand({
      Bucket: this.config.bucket,
      Key: objectKey,
      VersionId: objectVersionId,
      ResponseContentType: mimeType || 'application/octet-stream',
      ResponseContentDisposition: "attachment; filename*=UTF-8''" + filename,
    });
    const url = await getSignedUrl(this.client, command, { expiresIn: ttl });
    return { url, expiresAt: new Date(Date.now() + ttl * 1000).toISOString() };
  }

  async close() { this.client.destroy(); }
}

export function createObjectStorage(env = process.env) {
  const config = storageConfiguration(env);
  return config ? new S3ObjectStorage(config) : null;
}
