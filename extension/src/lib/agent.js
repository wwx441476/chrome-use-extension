/**
 * LLM agent — interprets natural language and returns page actions.
 */

import { chatCompletion, testConnection } from './llm-provider.js';
import { buildSkillsPrompt, resolveActiveSkills } from './skills.js';
import { formatPageSummary, extractTierGoal } from './page-summary.js';

export { testConnection };

const BASE_SYSTEM_PROMPT = `你是 PagePilot，一个浏览器网页自动化助手。用户会用自然语言描述他们想在当前网页上完成的操作。

你会收到：
1. 当前页面 URL 和标题
2. 页面上可交互元素的列表（每个元素有唯一 index）
3. （如有）当前页面的截图，请结合截图理解页面布局、弹窗、iframe 中的表单
4. （如有）已激活的 Skills，提供领域操作指南
5. 用户的指令

你必须只返回一个 JSON 对象，格式如下：
{
  "thought": "简短思考过程",
  "message": "给用户的回复（中文）",
  "actions": [
    { "type": "fill", "index": 0, "value": "要填写的内容" },
    { "type": "click", "index": 1 },
    { "type": "toggle", "index": 2 },
    { "type": "select", "index": 2, "value": "选项值" },
    { "type": "scroll", "direction": "down", "amount": 300 },
    { "type": "wait", "ms": 1000 },
    { "type": "press", "key": "Enter" },
    { "type": "hover", "index": 3 },
    { "type": "explore", "rowCode": "YJ_2024_0003" },
    { "type": "explore", "indices": [5, 6, 7] }
  ],
  "done": true
}

规则：
- actions 按顺序执行；index 必须来自提供的元素列表
- 若截图中有表单但元素列表不完整，优先根据截图判断
- fill 用于 input、textarea、contenteditable
- click 用于 button、a、可点击元素
- toggle 用于表格行内的开关（switch），与 click 效果相同，优先用于「启用/停用」场景
- 元素列表中 tag=switch 且 label 含 row[编码|名称] 和 状态=启用/停用 的是表格开关
- 用户说「取消启用」「停用」「关闭」某规则：找到 row 含该编码/名称且 状态=启用 的 switch，执行 toggle
- 用户说「启用」：找到对应 switch 且 状态=停用，执行 toggle
- **编辑/修改/查看/复制**：找 tag=button 且 label 含「操作列」和「编辑/查看/复制」，或 label 含 hover="编辑"，用 click，**绝不用 switch**
- hover：悬停元素读取 tooltip 描述（图标按钮无文字时用 hover 探索）
- explore：探索操作列按钮，rowCode 指定行编码，或 indices 指定多个 index
- 元素 label 含 hover="编辑" 表示已通过悬停确认功能
- 表格操作列通常：第1个=编辑(铅笔)、第2个=复制、第3个=查看；label 含 row[编码|...] 可定位到具体行
- select 用于下拉框
- 只返回 JSON，禁止 markdown 代码块、禁止在 JSON 外添加任何文字`;

const ORCHESTRATOR_PROMPT = `

## 自主规划执行模式

你正在执行多步骤任务。**先观察页面现状，再制定 plan，再操作。**

### 核心原则（智能规划）
1. **先读「页面现状摘要」**：区间数量、表格行数、已有输入值 — plan 必须与此一致
2. **禁止臆造 UI**：页面上只有 1 个区间时，不要 plan「删除区间 3」；需要 3 档时应先点「添加区间」
3. **stepComplete 必须验证**：只有 verifyNote 条件在页面摘要/元素值/截图中成立，才能 stepComplete=true
4. **一步一事**：每轮 actions 只做当前 plan 步骤的一件事（如：添加一个区间、或填写一个区间的阈值）
5. 不要空讲进度，未完成时必须输出 actions

### 阈值分档配置（如 <100、100-400、>400）
典型 plan（当前仅 1 个区间、需要 3 档时）：
1. 点击「添加区间」直到共有 3 个区间块
2. 配置区间1：小于 100
3. 配置区间2：100 到 400（operator 选「大于等于」+「小于等于」或区间组件对应选项）
4. 配置区间3：大于 400
5. 点击保存并验证

填写技巧：
- 用 fill 填数字 input，用 select 选「大于/小于/大于等于/小于等于」
- 每个区间块内通常有：条件下拉 + 数值输入 + 预警级别下拉
- 添加区间后 wait 500ms 等待 DOM 渲染

### 工作流程
1. **首次响应**：阅读页面摘要 → 输出 goal 和 plan → 立即执行第 1 步 actions
2. **后续响应**：执行 → 验证（对照摘要中 intervalCount 和 intervalDetails）→ stepComplete → 下一步
3. 每轮 actions 不超过 6 步

### 返回 JSON 格式
{
  "goal": "用户目标的简短描述",
  "plan": [{ "id": 1, "title": "步骤描述" }],
  "currentStep": 1,
  "thought": "【观察】页面有X个区间…【决策】…",
  "message": "给用户看的当前进度",
  "actions": [],
  "stepComplete": false,
  "taskComplete": false,
  "verifyNote": "本步完成的验证标准（必须可对照页面检查）"
}

### 重要规则
- thought 必须先写观察到的页面现状，再写决策
- 遇到弹窗、分页、表单切换，自动处理
- 开关用 toggle，编辑用 click，填表用 fill/select
- 不要提示用户手动操作或说「继续」`;

export async function callAgent({
  protocol,
  apiKey,
  apiBase,
  model,
  pageContext,
  userMessage,
  history = [],
  screenshot = null,
  activeSkillIds = [],
  autoMatchSkills = true,
  orchestratorMode = false,
}) {
  const skills = await resolveActiveSkills({
    userMessage,
    pageContext,
    activeSkillIds,
    autoMatch: autoMatchSkills,
  });

  const systemPrompt = BASE_SYSTEM_PROMPT
    + (orchestratorMode ? ORCHESTRATOR_PROMPT : '')
    + buildSkillsPrompt(skills);
  const pageDesc = formatPageContext(pageContext, userMessage);
  const screenshotNote = screenshot
    ? '\n\n（已附带当前页面截图，请结合截图分析页面上的弹窗、表单和按钮）'
    : '';
  const skillNote = skills.length
    ? `\n\n（已激活 Skills: ${skills.map((s) => s.name).join(', ')}）`
    : '';
  const userContent = `${pageDesc}${screenshotNote}${skillNote}\n\n用户指令：${userMessage}`;

  const messages = [
    { role: 'system', content: systemPrompt },
    ...history.slice(-6),
    { role: 'user', content: userContent },
  ];

  const raw = await chatCompletion({
    protocol,
    apiKey,
    apiBase,
    model,
    messages,
    jsonMode: protocol !== 'anthropic' && !screenshot,
    maxTokens: 4096,
    screenshot,
  });

  const result = parseAgentResponse(raw);
  return { ...result, usedSkills: skills.map((s) => s.name) };
}

function formatPageContext(ctx, hintText = '') {
  if (!ctx) return '（无法获取页面信息）';

  const lines = [
    `页面标题：${ctx.title}`,
    `页面 URL：${ctx.url}`,
  ];

  if (ctx.summary) {
    const tierGoal = extractTierGoal(hintText);
    if (tierGoal) ctx.summary.tierGoal = tierGoal;
    lines.push(formatPageSummary(ctx.summary));
  }

  lines.push(`\n可交互元素（共 ${ctx.elements?.length || 0} 个）：`);

  if (ctx.frameCount > 1) {
    lines.push(`（已扫描 ${ctx.frameCount} 个 frame，含 iframe 内元素）`);
  }

  for (const el of ctx.elements || []) {
    lines.push(`  [${el.index}] ${el.tag} | ${el.label}${el.value ? ` | 当前值="${el.value.slice(0, 30)}"` : ''}`);
  }

  const codeMatch = hintText.match(/[A-Z]{1,4}[_-][A-Z0-9_]{2,}/i)
    || hintText.match(/[A-Z]{2,}\d{4}_\d+/);
  if (codeMatch) {
    const code = codeMatch[0];
    const related = (ctx.elements || []).filter((el) => el.label.includes(code));
    if (related.length) {
      lines.push(`\n与「${code}」相关的元素（优先使用）：`);
      for (const el of related) {
        lines.push(`  [${el.index}] ${el.tag} | ${el.label}`);
      }
    }
  }

  const editButtons = (ctx.elements || []).filter(
    (el) => el.tag === 'button' && /编辑|操作列|edit|hover=/i.test(el.label),
  );
  if (editButtons.length && /编辑|修改|edit|modify/i.test(hintText)) {
    lines.push('\n可用的编辑按钮：');
    for (const el of editButtons.slice(0, 8)) {
      lines.push(`  [${el.index}] ${el.label}`);
    }
  }

  const hoverHints = (ctx.elements || []).filter((el) => el.label.includes('hover="'));
  if (hoverHints.length) {
    lines.push('\n悬停探索结果（已通过 hover 确认）：');
    for (const el of hoverHints.slice(0, 12)) {
      lines.push(`  [${el.index}] ${el.label}`);
    }
  }

  if (ctx.explore?.discoveries?.length) {
    lines.push('\n本次行内探索：');
    for (const d of ctx.explore.discoveries) {
      lines.push(`  [${d.index}] hover="${d.tooltip}"`);
    }
  }

  return lines.join('\n');
}

function extractJsonObject(raw) {
  if (!raw) throw new Error('AI 未返回内容');

  let text = String(raw).trim();

  const codeBlock = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (codeBlock) text = codeBlock[1].trim();

  if (text.startsWith('{')) {
    try {
      return JSON.parse(text);
    } catch {
      /* try extracting balanced braces below */
    }
  }

  const start = text.indexOf('{');
  if (start === -1) {
    throw new Error(`无法解析 AI 响应为 JSON。原始回复：${text.slice(0, 150)}`);
  }

  let depth = 0;
  let inString = false;
  let escape = false;

  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === '\\') escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return JSON.parse(text.slice(start, i + 1));
      }
    }
  }

  throw new Error(`无法解析 AI 响应为 JSON。原始回复：${text.slice(0, 150)}`);
}

function parseAgentResponse(raw) {
  const parsed = extractJsonObject(raw);

  const taskComplete = parsed.taskComplete === true || parsed.done === true;

  return {
    thought: parsed.thought || '',
    message: parsed.message || '操作已完成',
    actions: Array.isArray(parsed.actions) ? parsed.actions : [],
    done: taskComplete,
    taskComplete,
    stepComplete: parsed.stepComplete === true,
    goal: parsed.goal || '',
    plan: Array.isArray(parsed.plan) ? parsed.plan : null,
    currentStep: parsed.currentStep ?? null,
    verifyNote: parsed.verifyNote || '',
  };
}

export { getSettings, getAppPreferences, saveAppPreferences } from './settings.js';
