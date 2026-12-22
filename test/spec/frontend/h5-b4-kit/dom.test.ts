// @vitest-environment jsdom
// F1-12c · 公用查找工具自己的检查：元素没有、多了、等不到，都要是断言失败；within 只在给定范围里找。
import { afterEach, expect, it } from 'vitest';
import { screen, within } from './dom.ts';

const SHORT = { timeout: 40, interval: 10 };

afterEach(() => {
  document.body.innerHTML = '';
});

/** 查找抛出的错误；没有抛就让用例断言失败。 */
async function failureOf(find: () => unknown): Promise<unknown> {
  let failure: unknown = null;
  try {
    await find();
  } catch (error) {
    failure = error;
  }
  expect(failure, '应当找不到').not.toBeNull();
  return failure;
}

function expectAssertion(error: unknown, message: string): void {
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).name).toBe('AssertionError');
  expect((error as Error).message).toContain(message);
}

it('[AC-F1-12c-KIT#1] getBy 恰好一个时返回它；一个都没有或有两个都是断言失败', async () => {
  document.body.innerHTML = '<p>甲</p><p>乙</p><p>乙</p>';
  expect(screen.getByText('甲').textContent).toBe('甲');
  expectAssertion(await failureOf(() => screen.getByText('丙')), '唯一的 Text 丙');
  expectAssertion(await failureOf(() => screen.getByText('乙')), '唯一的 Text 乙');
});

it('[AC-F1-12c-KIT#2] getAllBy 至少一个时全部返回；一个都没有是断言失败', async () => {
  document.body.innerHTML = '<p>乙</p><p>乙</p>';
  expect(screen.getAllByText('乙')).toHaveLength(2);
  expectAssertion(await failureOf(() => screen.getAllByText('丙')), '至少一个 Text 丙');
});

it('[AC-F1-12c-KIT#3] findBy 等元素出现后返回；等到超时仍没有、或一直有两个，都是断言失败', async () => {
  document.body.innerHTML = '<p>乙</p><p>乙</p>';
  // 1.2 秒后才出现：等待参数要真的传进去，丢了就按默认的 1 秒超时。
  setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<button>稍后</button>'), 1200);
  const late = await screen.findByRole('button', { name: '稍后' }, { timeout: 8000 });
  expect(late.textContent).toBe('稍后');
  const missing = await failureOf(() => screen.findByRole('button', { name: '丙' }, SHORT));
  expectAssertion(missing, '唯一的 Role button 丙');
  expectAssertion(await failureOf(() => screen.findByText('乙', {}, SHORT)), '唯一的 Text 乙');
  expectAssertion(await failureOf(() => screen.findAllByText('丙', {}, SHORT)), '至少一个 Text 丙');
});

it('[AC-F1-12c-KIT#4] within 只在给定范围里找，范围外的同名元素不算', async () => {
  document.body.innerHTML = '<section id="in"><p>甲</p></section><p>甲</p><p>外</p>';
  const inside = within(document.querySelector<HTMLElement>('#in')!);
  expect(inside.getByText('甲').closest('#in')).not.toBeNull();
  expectAssertion(await failureOf(() => inside.getByText('外')), '唯一的 Text 外');
  expectAssertion(await failureOf(() => inside.findByText('外', {}, SHORT)), '唯一的 Text 外');
});

it('[AC-F1-12c-KIT#5] queryBy 不改：没有时返回 null，不报错', () => {
  document.body.innerHTML = '<p>甲</p>';
  expect(screen.queryByText('丙')).toBeNull();
  expect(within(document.body).queryByText('甲')?.textContent).toBe('甲');
});
