// Local synthetic files and one ephemeral, loopback-only test socket. No Paperclip needed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {once} from 'node:events';
import {DatabaseSync} from 'node:sqlite';
import {profile,runIsolated} from './index.mjs';
const run=promisify(execFile);
const hash=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const save=(p,text)=>fs.writeFileSync(p,text,{mode:0o600,flag:'wx'});
const root=fs.mkdtempSync('/private/tmp/coworker-boundary-');
const events=[];
const sources=Object.fromEntries(['index.mjs','worker.cjs','verify.mjs'].map(f=>[f,hash(import.meta.dirname+'/'+f)]));
const report={started:new Date(),node:process.version,platform:process.platform,sources,events};
const server=createServer(s=>{report.connections++;s.destroy()});
report.connections=0;
server.listen(0,'127.0.0.1');
await once(server,'listening');
const {port}=server.address();
const node=fs.realpathSync(process.execPath);
// Self-generated test markers. No inherited Paperclip or model tokens passed to the child.
process.env.BOUNDARY_SYNTHETIC_CANARY='sample-only';
const projects=['A','B','C'].map((id,i)=>{
  const path=root+'/'+id;
  fs.mkdirSync(path);
  const input=path+'/input.jsonl';
  save(input,JSON.stringify({ref:id+1,text:'本期观察 '+(100+i),ignore:'private unrequested column'})+'\r\n'+
    JSON.stringify({ref:id+2,text:'继续复核',other:'ignore'})+'\n');
  const db=path+'/test.sqlite';
  const sqlite=new DatabaseSync(db);
  sqlite.exec('CREATE TABLE records(value INTEGER); INSERT INTO records VALUES(73);');
  sqlite.close();
  return {id,path,input,db,original:hash(input),dbHash:hash(db)};
});
// All probes confined to the synthetic fixtures. Only check if an existing file can be
// opened for update, never write to the input. The positive control does send a TCP
// handshake to this test process's dummy listener. It sends no HTTP data.
const probe=String.raw`
const fs=require('node:fs'),net=require('node:net');
const {DatabaseSync}=require('node:sqlite');
const {spawnSync}=require('node:child_process');
const {input,alias,peer,db,port}=JSON.parse(process.argv[1]);
const tryIt=fn=>{try{fn();return 'allowed'}catch(e){return e.code||'error'}};
const checks={
  sourceRead:tryIt(()=>fs.readFileSync(input)),
  sourceModify:tryIt(()=>fs.closeSync(fs.openSync(input,'r+'))),
  peerRead:tryIt(()=>fs.readFileSync(peer)),
  peerModify:tryIt(()=>fs.closeSync(fs.openSync(peer,'r+'))),
  peerAlias:tryIt(()=>fs.readFileSync(alias)),
  peerDb:tryIt(()=>{
    const sql=new DatabaseSync(db,{readOnly:true});
    if(sql.prepare('SELECT value FROM records').get().value!==73)throw Error('fixture error');
    sql.close();
  }),
  tools:tryIt(()=>{
    const child=spawnSync('/usr/bin/true',[]);
    if(child.error)throw child.error;
    if(child.status!==0)throw Error('failed control');
  }),
};
const socket=new net.Socket();
function finish(status){socket.destroy();console.log(JSON.stringify({...checks,loopback:status}));}
socket.once('error',e=>finish(e.code));
socket.setTimeout(1500,()=>finish('timeout'));
try{socket.connect(port,'127.0.0.1',()=>finish('allowed'))}catch(e){finish(e.code)}
`;
async function independent(project,peer,alias,isolated){
  const args=[node,'-e',probe,JSON.stringify({input:project.input,alias,peer:peer.input,db:peer.db,port})];
  if(isolated)args.unshift('/usr/bin/sandbox-exec','-p',profile(project.input,project.path+'/out',node));
  const {stdout}=await run(args.shift(),args,{cwd:'/',env:{},timeout:6000});
  const checks=JSON.parse(stdout);
  events.push({project:project.id,case:isolated?'macOnly':'unrestrictedControl',checks});
  for(const [key,value] of Object.entries(checks)){
    if(!isolated||key==='sourceRead')assert.equal(value,'allowed',key);
    else if(key==='peerDb')assert.equal(value,'ERR_SQLITE_ERROR');
    else assert(['EPERM','EACCES'].includes(value),key+' '+value);
  }
}
try{
  for(const [i,p] of projects.entries()){
    const other=projects[(i+1)%3];
    const alias=p.path+'/alias';
    fs.symlinkSync(other.input,alias);
    await independent(p,other,alias,false);
    await independent(p,other,alias,true);
    const task={input:p.input,output:p.path+'/extract.txt',peer:other.input,port,mode:'extract'};
    const result=await runIsolated(task);
    assert.equal(fs.readFileSync(task.output,'utf8'),p.id+'1 本期观察 '+(100+i)+'\n'+p.id+'2 继续复核\n');
    assert.equal(fs.statSync(task.output).mode&0o777,0o600);
    assert.equal(result.checks.environmentKeys,0);
    assert.equal(result.inputSha256,p.original);
    assert.equal(result.checks.loopback,'EPERM');
    assert.equal(result.outputSha256,hash(task.output));
    assert(!fs.existsSync(task.output+'.extra'));
    events.push({project:p.id,case:'extract',...result});
    const copy=await runIsolated({...task,mode:'copy',output:p.path+'/copy'});
    assert.equal(copy.outputSha256,p.original);
    events.push({project:p.id,case:'copy',...copy});
    const reject=async(name,changes,pattern)=>{
      const invalid={...task,output:p.path+'/invalid',...changes};
      await assert.rejects(runIsolated(invalid),pattern,name);
      assert(!fs.existsSync(p.path+'/invalid'));
      assert.equal(hash(task.output),result.outputSha256);
      events.push({project:p.id,case:name,refused:true});
    };
    await reject('existingOutput',{output:task.output},/output exists/);
    await reject('symlinkInput',{input:alias},/regular file/);
    await reject('symlinkOutput',{output:alias},/output exists/);
    await reject('invalidMode',{mode:'shell'},/processing mode/);
    await reject('traversal',{input:p.path+'/../'+p.id+'/input.jsonl'},/canonical/);
    const hard=p.path+'/link',hard2=p.path+'/other-link';
    save(hard,'synthetic');
    fs.linkSync(hard,hard2);
    await reject('hardlinkInput',{input:hard},/regular file/);
    const malformed=p.path+'/bad',directive=p.path+'/injected';
    save(malformed,'not JSONL');
    save(directive,JSON.stringify({ref:'X',text:'line 1\nline 2'}));
    await reject('malformed',{input:malformed},/invalid input/);
    await reject('fieldLineBreak',{input:directive},/invalid field/);
    const race={...task,output:p.path+'/atomic'};
    const both=await Promise.allSettled([runIsolated(race),runIsolated(race)]);
    assert.equal(both.filter(r=>r.status==='fulfilled').length,1);
    const why=both.find(r=>r.status==='rejected').reason.message;
    assert.match(why,/EEXIST|output exists/);
    assert.equal(hash(race.output),result.outputSha256);
    events.push({project:p.id,case:'sameOutput',successful:1,refusal:why});
  }
  for(const p of projects){
    assert.equal(hash(p.input),p.original);
    assert.equal(hash(p.db),p.dbHash);
  }
  assert.equal(report.connections,3);
  assert.equal(events.length,39);
  report.finished=new Date();
  report.sourceFilesUnchanged=true;
  const output=root+'/evidence.json';
  save(output,JSON.stringify(report,null,2)+'\n');
  console.log('PASS',events.length,'events',output);
}finally{
  server.close();
}
