import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrganizationMembersApi, getMemberDisplay, validateMemberInput } from './dashboard-members.mjs';

test('backend username format is 3–32 ASCII letters, digits, dot, underscore or hyphen', () => {
  assert.deepEqual(validateMemberInput({ username:'Staff-01', role:'admin', password:'a'.repeat(12) }), {
    username:'Staff-01', role:'admin', password:'a'.repeat(12),
  });
  for (const username of ['ab', 'x'.repeat(33), '_staff', 'bad name', 'نام‌کاربر']) {
    assert.throws(() => validateMemberInput({ username, role:'reader', password:'a'.repeat(12) }));
  }
  assert.throws(() => validateMemberInput({ username:'staff', role:'owner', password:'a'.repeat(12) }));
});

test('password is required for create and for updates without credentials, optional for configured role-only updates', () => {
  assert.throws(() => validateMemberInput({ username:'staff', role:'reader' }, { isCreate:true }));
  assert.throws(() => validateMemberInput({ userId:'member-1', username:'staff', role:'reader' }, { isCreate:false, credentialConfigured:false }));
  assert.deepEqual(validateMemberInput({ userId:'member-1', username:'staff', role:'reader' }, { isCreate:false, credentialConfigured:true }), {
    username:'staff', role:'reader', userId:'member-1',
  });
  assert.deepEqual(validateMemberInput({ userId:'member-1', username:'staff', role:'admin', password:'new-password-123' }, { isCreate:false, credentialConfigured:true }), {
    username:'staff', role:'admin', userId:'member-1', password:'new-password-123',
  });
  assert.throws(() => validateMemberInput({ userId:'member-1', username:'staff', role:'reader', password:'short' }, { isCreate:false, credentialConfigured:true }));
  assert.throws(() => validateMemberInput({ userId:'member-1', username:'staff', role:'reader', password:'p'.repeat(1025) }, { isCreate:false, credentialConfigured:true }));
});

test('members API uses exact GET/POST/DELETE paths and POST body fields', async () => {
  const calls = [];
  const listPayload = { items:[{ userId:'member-1', role:'admin', username:'staff', credentialConfigured:true, createdAt:'2026-11-28T00:00:00Z', updatedAt:'2026-11-28T01:00:00Z' }] };
  const api = createOrganizationMembersApi(async (...args) => { calls.push(args); return args[0] === '/owner/members' && !args[1] ? listPayload : null; });
  assert.deepEqual(await api.list(), listPayload);
  await api.save({ username:'staff-new', role:'reader', password:'correct horse battery' }, { isCreate:true });
  await api.save({ userId:'member-1', username:'staff', role:'admin' }, { isCreate:false, credentialConfigured:true });
  await api.revoke('member / one');
  assert.deepEqual(calls, [
    ['/owner/members'],
    ['/owner/members', { method:'POST', body:JSON.stringify({ username:'staff-new', role:'reader', password:'correct horse battery' }) }],
    ['/owner/members', { method:'POST', body:JSON.stringify({ username:'staff', role:'admin', userId:'member-1' }) }],
    ['/owner/members/member%20%2F%20one', { method:'DELETE' }],
  ]);
});

test('member display exposes exactly the six safe backend fields and discards credentials and hashes', () => {
  const display = getMemberDisplay({
    userId:'member-1', username:'<img src=x onerror=alert(1)>', role:'admin', credentialConfigured:true,
    createdAt:'2026-11-28T00:00:00Z', updatedAt:'2026-11-28T01:00:00Z',
    password:'private', passwordHash:'secret-hash', credentialHash:'other-secret', hash:'also-secret',
  });
  assert.deepEqual(Object.keys(display).sort(), ['createdAt','credentialConfigured','role','updatedAt','userId','username']);
  assert.equal(display.username, '<img src=x onerror=alert(1)>');
  assert.equal(display.credentialConfigured, true);
  assert.equal(JSON.stringify(display).includes('secret-hash'), false);
});
