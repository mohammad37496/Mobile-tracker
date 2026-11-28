import test from 'node:test';
import assert from 'node:assert/strict';
import { PostgresRepository } from './postgres-repository.mjs';

test('refresh rotation locks account, device, family and credential in the same order as account deletion/revocation', async () => {
  const statements=[];
  const pool={
    async connect(){
      return {
        async query(sql){
          statements.push(sql);
          if(sql.includes('SELECT c.device_id,c.family_id,d.account_id'))return {rowCount:1,rows:[{device_id:'device-1',family_id:'family-1',account_id:'account-1'}]};
          if(sql.includes('SELECT id FROM devicecontrol.accounts'))return {rowCount:1,rows:[{id:'account-1'}]};
          if(sql.includes('SELECT id,status,account_id,credential_generation FROM devicecontrol.devices'))return {rowCount:1,rows:[{id:'device-1',status:'active',account_id:'account-1',credential_generation:3}]};
          if(sql.includes('SELECT id,status,generation FROM devicecontrol.device_credential_families'))return {rowCount:1,rows:[{id:'family-1',status:'active',generation:3}]};
          if(sql.includes('SELECT * FROM devicecontrol.device_credentials'))return {rowCount:1,rows:[{id:'credential-1',family_id:'family-1',device_id:'device-1',generation:3,refresh_expires_at:new Date(Date.now()+60000),rotated_at:null,revoked_at:null}]};
          return {rowCount:0,rows:[]};
        },
        release(){},
      };
    },
  };
  const repository=new PostgresRepository(pool);
  const result=await repository.rotateRefreshTokenAtomically({refreshTokenHash:'a'.repeat(64),next:{accessTokenHash:'b'.repeat(64),refreshTokenHash:'c'.repeat(64),accessExpiresAt:new Date(),refreshExpiresAt:new Date(Date.now()+60000)},now:new Date()});
  assert.equal(result.status,'rotated');
  const lockOrder=statements.filter((sql)=>/FOR SHARE|FOR UPDATE/.test(sql)).map((sql)=>
    sql.includes('devicecontrol.accounts')?'account':sql.includes('devicecontrol.devices')?'device':sql.includes('device_credential_families')?'family':sql.includes('device_credentials')?'credential':'other');
  assert.deepEqual(lockOrder,['account','device','family','credential']);
});
