// 本地规划只选任务类型、交付步骤和所需能力。不会请求模型，也不从任务文本解析权限、费率或命令。
import { autonomous, direction } from './autonomous.mjs';
import { models } from './codex.mjs';

const coding = /实现|(?:编|撰)?写(?:出|个|一个)?(?:函数|代码|程序|接口|脚本)|编程|开发|修复|重构|新增功能|改造|(?:加上|增加|添加).{0,12}(?:功能|接口|模块)|\b(?:implement|refactor|code|fix|function)\b/i;
const testing = /(?:边界|单元|回归|集成)?测试|用例|断言|\btests?\b/i;
const analysis = /分析|排查|诊断|比较|对比|归因|评估|推导|设计方案|权衡|调研|根因|\b(?:analyse|analyze|compare|diagnose)\b/i;
const writing = /文案|文章|讲稿|文档|说明书|公告|邮件|介绍|教程|简报|报告|改写|润色|写一篇|\b(?:draft|rewrite|article|report)\b/i;
const difficult = /架构|依赖冲突|复杂|权衡|根因|设计方案|复核|风险|跨模块|一致性|优先级冲突|交叉验证|精度|并发|trade.?off|architectur/i;
const validation = /边界测试|交叉验证|验证一致性|核算|核对结论|独立验证|证明|断言|优先级冲突/;
const stages = {
  requirements: '需求边界 · 从原目标提取输入、输出、触发条件和未定事项，不补造业务规则',
  implementation: '实现建议 · 依据需求写出精简代码，说明输入输出，只交付文本，不改文件',
  tests: '边界测试 · 核对实现与需求，交付含实现代码、边界输入及预期输出的完整建议，不声称运行过测试',
  testCases: '测试设计 · 根据约束列出正常、临界和异常用例，注明输入与预期结果，不声称已执行',
  evidence: '依据整理 · 提取与问题相关的已知事实、比较维度和缺失证据，区分事实与假设',
  analysis: '分析结论 · 对照依据逐项推导，标明不确定性，给出目标要求的完整结论',
  outline: '素材提纲 · 提取受众、要点、语气和事实限制，列出写作提纲',
  draft: '撰写成稿 · 依据提纲完成原目标要求的文本，核对事实、格式和篇幅',
  constraints: '目标核对 · 从原目标和材料列出所需交付物、明确限制、验收条件和缺失信息',
  deliver: '完成交付 · 对照目标与限制给出完整结果，缺少必要依据时返回 blocked 并说明缺口'
};

// 分行和“先…再…”保留用户给出的步骤。明确的单值验收或原子操作不额外放大开销。
export function decompose(lines, acceptance = '') {
  const [objective = ''] = lines;
  const parts = lines.length === 1 && /^先/.test(objective)
    ? objective.split(/[，,。；;]\s*(?=再|然后|最后)/u) : lines;
  if (lines.length !== 1 || (parts.length > 1 && parts.every(p => p.length > 2))) {
    return { plan: { strategy: 'explicit' }, work: parts.map(goal => ({ stage: 'explicit', goal })) };
  }
  const build = (strategy, ...names) => ({
    plan: { strategy, objective }, work: names.map(stage => ({ stage, goal: stages[stage] }))
  });
  const tests = testing.test(objective) && !/(?:不用|不要|不写|无需|不做)(?:写)?(?:边界|单元)?测试/.test(objective);
  if (coding.test(objective) && !/(?:不用|不要|不需要|不写|无需|禁止)(?:写)?(?:代码|实现|编程|开发)/.test(objective)) {
    return build('implementation', 'requirements', 'implementation', ...(tests ? ['tests'] : []));
  }
  if (tests) return build('analysis', 'requirements', 'testCases');
  if (analysis.test(objective) && !acceptance.startsWith('结果等于：')) return build('analysis', 'evidence', 'analysis');
  if (writing.test(objective)) return build('writing', 'outline', 'draft');
  if (acceptance.startsWith('结果等于：') || /^(?:整理|汇总|翻译|统计|分组|排序|提取|摘录|去重|求和|转写|核对|检查)(?:[^，。；\n]{0,12})[。]?$/u.test(objective)) {
    return { plan: { strategy: 'direct' }, work: [{ stage: 'direct', goal: objective }] };
  }
  return build('general', 'constraints', 'deliver');
}

const focused = new Set(['implementation', 'analysis', 'testCases', 'tests', 'draft']);
const setup = new Set(['constraints', 'requirements', 'evidence', 'outline']);
function chooseWork(job, step) {
  const { pins, files, team, config } = job;
  const rules = [pins.latest, pins.scope, pins.forbidden, pins.acceptance.startsWith('结果等于：') ? '' : pins.acceptance,
    ...pins.additions].join(' ');
  const subject = team.plan?.objective || step.goal;
  const bytes = Buffer.byteLength(subject + rules) + files.filter(f => !f.number || f.number === step.number)
    .reduce((n, f) => n + Buffer.byteLength(f.excerpt), 0);
  const retry = !!step.evidence && step.attempts > 0;
  const advanced = focused.has(step.stage) || (!setup.has(step.stage) &&
    (coding.test(subject) || difficult.test(subject) || validation.test(subject) || analysis.test(subject)));
  if (retry) return ['codex', 'astra', '根据失败证据重新推导并修正交付'];
  if (difficult.test(rules) || bytes > 1800) return ['codex', 'astra', '约束复杂或材料较长，优先深入分析'];
  if (advanced) {
    const reason = step.stage === 'implementation' ? '实现需要代码推理，逐项落实需求' :
      ['testCases','tests'].includes(step.stage) ? '推导临界值，交叉核对代码和预期结果' :
      step.stage === 'draft' ? '整合提纲并核对成稿约束' : '需要交叉验证或推导，优先深入分析';
    return ['codex', 'astra', reason];
  }
  // 在创建时分配常规步骤的成本。余额或权限核验失败时不换渠道。
  const tight = config.totalTokenLimit != null &&
    config.totalTokenLimit - job.context.tokenTotal < (job.steps.length - job.index) * config.tokenLimit;
  if (config.executor === 'dual' && team.plan?.strategy === 'explicit' && job.steps.length > 2 &&
      step.number > Math.ceil((job.steps.length - 1) / 2)) {
    return ['codex', 'auto', '后续常规步骤使用订阅轻量模型，减少充值余额占用'];
  }
  if (tight && config.executor === 'team' && !setup.has(step.stage)) {
    return ['codex', 'auto', '累计 token 预算有限，常规步骤直接用订阅轻量模型'];
  }
  return ['dsh', 'auto', setup.has(step.stage) ? '先提取事实与约束，使用轻量模型' : '常规整理，优先轻量模型'];
}

export function assignment(job, index) {
  const step = job.steps[index], previous = job.steps[index - 1]?.assignment;
  // 旧队列按原来已批准的分派继续，不能因升级改变余额使用次序。
  if (!job.team.plan && step.assignment) return step.assignment;
  const review = index === job.steps.length - 1;
  const dual = job.config.executor === 'dual';
  const [executor, route, reason] = autonomous(job) ? direction(step) : review
    ? [previous.executor === 'dsh' ? 'codex' : 'dsh', previous.model === models.astra[0] ? 'auto' : 'astra',
      '改用另一执行器和模型，独立核对最终交付']
    : chooseWork(job, step);
  const role = review ? 'review' : step.stage === 'plan' ? 'plan' : 'work';
  if (dual && executor === 'dsh') {
    return { role, executor, provider: 'deepseek-account', route: 'deepseek-account',
      model: 'deepseek-flash', effort: 'high', reason };
  }
  const [model, effort] = models[route];
  return { role, executor, route, model, effort, reason };
}
