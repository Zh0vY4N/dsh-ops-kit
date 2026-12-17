// 与队列共用纯规划函数。不要加载 SQLite、登录目录、旧会话或项目配置。
import { plan } from '../panel/lib/brief.mjs';

export function preview(goal, mode = 'dual') {
  if (typeof goal !== 'string' || !goal.trim() || goal.length > 2048 ||
      !['dual', 'team'].includes(mode)) throw new Error('请输入 1 到 2048 个字符的目标，模式可选 dual 或 team');
  const job = plan({ text: goal, executor: mode });
  if (job.steps.length > 12) throw new Error('预览最多显示 12 步，请分段输入');
  return {
    preview: true, mode,
    notice: '离线预览，未派发。真实执行需在本机面板单独授权。' +
      (mode === 'dual' ? '独立协作会使用 DeepSeek 充值余额。' : '两路共用 ChatGPT 订阅。'),
    steps: job.steps.map(({ goal, assignment: a }, i) => ({
      number: i + 1, goal, role: a.role, executor: a.executor, model: a.model, effort: a.effort, reason: a.reason
    }))
  };
}
