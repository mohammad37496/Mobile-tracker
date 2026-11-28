import test from 'node:test';
import assert from 'node:assert/strict';
import { hashOwnerPassword,verifyOwnerPassword,issueOwnerSession } from './owner-password-auth.mjs';
import { verifyOwnerToken } from './auth.mjs';

test('scrypt owner password hashes are salted, bounded and verified without plaintext storage',()=>{
  const password='correct horse battery staple';
  const first=hashOwnerPassword(password),second=hashOwnerPassword(password);
  assert.notEqual(first,second);
  assert.match(first,/^scrypt\$16384\$8\$1\$/);
  assert.equal(verifyOwnerPassword(password,first),true);
  assert.equal(verifyOwnerPassword('incorrect password',first),false);
  assert.equal(verifyOwnerPassword(password.slice(0,11),first),false);
  assert.equal(verifyOwnerPassword(password+'x',first),false);
  assert.equal(verifyOwnerPassword(password,'invalid-hash'),false);
  assert.equal(first.includes(password),false);
});

test('password login issues a short-lived owner JWT accepted by existing verifier',()=>{
  const secret='test-owner-jwt-secret-with-at-least-thirty-two-characters';
  const token=issueOwnerSession({userId:'owner-1',accountId:'account-1',secret,issuer:'issuer',audience:'api',ttlSeconds:600,now:2_000_000_000});
  const principal=verifyOwnerToken(token,{AUTH_JWT_SECRET:secret,AUTH_JWT_ISSUER:'issuer',AUTH_JWT_AUDIENCE:'api',AUTH_JWT_MAX_TTL_SECONDS:'900'},2_000_000_001);
  assert.deepEqual({userId:principal.userId,accountId:principal.accountId,role:principal.role,authTime:principal.authTime},{userId:'owner-1',accountId:'account-1',role:'owner',authTime:2_000_000_000});
  assert.equal(verifyOwnerToken(token,{AUTH_JWT_SECRET:secret,AUTH_JWT_ISSUER:'issuer',AUTH_JWT_AUDIENCE:'api',AUTH_JWT_MAX_TTL_SECONDS:'900'},2_000_000_601),null);
});

test('member JWTs carry the credential timestamp required for password-reset invalidation',()=>{
  const secret='test-owner-jwt-secret-with-at-least-thirty-two-characters';
  const credentialVersion='2026-11-28T12:34:56.123456Z';
  const token=issueOwnerSession({userId:'member-1',accountId:'account-1',role:'admin',credentialVersion,secret,issuer:'issuer',audience:'api',ttlSeconds:600,now:2_000_000_000});
  const principal=verifyOwnerToken(token,{AUTH_JWT_SECRET:secret,AUTH_JWT_ISSUER:'issuer',AUTH_JWT_AUDIENCE:'api'},2_000_000_001);
  assert.equal(principal.credentialVersion,credentialVersion);
  assert.throws(()=>issueOwnerSession({userId:'member-1',accountId:'account-1',role:'reader',secret,issuer:'issuer',audience:'api'}),/credential version is required/);
});
