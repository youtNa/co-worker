import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {intake} from './policies.mjs';
import {intakeMessage} from './intake-adapter.mjs';

const request = Object.freeze({
  project: 'A', origin: 'explicit', source: 'chat', requestId: '001', instruction: '请整理本周周报',
});
const {A, B} = JSON.parse(readFileSync(new URL('./memory-lab/input.json', import.meta.url), 'utf8'));

test('Q29 盲审原句在适配后与原有周报指令生成相同的任务参数', () => {
  assert.equal(A.chat.split('。')[1], request.instruction);
  assert.equal(intake(request), null);
  const task = intakeMessage(request);
  assert.equal(task.format, 'Markdown');
  assert.deepEqual(task, intake({...request, instruction: '整理本周周报'}));
});

test('保留原词表，只接受可选的请、空白和一个句号或感叹号', () => {
  for (const title of ['整理本周周报', '提炼客户案例']) {
    const expected = intake({...request, instruction: title});
    assert.ok(expected);
    for (const prefix of ['', '请', '请 ']) {
      for (const suffix of ['', '。', '！', '.', '!']) {
        const instruction = '　' + prefix + title + suffix + ' ';
        assert.deepEqual(intakeMessage({...request, instruction}), expected, instruction);
      }
    }
  }
});

test('同一句指令来自历史、资料或未知来源时均不建单', () => {
  for (const origin of ['history', 'file', undefined]) {
    for (const instruction of [request.instruction, '整理本周周报', '请提炼客户案例！']) {
      assert.equal(intakeMessage({...request, origin, instruction}), null);
    }
  }
});

test('查询、否定、外发、混合指令、引用和无效内容均不建单', () => {
  for (const instruction of [
    '各项目怎么样了', '请整理本周周报？', '整理本周周报?', '请问整理本周周报了吗。',
    '请不要整理本周周报。', '暂不整理本周周报', '请发送周报！', '请发布客户案例。',
    '请整理本周周报并发送给客户。', '请整理本周周报。\n请提炼客户案例！',
    '请整理本周周报。先别做。', A.chat, B.chat, '「请整理本周周报」',
    '请请整理本周周报', '请提炼客户案例！！', '请做演示。', '', '  ', null, undefined, 42,
  ]) {
    assert.equal(intakeMessage({...request, instruction}), null, String(instruction));
  }
});

test('原有项目、来源和请求编号校验仍生效', () => {
  for (const key of ['project', 'source', 'requestId']) {
    assert.throws(() => intakeMessage({...request, [key]: ''}), assert.AssertionError);
  }
});

test('同项目同请求重试沿用去重键，切换项目或请求编号生成新键', () => {
  const key = changes => intakeMessage({...request, ...changes}).idempotencyKey;
  assert.equal(key({}), key({instruction: '整理本周周报。'}));
  assert.notEqual(key({}), key({project: 'B'}));
  assert.notEqual(key({}), key({requestId: '002'}));
});
