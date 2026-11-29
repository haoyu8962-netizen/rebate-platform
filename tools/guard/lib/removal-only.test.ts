// Unit tests of removal-only.ts (CT-06zzzzzzzt, D10-3873 / D10-3874 / D10-3884 / D10-3899): the
// implementer's own cases next to the frozen rule tests in test/spec/ci/evidence-removal-check.
import { expect, it } from 'vitest';
import { removalOnlyProblems } from './removal-only.ts';

const assertion = 'expect(h.ready).toBe(true);';

function block(statements: readonly string[]): string {
  return [
    "it('[AC-B1-02#1] checks step-up outcomes', async () => {",
    ...statements.map((statement) => `  ${statement}`),
    '});',
  ].join('\n');
}

it('[AC-CT-06zzzzzzzt-UNIT#1] an unchanged block, or one whose comments alone changed, only removes', () => {
  const before = block(['const x = await h.prepare();', 'expect(x).toBe(1);']);
  expect(removalOnlyProblems(before, before)).toEqual([]);
  const commented = before.replace('expect(x)', '/* kept */ expect(x)');
  expect(removalOnlyProblems(before, commented)).toEqual([]);
});

it('[AC-CT-06zzzzzzzt-UNIT#2] a whole if / else is removed with its else; the if alone, leaving the else, is refused', () => {
  const ifElse = 'if (a) {\n    x();\n  } else {\n    y();\n  }';
  const before = block([ifElse, assertion]);
  expect(removalOnlyProblems(before, block([assertion]))).toEqual([]);
  const elseLeft = removalOnlyProblems(before, block(['else {\n    y();\n  }', assertion]));
  expect(elseLeft).not.toEqual([]);
  expect(elseLeft.join('\n')).toMatch(/\belse\b/u);
});

it('[AC-CT-06zzzzzzzt-UNIT#3] a statement ending in `};` is removed with its `;`; the `;` left alone is refused', () => {
  const before = block(['const f = () => {\n    calls.push(1);\n  };', assertion]);
  expect(removalOnlyProblems(before, block([assertion]))).toEqual([]);
  expect(removalOnlyProblems(before, block([';', assertion]))).not.toEqual([]);
});

it('[AC-CT-06zzzzzzzt-UNIT#4] a removal that would join the statement before it to the kept one after it is refused', () => {
  const fn = 'const f = function () {\n    calls.push(1);\n  }';
  const before = block([fn, 'h.prepare();', '(h.run)();', assertion]);
  const problems = removalOnlyProblems(before, block([fn, '(h.run)();', assertion]));
  expect(problems.join('\n')).toMatch(/would continue its statement[^\n]*\bprepare\b/u);
});

it('[AC-CT-06zzzzzzzt-UNIT#5] an added void of a name the merge-base block does not use, or one that splits a statement, is refused', () => {
  const ghost = removalOnlyProblems(block([assertion]), block(['void ghost;', assertion]));
  expect(ghost.join('\n')).toMatch(/\bvoid ghost ;/u);
  const fn = 'const f = function () {\n    calls.push(1);\n  }';
  const split = removalOnlyProblems(
    block([fn, '(h.run)();', assertion]),
    block([fn, 'void f;', '(h.run)();', assertion]),
  );
  expect(split.join('\n')).toMatch(/\bvoid f ;/u);
});

it('[AC-CT-06zzzzzzzt-UNIT#6] a removal inside an object literal after a nested `}` is refused (the `{` around it follows `=`)', () => {
  const check = 'expect(cfg).toBeDefined();';
  const before = block(['const cfg = { a: { b: 1 }[k], c: { d: 1 } };', check]);
  const after = block(['const cfg = { a: { b: 1 } };', check]);
  const problems = removalOnlyProblems(before, after);
  expect(problems).not.toEqual([]);
  expect(problems.join('\n')).toMatch(/follows "="[^\n]*\[ k \] , c : \{ d : 1 \}/u);
});

it('[AC-CT-06zzzzzzzt-UNIT#7] the middle of a for (;;) head is no statement: removing it is refused', () => {
  const before = block(['for (let i = 0; i < n; i += 1) {\n    h.step(i);\n  }', assertion]);
  const after = block(['for (let i = 0; i += 1) {\n    h.step(i);\n  }', assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(
    /stands inside "\(…"[^\n]*i < n ;/u,
  );
});

it('[AC-CT-06zzzzzzzt-UNIT#8] a whole try / catch is removed; its catch clause alone is refused', () => {
  const tryCatch = 'try {\n    await h.prepare();\n  } catch (error) {\n    void error;\n  }';
  const before = block([tryCatch, assertion]);
  expect(removalOnlyProblems(before, block([assertion]))).toEqual([]);
  const tryLeft = block(['try {\n    await h.prepare();\n  }', assertion]);
  expect(removalOnlyProblems(before, tryLeft).join('\n')).toMatch(/\bcatch \( error \)/u);
});

it('[AC-CT-06zzzzzzzt-UNIT#9] a do without braces is not removed leaving its while', () => {
  const before = block(['do h.step(); while (h.more());', assertion]);
  const after = block(['while (h.more());', assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\bdo h \. step \( \) ;/u);
});

it("[AC-CT-06zzzzzzzt-UNIT#10] a return inside a template's ${…} counts as a jump", () => {
  const before = block(['h.log(`${(() => { return 1; })()}`);', assertion]);
  expect(removalOnlyProblems(before, block([assertion])).join('\n')).toMatch(
    /holds return \/ throw \/ break \/ continue/u,
  );
});

it('[AC-CT-06zzzzzzzt-UNIT#11] a case clause of a switch is not removed', () => {
  const before = block([
    'switch (kind) {\n    case 1:\n      h.one();\n    case 2:\n      h.two();\n  }',
    assertion,
  ]);
  const after = block(['switch (kind) {\n    case 2:\n      h.two();\n  }', assertion]);
  expect(removalOnlyProblems(before, after).join('\n')).toMatch(/\bcase 1 : h \. one/u);
});

it('[AC-CT-06zzzzzzzt-UNIT#12] a statement after the `}` of an if block is removed; so is a whole call with a callback body', () => {
  const ifBlock = 'if (a) {\n    x();\n  }';
  const before = block([ifBlock, 'await h.prepare();', assertion]);
  expect(removalOnlyProblems(before, block([ifBlock, assertion]))).toEqual([]);
  const session = block([
    'await h.withSession(async () => {\n    await h.prepare();\n  });',
    assertion,
  ]);
  expect(removalOnlyProblems(session, block([assertion]))).toEqual([]);
});

it('[AC-CT-06zzzzzzzt-UNIT#13] with the same row line a statement is removed; a row line on one side only is refused', () => {
  const row = '\n// .each row 1 of 2: { input: 1, expected: 2 }';
  const setup = 'const r = await h.op(row.input);';
  const before = `${block([setup, 'expect(r).toEqual(row.expected);'])}${row}`;
  expect(removalOnlyProblems(before, `${block([setup])}${row}`)).toEqual([]);
  expect(removalOnlyProblems(before, block([setup])).join('\n')).toMatch(/\btable row\b/u);
});
