// 仅供独立 DSH SDK 子进程加载。宿主负责订阅核验，本适配器没有 HTTP、API Key 或钱包路径。
import { pathToFileURL } from 'node:url';
if (!process.send || !process.env.DSH_OPS_LLM || !process.env.DSH_OPS_MODEL) {
  throw new Error('仅允许在受控 DSH 会话中使用此适配器');
}
const { LlmAdapter } = await import(pathToFileURL(process.env.DSH_OPS_LLM));
export const name = 'ops-kit-subscription';
export const inject = ['llm'];

export function apply(ctx) {
  let used = false;
  class Subscription extends LlmAdapter {
    async resolveModel(provider, model) {
      if (provider !== name || model !== process.env.DSH_OPS_MODEL) throw new Error('仅允许指定的订阅模型');
      return { provider, id: model, name: model, contextWindow: 32768 };
    }
    async *stream(options) {
      if (used || !process.send || options.tools?.length) throw new Error('独立会话只接收一次纯文本任务');
      used = true;
      const users = options.messages.filter(m => m.role === 'user');
      if (options.messages.some(m => !['system', 'user'].includes(m.role)) ||
          users.length !== 1 || users[0].content.length !== 1 || users[0].content[0].type !== 'text') {
        throw new Error('不允许携带历史或附件');
      }
      const result = await new Promise(resolve => {
        process.once('message', resolve);
        process.send({ type: 'prompt', text: users[0].content[0].text });
      });
      if (result?.type !== 'answer' || typeof result.answer !== 'string' || !result.answer.trim() || !result.usage) throw new Error('未取得订阅结果');
      const { answer, usage } = result;
      yield { type: 'text-delta', index: 0, text: answer };
      yield { type: 'usage', usage: {
        inputTokens: usage.input, outputTokens: usage.output, cacheReadTokens: usage.cached,
        totalTokens: usage.total, reasoningTokens: 0, cacheWriteTokens: 0
      } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  ctx.llm.registerAdapter([name], new Subscription());
}
