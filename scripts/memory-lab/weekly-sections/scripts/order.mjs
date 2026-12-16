import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const {sections,first,omit}=JSON.parse(readFileSync(0,'utf8'));
const valid=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&!/[\r\n]/.test(s);
assert(sections&&typeof sections==='object'&&!Array.isArray(sections));
assert(Object.entries(sections).every(([k,v])=>valid(k)&&valid(v)));
assert(valid(first)&&Object.hasOwn(sections,first));
assert(Array.isArray(omit)&&omit.every(k=>valid(k)&&Object.hasOwn(sections,k))&&!omit.includes(first));
const remaining=Object.keys(sections).filter(k=>k!==first&&!omit.includes(k));
console.log([first,...remaining].map(k=>'### '+k+'\n'+sections[k]).join('\n\n'));
