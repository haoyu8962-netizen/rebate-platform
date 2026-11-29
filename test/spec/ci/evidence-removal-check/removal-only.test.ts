import { expect, it } from 'vitest';
import { removalOnlyProblems } from '../../../../tools/guard/lib/removal-only.ts';

function block(statements: readonly string[], parameters = ''): string {
  return [
    `it('[AC-B1-02#1] checks step-up outcomes', async (${parameters}) => {`,
    ...statements.map((statement) => `  ${statement}`),
    '});',
  ].join('\n');
}

it('[AC-CT-06zzzzzzzt#7] 只改测试回调的参数表时拒绝并指出改后的参数', () => {
  const statements = ['const code = await prepare();', 'expect(code).toBe(10003);'];
  const problems = removalOnlyProblems(block(statements), block(statements, '{ task }'));
  expect(problems.join('\n')).toMatch(/\basync\s*\(\s*\{|\btask\s*\}/u);
});

it('[AC-CT-06zzzzzzzt#10] 即使断言保持原顺序，布置语句换序仍被拒绝', () => {
  const prepareSession = 'const session = await prepareSession();';
  const prepareUser = 'const user = await prepareUser();';
  const assertSession = 'expect(session.active).toBe(true);';
  const assertUser = 'expect(user.enabled).toBe(true);';
  const before = block([prepareSession, prepareUser, assertSession, assertUser]);
  const after = block([prepareUser, prepareSession, assertSession, assertUser]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\bprepare(?:Session|User)\b/u);
});

it('[AC-CT-06zzzzzzzr#11] 交换两个断言的相对次序时拒绝', () => {
  const setup = 'const { code, status } = await request();';
  const assertCode = 'expect(code).toBe(10003);';
  const assertStatus = 'assert.equal(status, 403);';
  const before = block([setup, assertCode, assertStatus]);
  const after = block([setup, assertStatus, assertCode]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\b(?:expect|assert)\b/u);
});

it('[AC-CT-06zzzzzzzr#12] 一条原语句不能给两条改后语句配对', () => {
  const setup = 'await h.prepare();';
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([setup, assertion]);
  const after = block([setup, setup, assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\bprepare\b/u);
});

it('[AC-CT-06zzzzzzzr#13] 测试回调参数表之外的调用实参改写仍被拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block(['await h.op(id, { stepUp: null });', assertion]);
  const after = block(['await h.op(id, { stepUp: token });', assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\bstepUp\b[^\n]*\btoken\b/u);
});

it('[AC-CT-06zzzzzzzt#14] 布置语句只删部分记号时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block(['await h.prepare({ stepUp: null, trace: true });', assertion]);
  const after = block(['await h.prepare({ stepUp: null });', assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\bstepUp\b\s*:\s*null\b/u);
});

it('[AC-CT-06zzzzzzzr#16] 删除一条断言并保留另一条时通过', () => {
  const setup = 'const { code, status } = await request();';
  const assertCode = 'expect(code).toBe(10003);';
  const assertStatus = 'expect(status).toBe(403);';
  const before = block([setup, assertCode, assertStatus]);
  const after = block([setup, assertStatus]);
  expect(removalOnlyProblems(before, after)).toEqual([]);
});

it('[AC-CT-06zzzzzzzr#17] 交换同一条断言里的已有实参时拒绝', () => {
  const before = block(['expect(code).toBeLessThan(limit);']);
  const after = block(['expect(limit).toBeLessThan(code);']);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(
    /\bexpect\b[^\n]*\blimit\b[^\n]*\btoBeLessThan\b[^\n]*\bcode\b/u,
  );
});

it('[AC-CT-06zzzzzzzr#18] 缩短断言实参的数字字面量时拒绝', () => {
  const before = block(['expect(response.code).toBe(10003);']);
  const after = block(['expect(response.code).toBe(1003);']);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\btoBe\b[^\n]*\b1003\b/u);
});

it('[AC-CT-06zzzzzzzt#19] 多行布置语句删掉部分记号并折回一行时拒绝', () => {
  const prepare = `await h.prepare({
    stepUp: null,
    trace: true,
  });`;
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([prepare, assertion]);
  const after = block(['await h.prepare({ stepUp: null });', assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\bstepUp\b\s*:\s*null\b/u);
});

it('[AC-CT-06zzzzzzzr#20] 交换多行断言中两个实参所在的行时拒绝', () => {
  const before = block([
    `assert.equal(
    status,
    expectedStatus,
  );`,
  ]);
  const after = block([
    `assert.equal(
    expectedStatus,
    status,
  );`,
  ]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(
    /\bassert\b[\s\S]*\bexpectedStatus\b[\s\S]*\bstatus\b/u,
  );
});

it('[AC-CT-06zzzzzzzr#21] 在回调参数表之外新增测试调用选项时拒绝', () => {
  const before = block(['expect(h.ready).toBe(true);']);
  const after = before.replace('async () =>', '{ timeout: 1 }, async () =>');
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(
    /\btimeout\b\s*:\s*1\b|checks step-up outcomes/u,
  );
});

it('[AC-CT-06zzzzzzzr#22] 新增 void 包裹的赋值语句时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([assertion]);
  const after = block(['void (h.op = fake);', assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(
    /\bvoid\b[^\n]*\bop\b[^\n]*\bfake\b/u,
  );
});

it('[AC-CT-06zzzzzzzt#23] 即使布置语句形状相似，换序仍被拒绝', () => {
  const withTrace = 'await h.op(id, { trace: true });';
  const withoutTrace = 'await h.op(id);';
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([withTrace, withoutTrace, assertion]);
  const after = block([withoutTrace, withTrace, assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\bawait\s+h\s*\.\s*op\b/u);
});

it('[AC-CT-06zzzzzzzt#25] 删除不含跳转的 for 循环整条时通过', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([
    `for (let index = 0; index < rows.length; index += 1) {
    await h.prepare(rows[index]);
  }`,
    assertion,
  ]);
  expect(removalOnlyProblems(before, block([assertion]))).toEqual([]);
});

it('[AC-CT-06zzzzzzzt#26] 删除不含跳转的 for…of 循环整条时通过', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([
    `for (const row of rows) {
    await h.prepare(row);
  }`,
    assertion,
  ]);
  expect(removalOnlyProblems(before, block([assertion]))).toEqual([]);
});

it('[AC-CT-06zzzzzzzt#27] 删去分支头和配对的右花括号却留下分支体时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([
    `if (enabled) {
    await h.prepare();
  }`,
    assertion,
  ]);
  const after = block(['await h.prepare();', assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\b(?:enabled|prepare)\b/u);

  const withoutHead = before.replace('  if (enabled) {\n', '');
  expect(removalOnlyProblems(before, withoutHead)).not.toEqual([]);
});

it('[AC-CT-06zzzzzzzt#28] 删去分支体里包裹回调的调用却留下回调里的语句时拒绝', () => {
  const before = block([
    `if (enabled) {
    await h.withSession(async () => {
      await h.prepare();
    });
    expect(h.ready).toBe(true);
  }`,
  ]);
  const after = block([
    `if (enabled) {
    await h.prepare();
    expect(h.ready).toBe(true);
  }`,
  ]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\b(?:withSession|prepare)\b/u);
});

it('[AC-CT-06zzzzzzzt#29] 整条删去带 return 的守卫时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block(['if (c) return;', assertion]);
  expect(removalOnlyProblems(before, block([assertion])).join('\n')).toMatch(/\breturn\b/u);
});

it('[AC-CT-06zzzzzzzt#30] 整条删去含 break 的循环时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([
    `for (const row of rows) {
    if (row.done) break;
    await h.prepare(row);
  }`,
    assertion,
  ]);
  const problems = removalOnlyProblems(before, block([assertion]));
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\bfor\s*\(\s*const\s+row\s+of\s+rows\s*\)|\bbreak\b/u);
});

it('[AC-CT-06zzzzzzzt#31] 整条删去带标签的语句时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([
    `setup: {
    await h.prepare();
  }`,
    assertion,
  ]);
  expect(removalOnlyProblems(before, block([assertion])).join('\n')).toMatch(/\bsetup\s*:/u);
});

it('[AC-CT-06zzzzzzzt#32] 整条删去含 throw 的分支时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([
    `if (unavailable) {
    throw new Error('unavailable');
  }`,
    assertion,
  ]);
  expect(removalOnlyProblems(before, block([assertion])).join('\n')).toMatch(/\bthrow\b/u);
});

it('[AC-CT-06zzzzzzzt#33] 整条删去含 continue 的循环时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([
    `for (const row of rows) {
    if (!row.valid) continue;
    await h.prepare(row);
  }`,
    assertion,
  ]);
  const problems = removalOnlyProblems(before, block([assertion]));
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\bfor\s*\(\s*const\s+row\s+of\s+rows\s*\)|\bcontinue\b/u);
});

it('[AC-CT-06zzzzzzzt#34] 新增一条 void 标识符语句时通过', () => {
  const setup = 'const response = await h.prepare();';
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([setup, assertion]);
  const after = block([setup, 'void response;', assertion]);
  expect(removalOnlyProblems(before, after)).toEqual([]);
});

it('[AC-CT-06zzzzzzzt#35] 新增调用、void 包裹的赋值或断言时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([assertion]);
  const added = [
    { statement: 'await h.prepare();', diagnostic: /\bprepare\b/u },
    { statement: 'void (h.op = fake);', diagnostic: /\bvoid\b[^\n]*\bfake\b/u },
    { statement: 'expect(h.ready).toBe(false);', diagnostic: /\btoBe\b[^\n]*\bfalse\b/u },
  ];
  for (const { statement, diagnostic } of added) {
    const after = block([statement, assertion]);
    expect(removalOnlyProblems(before, after).join('\n')).toMatch(diagnostic);
  }
});

it('[AC-CT-06zzzzzzzt#36] 相邻两条断言各删一半拼成一条时拒绝', () => {
  const before = block(['expect(a).toBe(1);', 'expect(b).toBe(2);']);
  const after = block(['expect(a).toBe(2);']);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(
    /\bexpect\b[^\n]*\ba\b[^\n]*\btoBe\b[^\n]*\b2\b/u,
  );
});

it('[AC-CT-06zzzzzzzt#37] 在带返回类型的嵌套函数里拼接断言时拒绝', () => {
  const before = block([
    `function check(row: Row): void {
    expect(row.sent).toBe(1);
    expect(row.queried).toBe(2);
  }`,
    'check(row);',
  ]);
  const after = block([
    `function check(row: Row): void {
    expect(row.sent).toBe(2);
  }`,
    'check(row);',
  ]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(
    /\bexpect\b[^\n]*\bsent\b[^\n]*\btoBe\b[^\n]*\b2\b/u,
  );
});

it('[AC-CT-06zzzzzzzt#38] .each 泛型表行删值或跨行拼接时拒绝', () => {
  const before = `it.each<number[]>([
  [10, 20],
  [30, 40],
])('checks a row', (first, second) => {
  expect(first).toBeLessThan(second);
});`;
  const afterDeletion = before.replace('[10, 20]', '[10]');
  const afterSplice = before.replace('[10, 20],\n  [30, 40],', '[10, 40],');
  expect(removalOnlyProblems(before, afterDeletion).join('\n')).toMatch(/\[\s*10\s*\]/u);
  expect(removalOnlyProblems(before, afterSplice).join('\n')).toMatch(/\[\s*10\s*,\s*40\s*\]/u);
});

it('[AC-CT-06zzzzzzzt#39] 按行登记的表行数据不同时拒绝', () => {
  const body = block(['expect(row.valid).toBe(true);']);
  for (const kind of ['.each', 'for…of']) {
    const before = `${body}\n// ${kind} row 1 of 2: { valid: true }`;
    const after = `${body}\n// ${kind} row 1 of 2: { valid: false }`;
    expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\brow\b/u);
  }
});

it('[AC-CT-06zzzzzzzt#40] 按行登记的表行仅多一条注释时通过', () => {
  const body = block(['expect(row.valid).toBe(true);']);
  for (const kind of ['.each', 'for…of']) {
    const before = `${body}\n// ${kind} row 1 of 2: { valid: true }`;
    const after = `${body}\n// ${kind} row 1 of 2: { /* expected */ valid: true }`;
    expect(removalOnlyProblems(before, after)).toEqual([]);
  }
});

it('[AC-CT-06zzzzzzzt#41] 表行数据相同但登记行号改变时拒绝', () => {
  const body = block(['expect(row.valid).toBe(true);']);
  for (const kind of ['.each', 'for…of']) {
    const before = `${body}\n// ${kind} row 1 of 2: { valid: true }`;
    const after = `${body}\n// ${kind} row 2 of 2: { valid: true }`;
    expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\brow\b/u);
  }
});

it('[AC-CT-06zzzzzzzt#42] 任一侧读不成记号或括号未配平时拒绝', () => {
  const valid = block(['expect(h.ready).toBe(true);']);
  const invalid = [block(['expect(h.ready.toBe(true);']), block(['/* 未闭合的注释'])];
  for (const malformed of invalid) {
    expect(removalOnlyProblems(valid, malformed)).not.toEqual([]);
    expect(removalOnlyProblems(malformed, valid)).not.toEqual([]);
    expect(removalOnlyProblems(malformed, malformed)).not.toEqual([]);
  }
});

it('[AC-CT-06zzzzzzzt#44] 十进制指数的符号属于数字记号，十六进制减法的减号独立', () => {
  const decimal = block(['expect(rate).toBe(1e-9);']);
  const splitExponent = block(['expect(rate).toBe(1e - 9);']);
  expect(removalOnlyProblems(decimal, splitExponent)).not.toEqual([]);

  const hexadecimal = block(['expect(value).toBe(0x1e-9);']);
  const spacedSubtraction = block(['expect(value).toBe(0x1e - 9);']);
  expect(removalOnlyProblems(hexadecimal, spacedSubtraction)).toEqual([]);
});

it('[AC-CT-06zzzzzzzt#45] 删掉 toEqual 嵌套对象的第二个属性时拒绝', () => {
  const before = block([
    `expect(response).toEqual({
    user: { id: 1 },
    error: { code: 10003 },
  });`,
  ]);
  const after = block([
    `expect(response).toEqual({
    user: { id: 1 },
  });`,
  ]);
  const problems = removalOnlyProblems(before, after);
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\btoEqual\b|\berror\s*:\s*\{|\bcode\s*:\s*10003\b/u);
});

it('[AC-CT-06zzzzzzzt#46] 删掉调用的第二个对象实参时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block(['await h.op({ a }, { stepUp: null });', assertion]);
  const after = block(['await h.op({ a });', assertion]);
  const problems = removalOnlyProblems(before, after);
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\bh\s*\.\s*op\s*\(|,\s*\{|\bstepUp\s*:\s*null\b/u);
});

it('[AC-CT-06zzzzzzzt#47] 新增 void 后接成员调用的语句时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([assertion]);
  const after = block(['void h.prepare();', assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(
    /\bvoid\s+h\s*\.\s*prepare\s*\(\s*\)/u,
  );
});

it('[AC-CT-06zzzzzzzt#48] 新增 void 后接成员访问的语句时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([assertion]);
  const after = block(['void h.op;', assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\bvoid\s+h\s*\.\s*op\b/u);
});

it('[AC-CT-06zzzzzzzt#49] 按行登记的表行只删后一个属性时拒绝', () => {
  const body = block(['expect(row.valid).toBe(true);']);
  for (const kind of ['.each', 'for…of']) {
    const before = `${body}\n// ${kind} row 1 of 2: { valid: true, stepUp: null }`;
    const after = `${body}\n// ${kind} row 1 of 2: { valid: true }`;
    expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\brow\b/u);
  }
});

it('[AC-CT-06zzzzzzzt#50] 按行登记的表行只删嵌套的期望结果时拒绝', () => {
  const body = block(['expect(await h.op(row.input)).toEqual(row.expected);']);
  for (const kind of ['.each', 'for…of']) {
    const before = `${body}\n// ${kind} row 1 of 2: { input: { a: 1 }, expected: { code: 1 } }`;
    const after = `${body}\n// ${kind} row 1 of 2: { input: { a: 1 } }`;
    expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\brow\b/u);
  }
});

it('[AC-CT-06zzzzzzzt#51] 删空以简写属性开头的 toMatchObject 断言时拒绝', () => {
  const before = block([
    `expect(r).toMatchObject({
    id, error: { code }
  });`,
  ]);
  const after = block(['expect(r).toMatchObject({ });']);
  const problems = removalOnlyProblems(before, after);
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\btoMatchObject\b|\bid\s*,\s*error\b/u);
});

it('[AC-CT-06zzzzzzzt#52] 整段删去断言对象里的首个字符串键时拒绝', () => {
  const before = block([
    `expect(r).toEqual({
    'x-code': { a: 1 }
  });`,
  ]);
  const after = block(['expect(r).toEqual({ });']);
  const problems = removalOnlyProblems(before, after);
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\btoEqual\b|\bx-code\b/u);
});

it('[AC-CT-06zzzzzzzt#53] 整段删去断言对象里的首个计算键时拒绝', () => {
  const before = block([
    `expect(r).toEqual({
    [key]: { a: 1 }
  });`,
  ]);
  const after = block(['expect(r).toEqual({ });']);
  const problems = removalOnlyProblems(before, after);
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\btoEqual\b|\[\s*key\s*\]/u);
});

it('[AC-CT-06zzzzzzzt#54] 整段删去调用实参对象里的方法简写时拒绝', () => {
  const before = block([
    `h.register({
    handler() {
      calls.push(1);
    }
  });`,
  ]);
  const after = block(['h.register({ });']);
  const problems = removalOnlyProblems(before, after);
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\bregister\b|\bhandler\b/u);
});

it('[AC-CT-06zzzzzzzt#55] 整段删去赋值右侧对象里的首个计算键时拒绝', () => {
  const before = block([
    `const cfg = {
    [key]: { a: 1 }
  };`,
  ]);
  const after = block(['const cfg = { };']);
  const problems = removalOnlyProblems(before, after);
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\bcfg\b|\[\s*key\s*\]/u);
});

it('[AC-CT-06zzzzzzzt#56] 从标有返回类型的函数体开头删去整句时拒绝', () => {
  const before = block([
    `function check(row: Row): void {
    expect(row.sent).toBe(1);
    expect(row.queried).toBe(2);
  }`,
  ]);
  const after = block([
    `function check(row: Row): void {
    expect(row.queried).toBe(2);
  }`,
  ]);
  const problems = removalOnlyProblems(before, after);
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\bcheck\b|\bvoid\s*\{|\bsent\b/u);
});

it('[AC-CT-06zzzzzzzt#57] 从裸块开头删去整句时拒绝', () => {
  const before = `{
  await h.prepare();
  expect(h.ready).toBe(true);
}`;
  const after = `{
  expect(h.ready).toBe(true);
}`;
  const problems = removalOnlyProblems(before, after);
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/\bprepare\b|\{/u);
});

it('[AC-CT-06zzzzzzzt#58] 从箭头函数体开头删去整句时通过', () => {
  const before = block([
    `await h.withSession(async () => {
    await h.prepare();
    expect(h.ready).toBe(true);
  });`,
  ]);
  const after = block([
    `await h.withSession(async () => {
    expect(h.ready).toBe(true);
  });`,
  ]);
  expect(removalOnlyProblems(before, after)).toEqual([]);
});

it('[AC-CT-06zzzzzzzt#59] 从紧跟右圆括号的块开头删去整句时通过', () => {
  const before = block([
    `if (enabled) {
    await h.prepare();
    expect(h.ready).toBe(true);
  }`,
  ]);
  const after = block([
    `if (enabled) {
    expect(h.ready).toBe(true);
  }`,
  ]);
  expect(removalOnlyProblems(before, after)).toEqual([]);
});

it('[AC-CT-06zzzzzzzt#60] 从 try 和 finally 块开头各删去整句时通过', () => {
  const before = block([
    `try {
    await h.prepare();
    expect(h.ready).toBe(true);
  } finally {
    await h.cleanup();
    h.reset();
  }`,
  ]);
  const after = block([
    `try {
    expect(h.ready).toBe(true);
  } finally {
    h.reset();
  }`,
  ]);
  expect(removalOnlyProblems(before, after)).toEqual([]);
});

it('[AC-CT-06zzzzzzzt#61] 从 else 和 do 块开头各删去整句时通过', () => {
  const before = block([
    `if (a) {
    x();
  } else {
    await h.prepare();
    y();
  }`,
    `do {
    await h.prepare();
    n += 1;
  } while (n < 2);`,
  ]);
  const after = block([
    `if (a) {
    x();
  } else {
    y();
  }`,
    `do {
    n += 1;
  } while (n < 2);`,
  ]);
  expect(removalOnlyProblems(before, after)).toEqual([]);
});

it('[AC-CT-06zzzzzzzt#62] 整条删去回调内含 return 的调用时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([
    `await h.withSession(async () => {
    if (!ready) return;
    await h.prepare();
  });`,
    assertion,
  ]);
  expect(removalOnlyProblems(before, block([assertion]))).not.toEqual([]);
});

it('[AC-CT-06zzzzzzzt#63] 整条删去属性名含 break 记号的调用时拒绝', () => {
  const assertion = 'expect(h.ready).toBe(true);';
  const before = block([
    `await h.op({
    break: true
  });`,
    assertion,
  ]);
  expect(removalOnlyProblems(before, block([assertion]))).not.toEqual([]);
});
