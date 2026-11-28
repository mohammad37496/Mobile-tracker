import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { Readable } from 'node:stream';
import { S3ObjectStorage, sniffMimeType, storageConfiguration } from './s3-object-storage.mjs';

const baseEnv = {
  OBJECT_STORAGE_ENDPOINT: 'https://storage.example.test',
  OBJECT_STORAGE_BUCKET: 'devicecontrol-private',
  OBJECT_STORAGE_ACCESS_KEY_ID: 'test-access-key',
  OBJECT_STORAGE_SECRET_ACCESS_KEY: 'test-secret-key',
  MALWARE_SCANNER_HOST: 'clamav.internal',
};

test('storage is disabled when no external provider/scanner credentials are configured', () => {
  assert.equal(storageConfiguration({}), null);
});

test('partial storage configuration fails closed', () => {
  assert.throws(() => storageConfiguration({ OBJECT_STORAGE_ENDPOINT: baseEnv.OBJECT_STORAGE_ENDPOINT }), { code: 'storage_configuration_incomplete' });
});

test('production object storage requires HTTPS and valid ClamAV port/timeout', () => {
  assert.throws(() => storageConfiguration({ ...baseEnv, OBJECT_STORAGE_ENDPOINT: 'http://storage.example.test' }), /HTTPS/);
  assert.throws(() => storageConfiguration({ ...baseEnv, MALWARE_SCANNER_PORT: '70000' }), /PORT/);
  assert.throws(() => storageConfiguration({ ...baseEnv, MALWARE_SCANNER_TIMEOUT_MS: '100' }), /TIMEOUT/);
});

test('configured object storage has bounded file size and a strict MIME allowlist', () => {
  const config = storageConfiguration({ ...baseEnv, OBJECT_STORAGE_MAX_FILE_BYTES: '1024', FILE_UPLOAD_ALLOWED_MIME_TYPES: 'image/png,application/pdf' });
  assert.equal(config.maxBytes, 1024);
  assert.deepEqual([...config.allowedMimeTypes], ['image/png','application/pdf']);
  for (const value of ['0','-1','1.5','not-a-number','52428801']) {
    assert.throws(() => storageConfiguration({ ...baseEnv, OBJECT_STORAGE_MAX_FILE_BYTES: value }), /OBJECT_STORAGE_MAX_FILE_BYTES/);
  }
});

test('file MIME is sniffed from bytes rather than trusted from client headers', () => {
  assert.equal(sniffMimeType(Buffer.from([0xff,0xd8,0xff,0xe0])), 'image/jpeg');
  assert.equal(sniffMimeType(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])), 'image/png');
  assert.equal(sniffMimeType(Buffer.from('RIFF0000WEBP')), 'image/webp');
  assert.equal(sniffMimeType(Buffer.from('%PDF-1.7')), 'application/pdf');
  assert.equal(sniffMimeType(Buffer.from([0x00,0x01,0x02,0x03])), null);
});

test('private storage requires bucket versioning and refuses unversioned deletion', async () => {
  const config = storageConfiguration(baseEnv);
  const disabled = new S3ObjectStorage(config, { send: async () => ({ Status: 'Suspended' }) });
  await assert.rejects(disabled.requireVersioning(), { code: 'object_versioning_required' });
  const sent = [];
  const enabled = new S3ObjectStorage(config, { send: async (command) => { sent.push(command.input); return { Status: 'Enabled' }; } });
  await enabled.deleteObject({ objectKey: 'device-files/opaque', objectVersionId: 'version-1', uploadUrlExpiresAt: new Date(Date.now()-120000).toISOString() });
  assert.deepEqual(sent[0], { Bucket: config.bucket, Key: 'device-files/opaque', VersionId: 'version-1' });
  await assert.rejects(enabled.deleteObject({ objectKey: 'device-files/opaque' }), /Exact object key and version/);
});

test('bucket versioning lookup retries after a transient rejected request', async () => {
  const config = storageConfiguration(baseEnv);
  let calls = 0;
  const storage = new S3ObjectStorage(config, { send: async () => {
    calls++;
    if (calls === 1) throw new Error('temporary S3 network failure');
    return { Status: 'Enabled' };
  } });
  await assert.rejects(storage.requireVersioning(), /temporary S3 network failure/);
  assert.equal(await storage.requireVersioning(), true);
  assert.equal(calls, 2);
});

test('all object deletion entry points reject while the upload URL expiry grace is active', async () => {
  const config=storageConfiguration(baseEnv);
  const sent=[];
  const storage=new S3ObjectStorage(config,{send:async(command)=>{sent.push(command);if(command.constructor.name==='GetBucketVersioningCommand')return {Status:'Enabled'};return {IsTruncated:false,Versions:[],DeleteMarkers:[]};}});
  const activeExpiry=new Date(Date.now()-30000).toISOString();
  await assert.rejects(storage.deleteObjectKey({objectKey:'device-files/active',uploadUrlExpiresAt:activeExpiry}),{code:'upload_url_still_valid'});
  await assert.rejects(storage.deleteQuarantineObjects({objectKey:'device-files/active',uploadUrlExpiresAt:activeExpiry}),{code:'upload_url_still_valid'});
  await assert.rejects(storage.deleteObject({objectKey:'device-files/active',objectVersionId:'v1',uploadUrlExpiresAt:activeExpiry}),{code:'upload_url_still_valid'});
  assert.equal(sent.length,0);
});

test('S3 object inspection streams chunks through ClamAV while hashing and sniffing MIME', async (t) => {
  const received = [];
  const daemon = createServer((socket) => {
    let input = Buffer.alloc(0);
    let mode = 'command';
    socket.on('data', (data) => {
      input = Buffer.concat([input, data]);
      if (mode === 'command') {
        const end = input.indexOf(0);
        if (end < 0) return;
        const command = input.subarray(0, end).toString('utf8');
        input = input.subarray(end + 1);
        if (command === 'zVERSION') { socket.end('ClamAV 1.4.0\0'); return; }
        if (command !== 'zINSTREAM') { socket.end('ERROR\0'); return; }
        mode = 'stream';
      }
      while (mode === 'stream' && input.length >= 4) {
        const length = input.readUInt32BE(0);
        if (length === 0) { mode = 'done'; socket.end('stream: OK\0'); return; }
        if (input.length < 4 + length) return;
        received.push(Buffer.from(input.subarray(4, 4 + length)));
        input = input.subarray(4 + length);
      }
    });
  });
  await new Promise((resolve) => daemon.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => daemon.close(resolve)));
  const payload = Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), Buffer.alloc(256 * 1024, 7)]);
  const config = storageConfiguration({ ...baseEnv, MALWARE_SCANNER_HOST: '127.0.0.1', MALWARE_SCANNER_PORT: String(daemon.address().port) });
  const storage = new S3ObjectStorage(config, { send: async (command) => {
    if (command.constructor.name === 'GetBucketVersioningCommand') return { Status: 'Enabled' };
    if (command.constructor.name === 'HeadObjectCommand') return { VersionId: 'version-stream-1', ContentLength: payload.length };
    if (command.constructor.name === 'GetObjectCommand') return { Body: Readable.from([payload.subarray(0, 3), payload.subarray(3, 4099), payload.subarray(4099)]) };
    throw new Error('Unexpected S3 command: ' + command.constructor.name);
  } });
  const result = await storage.inspectObject({ objectKey: 'device-files/stream-test' });
  assert.equal(result.objectVersionId, 'version-stream-1');
  assert.equal(result.sizeBytes, payload.length);
  assert.equal(result.mimeType, 'image/png');
  assert.equal(result.scanStatus, 'clean');
  assert.equal(result.scannerVersion, 'ClamAV 1.4.0');
  assert.equal(result.sha256, (await import('node:crypto')).createHash('sha256').update(payload).digest('hex'));
  assert.deepEqual(Buffer.concat(received), payload);
  assert.ok(received.length >= 3, 'source chunks should be forwarded incrementally');
});

test('S3 inspection fails closed when ClamAV returns no recognized clean or infected verdict', async (t) => {
  const daemon = createServer((socket) => {
    let input = Buffer.alloc(0);
    let command = false;
    socket.on('data', (data) => {
      input = Buffer.concat([input, data]);
      if (!command) {
        const end = input.indexOf(0);
        if (end < 0) return;
        const name = input.subarray(0, end).toString();
        input = input.subarray(end + 1);
        if (name === 'zVERSION') { socket.end('ClamAV 1.4.0\0'); return; }
        command = name === 'zINSTREAM';
      }
      if (command && input.length >= 4) {
        const length = input.readUInt32BE(0);
        if (length === 0) socket.end('stream: ERROR\0');
      }
    });
  });
  await new Promise((resolve) => daemon.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => daemon.close(resolve)));
  const payload = Buffer.from('%PDF-1.7 test');
  const config = storageConfiguration({ ...baseEnv, MALWARE_SCANNER_HOST: '127.0.0.1', MALWARE_SCANNER_PORT: String(daemon.address().port) });
  const storage = new S3ObjectStorage(config, { send: async (command) => {
    if (command.constructor.name === 'GetBucketVersioningCommand') return { Status: 'Enabled' };
    if (command.constructor.name === 'HeadObjectCommand') return { VersionId: 'version-fail-closed', ContentLength: payload.length };
    if (command.constructor.name === 'GetObjectCommand') return { Body: Readable.from([payload]) };
    throw new Error('Unexpected S3 command: ' + command.constructor.name);
  } });
  await assert.rejects(storage.inspectObject({ objectKey: 'device-files/fail-closed' }), { code: 'malware_scanner_invalid_response' });
});

test('opaque file-key cleanup removes every version and delete marker for only that exact key', async () => {
  const config = storageConfiguration(baseEnv);
  const sent = [];
  const storage = new S3ObjectStorage(config, { send: async (command) => {
    sent.push(command);
    if (command.constructor.name === 'GetBucketVersioningCommand') return { Status: 'Enabled' };
    if (command.constructor.name === 'ListObjectVersionsCommand') return {
      IsTruncated: false,
      Versions: [{ Key: 'device-files/opaque-1', VersionId: 'v1' }, { Key: 'device-files/opaque-1-other', VersionId: 'other' }],
      DeleteMarkers: [{ Key: 'device-files/opaque-1', VersionId: 'delete-marker-1' }],
    };
    if (command.constructor.name === 'DeleteObjectsCommand') return { Deleted: command.input.Delete.Objects };
    throw new Error('Unexpected S3 command');
  } });
  await storage.deleteObjectKey({ objectKey: 'device-files/opaque-1', uploadUrlExpiresAt: new Date(Date.now()-120000).toISOString() });
  const deletion = sent.find((command) => command.constructor.name === 'DeleteObjectsCommand');
  assert.deepEqual(deletion.input.Delete.Objects, [
    { Key: 'device-files/opaque-1', VersionId: 'v1' },
    { Key: 'device-files/opaque-1', VersionId: 'delete-marker-1' },
  ]);
  await assert.rejects(storage.deleteObjectKey({ objectKey: 'device-files/../other' }));
});

test('version cleanup continues beyond one hundred pages until every matching version is removed', async () => {
  const config=storageConfiguration(baseEnv);
  let page=0;
  let deletions=0;
  const storage=new S3ObjectStorage(config,{send:async(command)=>{
    if(command.constructor.name==='GetBucketVersioningCommand')return {Status:'Enabled'};
    if(command.constructor.name==='ListObjectVersionsCommand'){
      page++;
      return {IsTruncated:page<102,NextKeyMarker:'page-'+page,Versions:[{Key:'device-files/many',VersionId:'version-'+page}],DeleteMarkers:[]};
    }
    if(command.constructor.name==='DeleteObjectsCommand'){deletions+=command.input.Delete.Objects.length;return {Deleted:command.input.Delete.Objects};}
    throw new Error('Unexpected S3 command: '+command.constructor.name);
  }});
  await storage.deleteObjectKey({objectKey:'device-files/many',uploadUrlExpiresAt:new Date(Date.now()-120000).toISOString()});
  assert.equal(page,102);
  assert.equal(deletions,102);
});

test('quarantine preserves the source key until its still-valid upload URL can no longer create versions', async () => {
  const config = storageConfiguration(baseEnv);
  const sent = [];
  const storage = new S3ObjectStorage(config, { send: async (command) => {
    sent.push(command);
    if (command.constructor.name === 'GetBucketVersioningCommand') return { Status: 'Enabled' };
    if (command.constructor.name === 'HeadObjectCommand') return { VersionId: 'bad-version-1' };
    if (command.constructor.name === 'CopyObjectCommand') return {};
    throw new Error('Unexpected S3 command: ' + command.constructor.name);
  } });
  await storage.quarantineObject({ objectKey: 'device-files/quarantine-test' });
  assert.ok(sent.some((command) => command.constructor.name === 'CopyObjectCommand'));
  assert.equal(sent.some((command) => command.constructor.name === 'ListObjectVersionsCommand' || command.constructor.name === 'DeleteObjectsCommand'), false);
});

test('quarantine cleanup removes every version only beneath the exact source-key quarantine prefix', async () => {
  const config = storageConfiguration(baseEnv);
  const sent=[];
  const storage=new S3ObjectStorage(config,{send:async(command)=>{
    sent.push(command);
    if(command.constructor.name==='GetBucketVersioningCommand')return {Status:'Enabled'};
    if(command.constructor.name==='ListObjectVersionsCommand')return {
      IsTruncated:false,
      Versions:[{Key:'quarantine/device-files/source/v1',VersionId:'qv1'},{Key:'quarantine/device-files/source/v2',VersionId:'qv2'},{Key:'quarantine/device-files/source-other/v1',VersionId:'other'}],
      DeleteMarkers:[{Key:'quarantine/device-files/source/v1',VersionId:'marker'}],
    };
    if(command.constructor.name==='DeleteObjectsCommand')return {Deleted:command.input.Delete.Objects};
    throw new Error('Unexpected S3 command: '+command.constructor.name);
  }});
  await storage.deleteQuarantineObjects({objectKey:'device-files/source',uploadUrlExpiresAt:new Date(Date.now()-120000).toISOString()});
  const listing=sent.find((command)=>command.constructor.name==='ListObjectVersionsCommand');
  assert.equal(listing.input.Prefix,'quarantine/device-files/source/');
  const deletion=sent.find((command)=>command.constructor.name==='DeleteObjectsCommand');
  assert.deepEqual(deletion.input.Delete.Objects,[
    {Key:'quarantine/device-files/source/v1',VersionId:'qv1'},
    {Key:'quarantine/device-files/source/v2',VersionId:'qv2'},
    {Key:'quarantine/device-files/source/v1',VersionId:'marker'},
  ]);
});
