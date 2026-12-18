// 模型只提供只读工作说明。角色、权限、余额、依赖和会话上限由本机控制。
import { randomUUID } from 'node:crypto';

export const autonomous = job => job.team?.plan?.strategy === 'autonomous';

export function startPlan(objective) {
  return { plan: { strategy: 'autonomous', objective },
    work: [{ stage: 'plan', goal: '根据目标制定计划、分配工作并确定验收标准' }] };
}

export function direction(step) {
  if (step.stage === 'plan') return ['codex', 'astra', '强模型根据目标拆解任务，制定验收标准'];
  if (step.stage === 'review') return ['codex', 'astra', '强模型在新会话逐项核对目标和交付物'];
  if (step.worker === 'flash') return ['dsh', 'auto', step.why];
  if (step.worker === 'luna') return ['codex', 'auto', step.why];
  throw new Error('未知的任务分工');
}

export function instructions(t) {
  if (t.stage === 'plan') return [
    '你负责规划，不直接作答。按目标自主选择任务、先后顺序和适合的模型。仅输出以下结构的 JSON，禁止增添字段。',
    '{"receipt":"照抄请求编号","status":"done","result":"一句话方案","criteria":"可核对的验收标准","tasks":[{"worker":"flash","goal":"本步交付内容","why":"选择理由"},{"worker":"luna","goal":"本步交付内容","why":"选择理由"}]}',
    '串行 2 到 ' + t.maxTasks + ' 步，每步能看到前序结果。flash 是 DeepSeek，适合提取、计算或核对，限用且必须用一次。其余用 GPT 轻量模型 luna，适合编写、推导或整合。顺序自行决定，最后一个任务要交付完整答案。每项 80 字以内。不能要求工具操作。'
  ];
  if (t.review) return [
    '你负责最终验收。按原目标和 criteria 独立求解，逐项检查交付物及前序结果，不能只信工作者的结论。另在 checks 字符串中简述核对依据和结论，限 120 字。若前序有错但最终交付已纠正，按最终交付验收。'
  ];
  return [t.finalWork ? '整合前序材料，直接在 result 给出符合 criteria 的完整答案。' :
    '只返回本步所需的简短结果。'];
}

export function inspectPlan(value, t, redact) {
  const brief = s => typeof s === 'string' && s.trim() && Buffer.byteLength(s) <= 480 &&
    !/[\x00-\x08\x0b-\x1f]/.test(s) && s === redact(s);
  const keys = (o, names) => o && typeof o === 'object' && !Array.isArray(o) &&
    Object.keys(o).every(k => names.includes(k));
  const tasks = value.tasks;
  if (!keys(value, ['receipt','status','result','criteria','tasks']) || !brief(value.result) ||
      !brief(value.criteria) || !Array.isArray(tasks) || tasks.length < 2 || tasks.length > t.maxTasks ||
      !tasks.every(x => keys(x, ['worker','goal','why']) && ['luna','flash'].includes(x.worker) &&
        brief(x.goal) && brief(x.why)) || tasks.filter(x => x.worker === 'flash').length !== 1 ||
      new Set(tasks.map(x => x.goal.trim())).size !== tasks.length) {
    return { error: '规划格式、模型分工或步数不合规，请按指定结构重新规划' };
  }
  return { criteria: value.criteria, tasks };
}

function work(task, evidence = null) {
  return { ...task, stage: 'execute', number: 1, attempts: 0, receipt: randomUUID().slice(0,12), evidence, artifact: null };
}

// 在规划回执通过核验的同一事务中展开。所有工作步继承原目标的材料范围。
export function expand(job, value) {
  job.team.plan.criteria = value.criteria;
  job.team.plan.summary = value.result;
  job.steps.splice(1, 0, ...value.tasks.map(t => work(t)));
}

export function repair(job, problem, seq) {
  job.steps.splice(job.index, 0, work({ worker:'luna', why:'按强模型的验收意见修订，避免再次扣充值余额',
    goal:'依据验收意见纠错并重新交付完整答案' }, { problem, event:seq }));
  job.phase = 'queued';
  job.progress.problem = problem;
  job.progress.next = '等待轻量模型修订';
}
