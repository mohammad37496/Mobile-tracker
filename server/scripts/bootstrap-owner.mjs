import { randomUUID } from 'node:crypto';
import { getDatabasePool } from '../db/pool.mjs';

const accountId=process.env.BOOTSTRAP_ACCOUNT_ID;
const ownerSubject=process.env.BOOTSTRAP_OWNER_SUBJECT;
const accountName=process.env.BOOTSTRAP_ACCOUNT_NAME??'Mobile Tracker';
if(!accountId||!ownerSubject||!/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(accountId)||ownerSubject.length>255){
  process.stderr.write('Set BOOTSTRAP_ACCOUNT_ID (UUID) and BOOTSTRAP_OWNER_SUBJECT (stable private owner ID) first.\n');process.exitCode=2;
}else{
  const pool=getDatabasePool();
  try{
    await pool.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2) ON CONFLICT(id) DO NOTHING',[accountId,accountName]);
    const result=await pool.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,$2,'owner') ON CONFLICT(account_id,user_id) DO NOTHING",[accountId,ownerSubject]);
    process.stdout.write(`Owner bootstrap checked; new membership rows: ${result.rowCount}. Existing rows were preserved.\n`);
  }finally{await pool.end();}
}
