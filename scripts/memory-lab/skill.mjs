import {spawnSync} from 'node:child_process';
import {cpSync,readFileSync,appendFileSync,readdirSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {homedir} from 'node:os';

export function checkSkill({root,lab,env,hash,input,old,next,other}){
  const dir=root+'/weekly-sections';
  const validator=process.env.SKILL_VALIDATOR??homedir()+'/.codex/skills/.system/skill-creator/scripts/quick_validate.py';
  const files=['SKILL.md','scripts/order.mjs'];
  const read=f=>readFileSync(f,'utf8');
  const meta={validatorHash:hash(read(validator)),derivedFrom:'A/W1 internal layout only'};
  const call=(cmd,args,stdin)=>spawnSync(cmd,args,{cwd:root,env:{...env,PATH:process.env.PATH},encoding:'utf8',input:stdin,timeout:5000});
  const python=process.env.VALIDATOR_PYTHON??'python3';
  const version=call(python,['-I','-B','-c','import sys,yaml;print(sys.version.split()[0],yaml.__version__)']);
  assert.equal(version.status,0,'Set VALIDATOR_PYTHON to an existing Python with PyYAML. '+version.stderr);
  meta.pythonAndYaml=version.stdout.trim();
  const noSite=call(python,['-I','-B','-S',validator,dir]);
  assert.notEqual(noSite.status,0);
  assert.match(noSite.stderr,/No module named 'yaml'/);
  meta.missingDependency=noSite.stderr.trim().split('\n').at(-1);
  function validate(expected){
    const res=call(python,['-I','-B',validator,dir]);
    assert.equal(res.status,expected,res.stderr);
    return res.stdout.trim();
  }
  // Reconstruct the minimal reusable method only after the internal format check.
  assert.equal(old.body,'### 收益\n暂无源单\n\n### 风险\n物料供应偏紧');
  cpSync(lab+'/weekly-sections',dir,{recursive:true});
  const original=read(dir+'/SKILL.md');
  writeFileSync(dir+'/SKILL.md','invalid');
  meta.invalid=validate(1);
  writeFileSync(dir+'/SKILL.md',original);
  const forbidden=['七湾花圃','石墙修缮队','西侧苗圃','王班长','花房组长','北仓','24%',
    ...Object.values(input).map(p=>p.file.match(/识别字 (\w+)/)[1]),
    ...Object.values(input).flatMap(p=>Object.values(p).filter(v=>typeof v==='object').flatMap(Object.values))];
  function digest(){
    const all=readdirSync(dir,{recursive:true,withFileTypes:true});
    assert(all.every(f=>f.isFile()||f.isDirectory()));
    assert.deepEqual(all.filter(f=>f.isFile()).map(f=>f.parentPath.slice(dir.length+1)+'/'+f.name)
      .map(s=>s.replace(/^\//,'')).sort(),files);
    const contents=files.map(name=>read(dir+'/'+name));
    assert(!forbidden.some(token=>contents.some(raw=>raw.includes(token))),'private content');
    return hash(JSON.stringify(contents));
  }
  appendFileSync(dir+'/SKILL.md',input.A.file);
  assert.throws(digest,/private content/);
  meta.leakBlocked=true;
  writeFileSync(dir+'/SKILL.md',original);
  const script=dir+'/scripts/order.mjs';
  function run(payload,expected=0){
    const res=call(process.execPath,['--permission','--allow-fs-read='+script,script],JSON.stringify(payload));
    assert.equal(res.status,expected,res.stderr);
    return res.stdout.trim();
  }
  let approved;
  function apply(payload){
    assert(approved&&digest()===approved,'unverified version');
    return run(payload);
  }
  const first={sections:input.A.W2,first:'收益',omit:[]};
  assert.throws(()=>apply(first),/unverified version/);
  meta.unverifiedBlocked=true;
  meta.valid=validate(0);
  const versionHash=digest();
  const trial={sections:{x:'1',y:'2',z:'3'},first:'z',omit:['y']};
  assert.equal(run(trial),'### z\n3\n\n### x\n1');
  for(const change of [{first:'absent'},{omit:['z']},{omit:['missing']}])run({...trial,...change},1);
  meta.behavior='reorder and omit, reject unknown lead, contradictory and unknown exclusions';
  approved=versionHash;
  meta.sha256=approved;
  meta.reused=[apply(first),apply({sections:input.B.W2,first:'进度',omit:[]})];
  assert.deepEqual(meta.reused,[next.body,other.body]);
  appendFileSync(script,'\n');
  assert.throws(()=>apply(first),/unverified version/);
  meta.modifiedBlocked=true;
  return meta;
}
