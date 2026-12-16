// One disposable, loopback-only instance created for the development tests.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
const lab=process.argv[2],origin='http://127.0.0.1:46381';
assert.match(lab,/^\/private\/tmp\/coworker-dev\.[a-zA-Z0-9]{8}$/);
assert.equal(fs.realpathSync(lab),lab);
const file=lab+'/session.json';
const cfg=JSON.parse(fs.readFileSync(lab+'/auth/instances/default/config.json'));
assert.equal(cfg.server.host,'127.0.0.1');
assert.equal(cfg.server.deploymentMode,'authenticated');
assert.equal(cfg.server.port,46381);
const read=file=>JSON.parse(fs.readFileSync(file));
let session=fs.existsSync(file)?read(file):{};
async function call(path,body,auth=true){
  const res=await fetch(origin+'/api'+path,{method:body?'POST':'GET',redirect:'error',
    headers:{Origin:origin,'Content-Type':'application/json',...(auth&&session.cookie?{Cookie:session.cookie}:{})},
    body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
  if(!auth)return res.status;
  assert(res.ok,'HTTP '+res.status+' at '+path.split('/')[1]);
  if(path==='/auth/sign-up/email'){
    session.cookie=res.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
    assert(session.cookie);
    fs.writeFileSync(file,JSON.stringify(session),{mode:0o600,flag:'wx'});
  }
  return res.json();
}
const health=await call('/health');
assert.equal(health.deploymentMode,'authenticated');
if(health.version)assert.equal(health.version,'2026.1207.0');
const anonymous=await call('/companies',undefined,false);
console.log('anonymous companies',anonymous);
assert([401,403].includes(anonymous));
if(!session.owner){
  let invite;
  for(let i=0;i<100&&!invite;i++){
    await new Promise(resolve=>setTimeout(resolve,200));
    invite=fs.readFileSync(lab+'/run.log','utf8').match(/Invite URL: http:\/\/127\.0\.0\.1:46381\/invite\/([a-zA-Z0-9_-]+)/)?.[1];
  }
  assert(invite,'requires fresh, disposable instance invite');
  if(!session.cookie)await call('/auth/sign-up/email',{email:'owner-'+randomBytes(6).toString('hex')+'@example.invalid',
    name:'Synthetic lab owner',password:randomBytes(32).toString('hex')});
  const result=await call('/invites/'+invite+'/accept',{requestType:'human'});
  assert(result.bootstrapAccepted);
  session.owner=result.userId;
  fs.writeFileSync(file,JSON.stringify(session));
}
const list=await call('/companies');
assert(list.length<=1);
const board=list[0]??await call('/companies',{name:'CoWorker-Dev-Test'});
assert.equal(board.name,'CoWorker-Dev-Test');
session.company=board.id;
fs.writeFileSync(file,JSON.stringify(session));
console.log('Authenticated disposable owner and workspace ready');
