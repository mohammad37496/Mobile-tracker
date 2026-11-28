import { createHmac, timingSafeEqual } from 'node:crypto';
import { authenticateDeviceAccessToken } from '../core/device-credentials.mjs';

function safeEqual(a,b) { const x=Buffer.from(a),y=Buffer.from(b); return x.length===y.length&&timingSafeEqual(x,y); }
function isHttpsOrigin(value) { try { const url=new URL(value); return url.protocol==='https:'&&url.origin===value&&!url.username&&!url.password; } catch { return false; } }
export function verifyOwnerToken(token, env=process.env, now=Math.floor(Date.now()/1000)) {
  const secret=env.AUTH_JWT_SECRET;
  if(typeof secret!=='string'||secret.length<32) throw new Error('Owner authentication is not configured.');
  if(env.NODE_ENV==='production'&&(!env.AUTH_JWT_ISSUER||!env.AUTH_JWT_AUDIENCE)) throw new Error('Owner JWT issuer and audience are required in production.');
  if(env.NODE_ENV==='production'&&!isHttpsOrigin(env.WEB_ORIGIN)) throw new Error('WEB_ORIGIN must be a valid HTTPS origin in production.');
  const maxTtl=Number(env.AUTH_JWT_MAX_TTL_SECONDS??900);
  if(!Number.isSafeInteger(maxTtl)||maxTtl<60||maxTtl>3600) throw new Error('AUTH_JWT_MAX_TTL_SECONDS must be between 60 and 3600.');
  const parts=String(token??'').split('.'); if(parts.length!==3) return null;
  let header,claims; try { header=JSON.parse(Buffer.from(parts[0],'base64url')); claims=JSON.parse(Buffer.from(parts[1],'base64url')); } catch { return null; }
  if(header.alg!=='HS256'||header.typ&&header.typ!=='JWT')return null;
  const expected=createHmac('sha256',secret).update(`${parts[0]}.${parts[1]}`).digest('base64url');
  if(!safeEqual(expected,parts[2]))return null;
  if(typeof claims.sub!=='string'||!claims.sub.trim()||claims.sub.length>255||typeof claims.account_id!=='string'||!claims.account_id.trim()||
    !['owner','admin','reader'].includes(claims.role)||!Number.isFinite(claims.exp)||claims.exp<=now||
    claims.role!=='owner'&&(typeof claims.credential_version!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(claims.credential_version))||
    claims.nbf!==undefined&&(!Number.isFinite(claims.nbf)||claims.nbf>now+60)||
    claims.iat!==undefined&&(!Number.isFinite(claims.iat)||claims.iat>now+60||claims.exp-claims.iat>maxTtl)||
    env.NODE_ENV==='production'&&!Number.isFinite(claims.iat)||
    claims.auth_time!==undefined&&(!Number.isFinite(claims.auth_time)||claims.auth_time>now+60))return null;
  if(env.AUTH_JWT_ISSUER&&claims.iss!==env.AUTH_JWT_ISSUER)return null;
  if(env.AUTH_JWT_AUDIENCE&&!(claims.aud===env.AUTH_JWT_AUDIENCE||Array.isArray(claims.aud)&&claims.aud.includes(env.AUTH_JWT_AUDIENCE)))return null;
  if(env.AUTH_JWT_AUDIENCE&&Array.isArray(claims.aud)&&claims.aud.length>1&&claims.azp!==env.AUTH_JWT_AUDIENCE)return null;
  return Object.freeze({kind:'user',status:'active',userId:String(claims.sub),accountId:String(claims.account_id),role:claims.role,authTime:claims.auth_time??null,credentialVersion:claims.credential_version??null});
}
export async function authenticateRequest(request, repository, env=process.env) {
  const header=request.headers.authorization??''; const match=/^Bearer\s+(.+)$/i.exec(header);
  let cookies;
  try { cookies=Object.fromEntries(String(request.headers.cookie??'').split(';').map(v=>v.trim()).filter(Boolean).map(v=>{const i=v.indexOf('=');return i<0?[v,'']:[v.slice(0,i),decodeURIComponent(v.slice(i+1))];})); }
  catch { return null; }
  const token=match?.[1]??cookies.dc_session;
  if(!token)return null;
  if(!match&&request.method!=='GET'&&request.method!=='HEAD'){
    if(env.NODE_ENV==='production'&&(!isHttpsOrigin(env.WEB_ORIGIN)||request.headers.origin!==env.WEB_ORIGIN))return null;
    const csrf=cookies.dc_csrf; if(!csrf||!request.headers['x-csrf-token']||!safeEqual(csrf,request.headers['x-csrf-token']))return null;
  }
  if(env.WEB_ORIGIN&&request.headers.origin&&request.headers.origin!==env.WEB_ORIGIN)return null;
  if(request.url?.startsWith('/v1/devices/me')||request.url?.startsWith('/v1/auth/device')) {
    return authenticateDeviceAccessToken(token,repository);
  }
  try {
    const principal=verifyOwnerToken(token,env);
    if(!principal)return null;
    if(typeof repository.isActiveAccountMember!=='function'||!await repository.isActiveAccountMember(principal))return null;
    return principal;
  } catch { return null; }
}
