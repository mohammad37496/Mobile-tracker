import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { authenticateRequest, verifyOwnerToken } from './auth.mjs';

function token(claims,secret='test-secret-that-is-long-enough-for-hmac'){
  const enc=(v)=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const head=enc({alg:'HS256',typ:'JWT'}),body=enc(claims);
  return `${head}.${body}.${createHmac('sha256',secret).update(`${head}.${body}`).digest('base64url')}`;
}
const now=2_000_000_000;
test('owner JWT requires signature, identity, account, role and expiry',()=>{
  const env={AUTH_JWT_SECRET:'test-secret-that-is-long-enough-for-hmac'};
  const claims={sub:'user-1',account_id:'account-1',role:'owner',iat:now-10,exp:now+60};
  assert.equal(verifyOwnerToken(token(claims),env,now).userId,'user-1');
  assert.equal(verifyOwnerToken(token({...claims,role:'superadmin'}),env,now),null);
  assert.equal(verifyOwnerToken(token({...claims,exp:now-1}),env,now),null);
  assert.equal(verifyOwnerToken(`${token(claims).slice(0,-1)}x`,env,now),null);
  assert.throws(()=>verifyOwnerToken(token(claims),{AUTH_JWT_SECRET:'short'},now),/not configured/);
});
test('owner JWT validates configured issuer and audience',()=>{
  const claims={sub:'user-1',account_id:'account-1',role:'reader',credential_version:'2026-11-28T12:00:00.000000Z',exp:now+60,iss:'issuer',aud:['dashboard','api']};
  const env={AUTH_JWT_SECRET:'test-secret-that-is-long-enough-for-hmac',AUTH_JWT_ISSUER:'issuer',AUTH_JWT_AUDIENCE:'api'};
  assert.equal(verifyOwnerToken(token(claims),env,now),null);
  assert.ok(verifyOwnerToken(token({...claims,azp:'api'}),env,now));
  assert.equal(verifyOwnerToken(token({...claims,azp:'dashboard'}),env,now),null);
  assert.equal(verifyOwnerToken(token(claims),{AUTH_JWT_SECRET:'test-secret-that-is-long-enough-for-hmac',AUTH_JWT_ISSUER:'wrong'},now),null);
});
test('owner JWT enforces bounded lifetime and production issuer/audience configuration',()=>{
  const secret='test-secret-that-is-long-enough-for-hmac';
  const claims={sub:'user-1',account_id:'account-1',role:'owner',iat:now-1200,exp:now+600};
  assert.equal(verifyOwnerToken(token(claims),{AUTH_JWT_SECRET:secret},now),null);
  assert.throws(()=>verifyOwnerToken(token(claims),{AUTH_JWT_SECRET:secret,NODE_ENV:'production'},now),/issuer and audience/);
  assert.ok(verifyOwnerToken(token({...claims,iat:now-60,exp:now+300,iss:'issuer',aud:'api'}),{
    AUTH_JWT_SECRET:secret,NODE_ENV:'production',AUTH_JWT_ISSUER:'issuer',AUTH_JWT_AUDIENCE:'api',WEB_ORIGIN:'https://dashboard.example.test',
  },now));
  assert.throws(()=>verifyOwnerToken(token({...claims,iat:now-60,exp:now+300,iss:'issuer',aud:'api'}),{
    AUTH_JWT_SECRET:secret,NODE_ENV:'production',AUTH_JWT_ISSUER:'issuer',AUTH_JWT_AUDIENCE:'api',WEB_ORIGIN:'http://dashboard.example.test',
  },now),/WEB_ORIGIN/);
});
test('production cookie mutations require the exact HTTPS dashboard origin as well as CSRF',async()=>{
  const secret='test-secret-that-is-long-enough-for-hmac';
  const current=Math.floor(Date.now()/1000);
  const owner=token({sub:'owner-1',account_id:'account-1',role:'owner',iat:current-10,exp:current+60,iss:'issuer',aud:'api'},secret);
  const env={AUTH_JWT_SECRET:secret,NODE_ENV:'production',AUTH_JWT_ISSUER:'issuer',AUTH_JWT_AUDIENCE:'api',WEB_ORIGIN:'https://dashboard.example.test'};
  const repository={isActiveAccountMember:async()=>true};
  const base={url:'/v1/owner/devices',method:'POST',headers:{cookie:`dc_session=${owner}; dc_csrf=nonce`,'x-csrf-token':'nonce'}};
  assert.equal(await authenticateRequest(base,repository,env),null);
  assert.equal(await authenticateRequest({...base,headers:{...base.headers,origin:'https://attacker.example.test'}},repository,env),null);
  const principal=await authenticateRequest({...base,headers:{...base.headers,origin:env.WEB_ORIGIN}},repository,env);
  assert.equal(principal.userId,'owner-1');
});
test('browser cookie mutations require the matching CSRF cookie/header and active membership',async()=>{
  const secret='test-secret-that-is-long-enough-for-hmac';
  const owner=token({sub:'owner-1',account_id:'account-1',role:'owner',exp:now+60});
  const repository={isActiveAccountMember:async()=>true};
  const base={url:'/v1/owner/devices',method:'POST',headers:{cookie:`dc_session=${owner}; dc_csrf=nonce`}};
  assert.equal(await authenticateRequest(base,repository,{AUTH_JWT_SECRET:secret}),null);
  const principal=await authenticateRequest({...base,headers:{...base.headers,'x-csrf-token':'nonce'}},repository,{AUTH_JWT_SECRET:secret});
  assert.equal(principal.userId,'owner-1');
  assert.equal(await authenticateRequest({...base,headers:{...base.headers,'x-csrf-token':'wrong'}},repository,{AUTH_JWT_SECRET:secret}),null);
  assert.equal(await authenticateRequest({...base,headers:{...base.headers,'x-csrf-token':'nonce'}}, {isActiveAccountMember:async()=>false},{AUTH_JWT_SECRET:secret}),null);
});
