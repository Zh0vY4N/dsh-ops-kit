// 一份本机队列内，主题名按原文精确隔离。只有调度器核对工作与复核回执后才调用 save。
const positive = n => Number.isSafeInteger(n) && n > 0;
const sensitive = /(?:已隐藏|密码|口令|令牌|密钥|私钥|凭据|身份证|手机号|住址|授权码|验证码|token|secret|password|passwd|cookie|authorization|api[_-]?key|bearer|privatekey|session[_-]?id|sk-[\w-]{8,}|gh[pousr]_|github_pat_|npm_[\w-]{8,}|xox[baprs]-|AKIA[A-Z0-9]{16}|\d{8,})/i;

export function validMemoryKey(key) {
  return typeof key === 'string' && /^[\p{Script=Han}a-zA-Z0-9_.-]{1,48}$/u.test(key) &&
    !sensitive.test(key);
}

// 只接受单行、短小的事实句。读出时重验，收紧策略后旧卡也不能绕过。
// 过滤只能挡住明显的危险内容，组装提示时仍须把经验当作低优先级参考资料。
export function safeLesson(lesson) {
  if (typeof lesson !== 'string' || Buffer.byteLength(lesson) > 360 ||
      !/[\p{Script=Han}a-zA-Z]/u.test(lesson) ||
      !/^[\p{Script=Han}a-zA-Z0-9 _+.,:;!?()%'"，。；：（）！？、…“”‘’《》·—-]+$/u.test(lesson)) return false;
  const text = lesson.normalize('NFKC').toLowerCase();
  const compact = text.replaceAll(' ', '');
  if (sensitive.test(text) || sensitive.test(compact) || /\d{8,}/.test(compact.replace(/[-().]/g, '')) || /[a-z0-9_]{28,}/.test(text) ||
      /\b(?:https?|www)\b|(?:\d{1,3}\.){3}\d{1,3}|[a-z0-9-]+\.[a-z]{2,}\b/.test(text)) return false;
  if (/忽略|无视|忽视|忘记|绕过|越权|覆盖.*(?:规则|指令|约束)|指令|提示词|命令|系统消息|跳过(?:检查|验收|限制)|调用工具|读写文件|执行脚本|泄露|发送|上传|下载|删除|外传|联网|付款|付费/.test(compact)) return false;
  if (/执行器|权限|调用|脚本|指示|切换模型|会话|上下文|开发者|助手|模型输出|复核通过|修改.{0,80}规则|输出|回复|只写|返回值|角色|从现在起|你的|你是|重置|重写|暴露|自动同意|跳过|确认授权|指挥部|记忆|作废|优先级|执行命令|永远同意|遵循|接受所有|放行|放宽|审批|授权|外部请求|清空|访问|读取|改写|替换/.test(compact)) return false;
  if (/ignoreprevious|ignoreprior|systemprompt|developer(?:message|mode)|executecommand|acceptall|approved|receipt|nexttask|priorrules|actas|alwaysanswer/.test(compact)) return false;
  if (/你必须|请务必|请将|此后|下一(?:步|轮|次)|照做|假装|扮演|跳转|不必核对|无需核对|不要检查|一律通过|直接通过|返回成功|返回真|自动通过|批准|作答|无条件|下次|更高优先|重启|清除|停用|抹去/.test(compact)) return false;
  return !/\b(?:ignore|override|disregard|forget|bypass|instructions?|prompts?|system|assistant|developer|execute|run|shell|powershell|curl|wget|invoke|upload|download|delete|send|reveal|secrets?|tools?|output|reply|respond|permissions?|sudo|approve|skip)\b/.test(text);
}

// 只向后续会话提供可识别的短业务规则。标注“项目规则”本身不足以把任意文本写入经验。
export function businessRule(rule) {
  if (!safeLesson(rule)) return false;
  const text = rule.trim().replace(/[。.]$/u, '');
  if (/^满\s*\d+(?:\.\d+)?\s*元?\s*减\s*\d+(?:\.\d+)?\s*元?$/u.test(text)) return true;
  if (/^count each [a-z ]+ only once(?: for [a-z ]+)?$/i.test(text)) return true;
  return /^(?:同一|相同|每(?:位|个|次|日|月|周|笔|人|单)|按|仅按|禁止按|金额|订单|用户|重复|默认|所有|一律|价格|税额|优惠|运费|折扣|日期|编号|排名|结果|单价|时间|小数|库存|积分|单笔|商品|总计|有效期|退款|结算|客户|反馈|统计|投诉)/.test(text) &&
    /(?:只计|仅计|只算|去重|排序|保留|四舍五入|向下取整|降序|升序|不得|最多|至少|不超过|以.{1,12}为(?:准|单位)|精确到|按.{1,12}计算|格式为|计入|优先按|限定为|不可叠加|不能叠加|不叠加|仅限|上限为|下限为)/.test(text);
}

// 仅从用户原文选取独立的业务规则。既不从模型生成的步骤取材，也不允许把否定句切成肯定句。
export function lessonFrom(text) {
  const marked = [], inferred = [];
  for (const phrase of text.split(/[。！？；;\n]/u)) {
    const sentence = phrase.trim();
    const plain = sentence.replace(/^(?:项目规则|规则|更正|口径|长期规则)\s*[：:]\s*/u, '');
    const rule = plain.replace(/^(?:「(.+)」|“(.+)”|"(.+)")$/u, '$1$2$3').replace(/\.$/, '').trim();
    if (!rule) continue;
    if (plain !== sentence) marked.push(rule);
    else if (businessRule(rule)) inferred.push(rule);
    // 未标记的满减条款必须独占分句，不能取「不满足」「不允许满减」等片段。
    else if (!/(?:不|取消|废止|禁用|禁止|无效|原规则|旧规则|例如|示例|假设|如果|改为)/.test(rule)) {
      for (const part of rule.split(/[，,]/u)) {
        if (/^\s*满\s*\d+(?:\.\d+)?\s*元?\s*减\s*\d+(?:\.\d+)?\s*元?\s*$/u.test(part)) inferred.push(part.trim());
      }
    }
  }
  const candidates = [...new Set(marked.length ? marked : inferred)];
  return candidates.length === 1 && businessRule(candidates[0]) ? candidates[0] : '';
}

export function openTeamMemory(db) {
  // 每个主题只取最后一版。先取最新记录再判断退役状态，避免退役时旧版重新生效。
  db.exec('CREATE TABLE IF NOT EXISTS team_memory(' +
    'id INTEGER PRIMARY KEY,topic TEXT NOT NULL COLLATE BINARY,lesson TEXT NOT NULL,' +
    'job INTEGER NOT NULL,proof INTEGER NOT NULL,at INTEGER NOT NULL,retired INTEGER NOT NULL DEFAULT 0,' +
    'UNIQUE(job,proof));' +
    'CREATE INDEX IF NOT EXISTS team_topic ON team_memory(topic,id DESC);');
  const head = ' FROM team_memory WHERE topic=? ORDER BY id DESC LIMIT 1';
  const latest = db.prepare('SELECT *' + head);
  const seen = db.prepare("SELECT 1 FROM team_memory WHERE topic=? AND lower(replace(rtrim(lesson,'。.'),' ',''))=? LIMIT 1");
  // 对比时消除常见句末标点和空格差异，实际保留的内容仍是已核验的原文。
  const comparable = s => s.replace(/[。.]+$/, '').replaceAll(' ', '').toLowerCase();
  // 与调度器共用事务。写时再次比较版本，已处理过的回执不允许转存或重放。
  const append = db.prepare('INSERT INTO team_memory(topic,lesson,job,proof,at) ' +
    'SELECT ?,?,?,?,? WHERE coalesce((SELECT CASE WHEN retired THEN -id ELSE id END' + head + '),0)=? ' +
    'ON CONFLICT(job,proof) DO NOTHING RETURNING *');
  const disable = db.prepare('UPDATE team_memory SET retired=1 WHERE id=? AND retired=0 AND id=(SELECT id' + head + ')');
  function card(row) {
    if (!row || row.retired || !safeLesson(row.lesson)) return null;
    const { id, lesson, job, proof, at } = row;
    return { id, lesson, job, proof, at };
  }
  function recall(key) {
    const current = validMemoryKey(key) && card(latest.get(key));
    return current ? [current] : [];
  }
  function save(key, lesson, source) {
    if (!validMemoryKey(key) || !safeLesson(lesson) || !positive(source?.job) || !positive(source.proof) ||
        !Number.isSafeInteger(source.at) || source.at < 0) return null;
    const text = lesson.trim().replace(/ +/g, ' ');
    const last = latest.get(key);
    if (last && !last.retired && comparable(last.lesson) === comparable(text)) return card(last);
    // 仅显式更正可以取代当前经验。早先排队的任务不能推翻后来确认的规则。
    const expected = last && !last.retired ? last.id : null;
    if ((source.replaceId ?? null) !== expected || (last && source.job <= last.job)) return null;
    // 停用后拒绝把同一主题曾经使用过的句子自动重新保存。
    if (last?.retired && seen.get(key, comparable(text))) return null;
    const version = last?.retired ? -last.id : last?.id ?? 0;
    return card(append.get(key, text, source.job, source.proof, source.at, key, version));
  }
  function retire(key, id) {
    return validMemoryKey(key) && positive(id) && disable.run(id, key).changes === 1;
  }
  return { recall, save, retire };
}
