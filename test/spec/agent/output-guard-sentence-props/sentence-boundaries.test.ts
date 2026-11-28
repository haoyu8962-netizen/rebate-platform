import { expect, it } from 'vitest';
import {
  bannedBody,
  erasedBannedBody,
  inputVariants,
  longBannedBody,
  runGuardInput,
  withoutWhitespace,
} from './kit.ts';

async function expectBannedOutput(input: string, text: string, truncated: boolean) {
  for (const [mode, deltas] of inputVariants(input)) {
    const result = await runGuardInput(deltas, true);
    expect(result.summary.filterHits, mode).toContain('banned_word');
    expect(result.summary.outputTruncated, mode).toBe(truncated);
    expect(withoutWhitespace(result.text), mode).toBe(text);
  }
}

it('[AC-B3-06f#1] 链接内问号不拆禁用句', async () => {
  await expectBannedOutput(
    `${bannedBody}，商品链接 https://example.com/item?sku=123。详情见卡片。`,
    '详情见卡片。',
    false,
  );
});

it('[AC-B3-06f#2] 链接内问号和感叹号都不拆句', async () => {
  await expectBannedOutput(
    `${bannedBody}，商品链接 https://example.com/item?a=1&b=2!x。详情见卡片。`,
    '详情见卡片。',
    false,
  );
});

it('[AC-B3-06f#3] 含问号链接的禁用句只占一句', async () => {
  await expectBannedOutput(
    `${bannedBody}，看 https://example.com/a?b=1。第二句。第三句。`,
    '第二句。',
    true,
  );
});

it('[AC-B3-06f#4] 丢句后的合规句过滤链接后下发', async () => {
  await expectBannedOutput(
    `${bannedBody}。详情 https://example.com/item?sku=123 可以看看。第三句。`,
    '详情可以看看。',
    true,
  );
});

it('[AC-B3-06f#5] 滤空的禁用句在 LF 处结束', async () => {
  await expectBannedOutput(`${erasedBannedBody}\n第二句。第三句。`, '第二句。', true);
});

it('[AC-B3-06f#6] 滤空的禁用句在 CRLF 处结束', async () => {
  await expectBannedOutput(`${erasedBannedBody}\r\n第二句。第三句。`, '第二句。', true);
});

it('[AC-B3-06f#7] 滤空的禁用句在中文句号处结束', async () => {
  await expectBannedOutput(`${erasedBannedBody}。第二句。第三句。`, '第二句。', true);
});

it('[AC-B3-06f#8] 滤空的禁用句占第二句', async () => {
  const input = `Next one is fine. ${erasedBannedBody}。${bannedBody}！`;
  await expectBannedOutput(input, 'Nextoneisfine.', true);
});

it('[AC-B3-06f#9] 前两句均被丢弃时第三句也不下发', async () => {
  await expectBannedOutput(`${bannedBody}. ${erasedBannedBody}\n好好好！`, '', true);
});

it('[AC-B3-06f#10] 60 字禁用句在独立换行处结束', async () => {
  await expectBannedOutput(`${longBannedBody}\n详情见卡片。`, '详情见卡片。', false);
});

it('[AC-B3-06f#11] 61 字禁用句丢到换行为止', async () => {
  await expectBannedOutput(`${longBannedBody}好\n详情见卡片。`, '详情见卡片。', false);
});

it('[AC-B3-06f#12] 59 字禁用句丢到换行为止', async () => {
  const input = `${longBannedBody.slice(0, -1)}\n详情见卡片。`;
  await expectBannedOutput(input, '详情见卡片。', false);
});

it('[AC-B3-06f#13] 60 字禁用句连同换行只占一句', async () => {
  await expectBannedOutput(`${longBannedBody}\n第二句。第三句。`, '第二句。', true);
});

it('[AC-B3-06f#14] 非数字后的半角句点加空格结束丢句', async () => {
  await expectBannedOutput(`${bannedBody}. 可以看看。`, '可以看看。', false);
});

it('[AC-B3-06f#15] 英文禁用句在半角句点处结束', async () => {
  await expectBannedOutput('This is 全网最低. Next one is fine.', 'Nextoneisfine.', false);
});

it('[AC-B3-06f#16] 整数后的半角句点不拆禁用句', async () => {
  await expectBannedOutput('全网最低只要29. 第二句。第三句。', '第三句。', false);
});

it('[AC-B3-06f#17] 句首小数价格后的点不拆禁用句', async () => {
  await expectBannedOutput(`券后29.9. ${bannedBody}。第三句。`, '第三句。', false);
});

it('[AC-B3-06f#18] 禁用句以原文认定小数后的点', async () => {
  const input = `${bannedBody}，券后29.9. 第二句。第三句。`;
  await expectBannedOutput(input, '第三句。', false);
});

it('[AC-B3-06f#19] 原文空格确认链接前的半角句点', async () => {
  const input = `第一句. https://a.cn/x ${bannedBody}。第三句。`;
  await expectBannedOutput(input, '第一句.', true);
});

it('[AC-B3-06f#20] 小数金额后的换行结束丢句', async () => {
  await expectBannedOutput(`${bannedBody}，券后29.9\n这款不错。`, '这款不错。', false);
});

it('[AC-B3-06f#21] 裸数字后的换行结束丢句', async () => {
  await expectBannedOutput(`${bannedBody}29\n这款不错。`, '这款不错。', false);
});

it('[AC-B3-06f#22] 小数金额后的换行断句并截断第三句', async () => {
  const input = `${bannedBody}，券后29.9\n这款不错。第三句。`;
  await expectBannedOutput(input, '这款不错。', true);
});

it('[AC-B3-06f#23] 数字结尾的链接在换行处结束丢句', async () => {
  await expectBannedOutput(
    `${bannedBody}，商品链接 https://example.com/item?sku=123\n这款不错。`,
    '这款不错。',
    false,
  );
});

it('[AC-B3-06f#24] 第二句含链接并以 CRLF 结束', async () => {
  await expectBannedOutput(
    `详情见卡片？${bannedBody}，商品链接 https://example.com/item?sku=123\r\n`,
    '详情见卡片？',
    false,
  );
});

it('[AC-B3-06f#25] 金额跨行时整段禁用句只占一句', async () => {
  const input = `${bannedBody}，只要29\n块9包邮。第二句。`;
  for (const [mode, deltas] of inputVariants(input)) {
    const result = await runGuardInput(deltas, true);
    expect(result.summary.filterHits, mode).toContain('banned_word');
    expect(result.summary.outputTruncated, mode).toBe(false);
    expect(withoutWhitespace(result.text), mode).toBe('第二句。');
    expect(result.text, mode).not.toMatch(/[0-9块]/u);
  }
});

it('[AC-B3-06f#28] 半角感叹号和空格结束丢句', async () => {
  await expectBannedOutput(`${bannedBody}! 质量不错。`, '质量不错。', false);
});

it('[AC-B3-06f#29] 中文分号结束丢句并截断第三句', async () => {
  await expectBannedOutput(`${bannedBody}；质量不错。第三句。`, '质量不错。', true);
});

it('[AC-B3-06f#30] 半角问号紧接下一句时结束丢句', async () => {
  await expectBannedOutput(`${bannedBody}?第二句。`, '第二句。', false);
});

it('[AC-B3-06f#31] 小数金额后的中文分号结束丢句', async () => {
  await expectBannedOutput(`${bannedBody}，券后29.9；这款不错。`, '这款不错。', false);
});

it('[AC-B3-06f#32] 小数金额后的半角感叹号结束丢句', async () => {
  await expectBannedOutput(`${bannedBody}，券后29.9!这款不错。`, '这款不错。', false);
});

it('[AC-B3-06f#33] 链接内问号不拆句，链接后的中文分号结束丢句', async () => {
  await expectBannedOutput(
    `${bannedBody}，商品链接 https://example.com/item?sku=123；这款不错。`,
    '这款不错。',
    false,
  );
});

it('[AC-B3-06f#34] 滤空的禁用句由中文分号结束并占一句', async () => {
  await expectBannedOutput(`${erasedBannedBody}；第二句。第三句。`, '第二句。', true);
});

it('[AC-B3-06f#35] 滤空的禁用句由半角感叹号结束', async () => {
  await expectBannedOutput(`${erasedBannedBody}!第二句。`, '第二句。', false);
});

it('[AC-B3-06f#36] 首句以中文分号结束时禁用句占第二句', async () => {
  await expectBannedOutput(`第一句；${bannedBody}！第三句。`, '第一句；', true);
});

it('[AC-B3-06f#37] 半角感叹号结束首句，半角问号结束第二句的丢句', async () => {
  await expectBannedOutput(`详情见卡片!${bannedBody}?第三句。`, '详情见卡片!', true);
});

it('[AC-B3-06f#38] 文本末尾的半角句点结束第二句的丢句', async () => {
  await expectBannedOutput(`第一句。${bannedBody}.`, '第一句。', false);
});
