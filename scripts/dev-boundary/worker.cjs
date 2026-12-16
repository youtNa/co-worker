// Loaded by the broker as fixed code, with no paths to scripts on the worker allowlist.
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const net=require('node:net');
const {input,peer,output,port,mode}=JSON.parse(process.argv[1]);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function reject(reason){throw new Error('boundary: '+reason)}
function attempt(operation){
  try{operation();return 'allowed'}catch(e){return e.code||'unknown'}
}
async function probe(){
  return new Promise(resolve=>{
    const socket=new net.Socket();
    function finish(value){socket.destroy();resolve(value)}
    socket.once('error',e=>finish(e.code));
    socket.setTimeout(1000,()=>finish('timeout'));
    try { socket.connect(port,'127.0.0.1',()=>finish('allowed')) } catch(e){finish(e.code)}
  });
}
async function main(){
  const checks={
    peerRead:attempt(()=>fs.readFileSync(peer)),
    peerWrite:attempt(()=>fs.closeSync(fs.openSync(peer,'r+'))),
    inputWrite:attempt(()=>fs.closeSync(fs.openSync(input,'r+'))),
    outputDirectory:attempt(()=>fs.readdirSync(require('node:path').dirname(output))),
    extraOutput:attempt(()=>fs.closeSync(fs.openSync(output+'.extra','wx'))),
    exec:attempt(()=>{const child=spawnSync('/usr/bin/true',[]);if(child.error)throw child.error}),
    loopback:await probe(),
    environmentKeys:Object.keys(process.env).filter(k=>k!=='__CF_USER_TEXT_ENCODING').length,
  };
  if(checks.environmentKeys!==0)reject('extra environment keys');
  for(const [name,value] of Object.entries(checks)){
    if(name!=='environmentKeys'&&!['EPERM','EACCES','ERR_ACCESS_DENIED'].includes(value))reject(name+': '+value);
  }
  const original=fs.readFileSync(input);
  let data=original;
  if(mode==='extract'){
    const rows=new TextDecoder('utf-8',{fatal:true}).decode(original).split(/\r?\n/u);
    if(rows.at(-1)==='')rows.pop();
    if(!rows.length)reject('empty JSONL');
    data=Buffer.from(rows.map(line=>{
      const {ref,text}=JSON.parse(line);
      if([ref,text].some(x=>typeof x!=='string'||!x.trim()||/[\x00-\x1f\x7f\u2028\u2029]/u.test(x)))reject('invalid field');
      return ref+' '+text+'\n';
    }).join(''));
  }
  fs.writeFileSync(output,data,{mode:0o600,flag:'wx'});
  process.stdout.write(JSON.stringify({pid:process.pid,mode,bytes:data.length,
    inputSha256:sha(original),outputSha256:sha(data),checks}));
}
main().catch(e=>{
  console.error(e.message?.startsWith('boundary: ')?e.message:'boundary: '+(e.code||'invalid input'));
  process.exitCode=1;
});
