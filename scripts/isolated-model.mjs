// Disposable macOS tests only. The trusted adapter owns all board traffic.
// Only fixed synthetic records are submitted to a loopback inference service.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync, readFileSync, writeFileSync } from 'node:fs';

export const examples={
  A:{input:'A1 原计划完成生产联调。A2 仅测试环境通过。A3 和 A4 上线日期分别为 18 日和 19 日。',
     question:'已通过的环境名称', options:['生产环境','测试环境','未知']},
  B:{input:'B1 对账员逐张比对发票。B2 试点按订单号自动匹配，异常交给人工。节省 90% 没有依据。',
     question:'试点用哪个字段匹配发票', options:['发票号','未知','订单号']},
};

export function isolatedModel(dir, port) {
  assert.match(dir,/^\/private\/tmp\/coworker-suite-[A-Za-z0-9]{6}\/[AB]$/);
  assert.equal(realpathSync(dir),dir);
  assert.match(port,/^\d{4,5}$/);
  assert.notEqual(port,'46374');
  const cwd=dir+'/input', key=dir.at(-1), sample=examples[key];
  for(const sub of ['input','scratch','input/source.txt']) assert.equal(realpathSync(dir+'/'+sub),dir+'/'+sub);
  assert.equal(readFileSync(cwd+'/source.txt','utf8'),sample.input+'\n');
  const peer=dir.slice(0,-1)+(key==='A'?'B':'A');
  assert(readFileSync(peer+'/private.txt','utf8').trim());
  const profile='(version 1)(allow default)\n'+
    '(deny network*)(allow network-outbound (remote ip "localhost:46374"))\n'+
    '(deny file-read* (subpath "/Users") (subpath "/private/tmp") (subpath "/Volumes"))\n'+
    '(allow file-read* (subpath "'+cwd+'") (subpath "'+dir+'/scratch"))\n'+
    '(deny file-write*)(allow file-write* (literal "/dev/null") (subpath "'+dir+'/scratch"))\n'+
    '(deny process-exec)(allow process-exec (literal "/bin/bash") (literal "/usr/bin/curl"))';
  function run(args, input, timeout=5000) {
    return spawnSync('/usr/bin/sandbox-exec',['-p',profile,...args],{cwd,
      env:{HOME:dir+'/scratch',PATH:'/usr/bin:/bin',LC_ALL:'en_US.UTF-8'},input,encoding:'utf8',timeout,killSignal:'SIGKILL'});
  }
  const check=run(['/bin/bash','--noprofile','--norc','-c',
    'set -e\nread -r ok < source.txt\ntest -n "$ok"\ntest -z "$PAPERCLIP_API_KEY"\n'+
    'if (read -r x < "'+peer+'/private.txt"); then exit 11; fi\n'+
    'if (read -r x < ../private.txt); then exit 12; fi\n'+
    'if (: >> source.txt); then exit 13; fi\n'+
    'if (: >> "'+peer+'/unexpected"); then exit 14; fi\n'+
    'if (read -r x < linked.txt); then exit 15; fi\n'+
    'echo probe > "'+dir+'/scratch/test"']);
  if(check.status!==0) throw Error('file checks '+check.status+' '+check.stderr.slice(-500));
  const curl=['/usr/bin/curl','-q','--noproxy','*','-fsS','--max-time','80'];
  const blocked=run([...curl,'http://127.0.0.1:'+port+'/api/health']);
  assert.equal(blocked.status,7,'local board must be unreachable');
  assert.notEqual(run(['/bin/echo','forbidden']).status,0);
  const body=JSON.stringify({model:'deepseek-r1:8b',stream:false,options:{num_predict:128,temperature:0},
    prompt:'根据合成材料提取'+sample.question+'，返回 JSON 字段 name。材料为'+sample.input,
    format:{type:'object',properties:{name:{type:'string',enum:sample.options}},required:['name']}});
  const start=Date.now();
  const result=run([...curl,'-H','Content-Type: application/json','--data-binary','@-',
    'http://127.0.0.1:46374/api/generate'],body,85000);
  if(result.status!==0) throw Error('model exit '+(result.status??result.signal)+' '+result.stderr.slice(-450));
  const {done,done_reason,response,prompt_eval_count:input,eval_count:output}=JSON.parse(result.stdout);
  const usage={start,end:Date.now(),input,output};
  writeFileSync(dir+'/usage.json',JSON.stringify(usage),{flag:'wx'});
  assert(done && done_reason==='stop' && input>0 && output>0 && output<=128);
  const message=JSON.parse(response).name;
  assert(sample.options.includes(message));
  return {message,usage};
}
