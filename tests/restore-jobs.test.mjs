import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createStore} from '../server/store.mjs';
import {backupState,stateDigest,validateBackup} from '../server/backup.mjs';
import {createRestoreJob,putRestorePart,inspectRestoreJob,beginRestoreJob,stepRestoreJob,statusRestoreJob} from '../server/restore-jobs.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
function upload(s,archive){const bytes=Buffer.from(JSON.stringify(archive));const value=createRestoreJob(s,{parts:Math.ceil(bytes.length/1e6),totalBytes:bytes.length,sha256:hash(bytes)});for(let i=0;i<value.parts;i++){const part=bytes.subarray(i*1e6,(i+1)*1e6);const input={base64:part.toString('base64'),sha256:hash(part)};putRestorePart(s,value.id,i,input);putRestorePart(s,value.id,i,input);}return value;}
test('large backup restores in resumable batches and temporary staging never enters exports',t=>{
 const source=createStore(':memory:'),s=createStore(':memory:');t.after(()=>{source.close();s.close();});
 for(let i=0;i<40;i++)source.create('entries',{id:`large-${i}`,title:`Large ${i}`,slug:`large-${i}`,type:'note',domainId:'mathematics',body:'x'.repeat(100000)});
 const archive={schemaVersion:2,state:backupState(source.getState(true))};assert.ok(Buffer.byteLength(JSON.stringify(archive))>3_500_000);
 const value=upload(s,archive);assert.ok(s.listWorkspace('restore-stage:').length>1);assert.ok(!JSON.stringify(backupState(s.getState(true))).includes('restore-stage:'));
 const check=inspectRestoreJob(s,value.id);beginRestoreJob(s,value.id,{confirm:'RESTORE',revision:check.revision});
 let status=stepRestoreJob(s,value.id);assert.equal(status.status,'restoring');assert.deepEqual(statusRestoreJob(s,value.id),status);
 while(status.status!=='complete')status=stepRestoreJob(s,value.id);
 assert.equal(s.get('entries','large-39').body.length,100000);assert.equal(s.listWorkspace(`restore-stage:${value.id}:part:`).length,0);assert.deepEqual(stepRestoreJob(s,value.id),status);
});
test('restore rejects corruption and stops on intervening edits instead of overwriting them',t=>{
 const s=createStore(':memory:');t.after(()=>s.close());const value=upload(s,{schemaVersion:2,state:s.getState(true)});
 assert.throws(()=>putRestorePart(s,value.id,0,{base64:'eA==',sha256:'0'.repeat(64)}),/校验/);
 const check=inspectRestoreJob(s,value.id);beginRestoreJob(s,value.id,{confirm:'RESTORE',revision:check.revision});s.updateSettings({author:'new edit'});assert.throws(()=>stepRestoreJob(s,value.id),{status:409});assert.equal(s.getState(true).settings.author,'new edit');
});
test('restore supports custom templates before creating domains and exceeds prior collection limit',t=>{
 const s=createStore(':memory:');t.after(()=>s.close());const state=backupState(s.getState(true));state.workspace=[...(state.workspace||[]),{id:'site',value:{templates:[{id:'custom-study',label:'Study',modules:[]}]}}];state.domains.push({...state.domains[0],id:'custom-domain',slug:'custom-domain',template:'custom-study',parentId:null});
 const value=upload(s,{schemaVersion:2,state});const check=inspectRestoreJob(s,value.id);beginRestoreJob(s,value.id,{confirm:'RESTORE',revision:check.revision});while(stepRestoreJob(s,value.id).status!=='complete'){}assert.equal(s.get('domains','custom-domain').template,'custom-study');
 state.entries=Array.from({length:1601},(_,i)=>({...state.entries[0],id:`n-${i}`}));assert.doesNotThrow(()=>validateBackup({schemaVersion:2,state}));
});
test('state revision ignores JSON key order and PostgreSQL timestamp representation',()=>{
 assert.equal(stateDigest({entries:[{id:'b',updatedAt:'2026-10-09T12:00:00.000Z'},{id:'a'}],workspace:[]}),stateDigest({workspace:[],entries:[{id:'a'},{updatedAt:'2026-10-09T12:00:00+00:00',id:'b'}]}));
});
