import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const DEFAULT_N=16384, R=8, P=1, KEY_LENGTH=64;
export function hashOwnerPassword(password,{salt=randomBytes(16),N=DEFAULT_N,r=R,p=P}={}) {
  if(typeof password!=='string'||password.length<12||password.length>1024)throw new Error('Password must contain 12-1024 characters.');
  const key=scryptSync(password,salt,KEY_LENGTH,{N,r,p,maxmem:64*1024*1024});
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}
export function verifyOwnerPassword(password,encoded) {
  let valid=false, salt=Buffer.alloc(16), expected=Buffer.alloc(KEY_LENGTH), N=DEFAULT_N,r=R,p=P;
  try {
    const parts=String(encoded??'').split('$');
    if(parts.length===6&&parts[0]==='scrypt'){
      N=Number(parts[1]);r=Number(parts[2]);p=Number(parts[3]);salt=Buffer.from(parts[4],'base64url');expected=Buffer.from(parts[5],'base64url');
      valid=Number.isInteger(N)&&N>=16384&&N<=65536&&(N&(N-1))===0&&r===8&&p===1&&salt.length>=16&&salt.length<=32&&expected.length===KEY_LENGTH;
    }
  } catch { valid=false; }
  const passwordValid=typeof password==='string'&&password.length>=12&&password.length<=1024;
  const actual=scryptSync(passwordValid?password:'',salt,KEY_LENGTH,{N:valid?N:DEFAULT_N,r:R,p:P,maxmem:128*1024*1024});
  return valid&&passwordValid&&timingSafeEqual(actual,expected);
}
export function issueOwnerSession({userId,accountId,role='owner',credentialVersion,secret,issuer,audience,ttlSeconds=900,now=Math.floor(Date.now()/1000)}) {
  if(typeof secret!=='string'||secret.length<32||!issuer||!audience||!Number.isInteger(ttlSeconds)||ttlSeconds<60||ttlSeconds>3600)throw new Error('Owner login is not configured.');
  if(!['owner','admin','reader'].includes(role))throw new Error('Invalid account member role.');
  if(role!=='owner'&&(typeof credentialVersion!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(credentialVersion)))throw new Error('Member credential version is required.');
  const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const head=encode({alg:'HS256',typ:'JWT'}), body=encode({sub:userId,account_id:accountId,role,...(role==='owner'?{}:{credential_version:credentialVersion}),iat:now,exp:now+ttlSeconds,auth_time:now,iss:issuer,aud:audience});
  const signature=createHmac('sha256',secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${signature}`;
}
export function csrfToken(){return randomBytes(32).toString('base64url');}
