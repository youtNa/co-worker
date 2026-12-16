// Fixed worker for local, synthetic projects. The broker supplies trusted file bindings.
// Do not call with paths, code, output directives or network destinations from user documents.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {dirname} from 'node:path';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';

const run=promisify(execFile);
const worker=readFileSync(new URL('./worker.cjs',import.meta.url),'utf8');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const limit=1024*1024;

function pathCheck(value){
  assert.equal(typeof value,'string');
  assert.match(value,/^\/private\/(?:tmp\/|var\/folders\/[^/]+\/[^/]+\/T\/).+\/.+$/u,'synthetic temp directory required');
  assert(!/[\x00-\x1f\\*"\x7f]/u.test(value),'unsupported path');
  assert(!value.split('/').slice(1).some(x=>!x||x==='.'||x==='..'),'path must be absolute and canonical');
  assert.equal(realpathSync(dirname(value)),dirname(value),'directory alias');
}
function regular(path){
  const s=lstatSync(path);
  assert(s.isFile()&&s.nlink===1&&s.size<=limit,'single-link regular file required');
  return s;
}
export function profile(input,output,node){
  const literal=s=>'(literal '+JSON.stringify(s)+')';
  return '(version 1)(allow default)(deny network*)(deny process-fork)(deny process-exec)'+
    '(allow process-exec '+literal(node)+')(deny file-read-data)(deny file-write*)'+
    '(allow file-read-data (literal "/")(literal "/dev/null")(literal "/dev/urandom")'+
    '(subpath "/usr/lib")(subpath "/System/Library")'+literal(node)+literal(input)+')'+
    '(allow file-write* '+literal(output)+')';
}

export async function runIsolated({input,output,peer,port,mode='copy'}){
  assert.equal(process.platform,'darwin','no unsandboxed fallback');
  assert(['copy','extract'].includes(mode),'unknown processing mode');
  assert(Number.isInteger(port)&&port>0&&port<=65535,'expected loopback port number');
  for(const path of [input,peer,output])pathCheck(path);
  assert.notEqual(input,peer);
  assert.notEqual(dirname(input),dirname(peer),'separate peer project required');
  const source=regular(input);
  regular(peer);
  assert.equal(lstatSync(output,{throwIfNoEntry:false}),undefined,'output exists');
  const original=sha(readFileSync(input));
  const node=realpathSync(process.execPath);
  const policy=profile(input,output,node);
  let stdout;
  try {
    ({stdout}=await run('/usr/bin/sandbox-exec',['-p',policy,node,'--permission',
      '--allow-fs-read='+input,'--allow-fs-write='+output,'--input-type=commonjs','-e',worker,
      JSON.stringify({input,output,peer,port,mode})],{
        cwd:'/',env:{},timeout:10000,killSignal:'SIGKILL',maxBuffer:8192,encoding:'utf8'
      }));
  } catch(e){
    // Do not propagate the command, env or arbitrary worker diagnostics to the board.
    const reason=/^boundary: ([A-Za-z ._:\d-]{1,120})$/m.exec(e.stderr||'');
    throw Error('boundary stopped: '+(reason?.[1]||e.signal||e.code||'unknown'));
  }
  const result=JSON.parse(stdout);
  assert.equal(result.mode,mode);
  assert.equal(result.inputSha256,original);
  assert.equal(sha(readFileSync(input)),original);
  assert.equal(regular(input).ino,source.ino);
  assert.equal(regular(output).size,result.bytes);
  assert.equal(result.outputSha256,sha(readFileSync(output)));
  if(mode==='copy')assert.equal(original,result.outputSha256);
  return result;
}
