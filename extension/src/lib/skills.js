/**
 * Skill 管理 — 兼容 Cursor SKILL.md 格式
 */

/** @typedef {{ id: string, name: string, description: string, body: string, source: 'builtin'|'custom' }} Skill */

const builtinModules = import.meta.glob('../../skills/**/SKILL.md', {
  query: '?raw',
  import: 'default',
  eager: true,
});

function parseSkillMarkdown(raw, id, source = 'builtin') {
  let name = id;
  let description = '';
  let body = raw;

  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (match) {
    const fm = match[1];
    body = match[2].trim();
    name = fm.match(/^name:\s*(.+)$/m)?.[1]?.trim() || id;
    const descBlock = fm.match(/^description:\s*>\s*\r?\n((?:\s+.+\r?\n?)+)/m);
    if (descBlock) {
      description = descBlock[1].replace(/^\s+/gm, ' ').trim();
    } else {
      description = fm.match(/^description:\s*(.+)$/m)?.[1]?.trim() || '';
    }
  }

  return { id, name, description, body, source };
}

export function getBuiltinSkills() {
  return Object.entries(builtinModules).map(([path, raw]) => {
    const id = path.match(/skills\/([^/]+)\/SKILL\.md$/)?.[1] || path;
    return parseSkillMarkdown(raw, id, 'builtin');
  });
}

export async function getCustomSkills() {
  const data = await chrome.storage.local.get({ customSkills: [] });
  return Array.isArray(data.customSkills) ? data.customSkills : [];
}

export async function getAllSkills() {
  const custom = await getCustomSkills();
  const builtin = getBuiltinSkills();
  const customIds = new Set(custom.map((s) => s.id));
  return [
    ...builtin.filter((s) => !customIds.has(s.id)),
    ...custom,
  ];
}

export async function saveCustomSkills(skills) {
  await chrome.storage.local.set({ customSkills: skills });
}

export async function importSkillMarkdown(raw) {
  const parsed = parseSkillMarkdown(raw, crypto.randomUUID(), 'custom');
  if (!parsed.name) throw new Error('Skill 缺少 name');
  const custom = await getCustomSkills();
  custom.push(parsed);
  await saveCustomSkills(custom);
  return parsed;
}

export async function deleteCustomSkill(skillId) {
  const custom = (await getCustomSkills()).filter((s) => s.id !== skillId);
  await saveCustomSkills(custom);
}

/** 从用户消息解析 @skill-name */
export function parseSkillMentions(message) {
  const mentions = [];
  const re = /@([a-zA-Z0-9_-]+)/g;
  let m;
  while ((m = re.exec(message)) !== null) {
    mentions.push(m[1]);
  }
  return mentions;
}

/** 根据消息和页面上下文自动匹配 skill */
export function matchSkills(skills, { userMessage = '', pageContext = null } = {}) {
  const text = [
    userMessage,
    pageContext?.title || '',
    pageContext?.url || '',
  ].join(' ').toLowerCase();

  const scored = skills.map((skill) => {
    let score = 0;
    const keywords = [
      skill.name,
      ...skill.description.split(/[\s，,、；;。.]+/),
    ].filter((k) => k.length >= 2);

    for (const kw of keywords) {
      if (text.includes(kw.toLowerCase())) score += kw.length >= 4 ? 3 : 1;
    }

    if (/登录|密码|username|password|login/.test(text) && skill.id === 'web-login') score += 5;
    if (/必填|填写|表单|fill/.test(text) && skill.id === 'form-fill') score += 5;
    if (/政务|预警|规则|admin|platform|后台/.test(text) && skill.id === 'admin-panel') score += 5;

    return { skill, score };
  });

  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((s) => s.skill);
}

export async function resolveActiveSkills({
  userMessage,
  pageContext,
  activeSkillIds = [],
  autoMatch = true,
}) {
  const all = await getAllSkills();
  const byId = new Map(all.map((s) => [s.id, s]));
  const byName = new Map(all.map((s) => [s.name, s]));

  const resolved = new Map();

  for (const id of activeSkillIds) {
    const skill = byId.get(id);
    if (skill) resolved.set(skill.id, skill);
  }

  for (const mention of parseSkillMentions(userMessage)) {
    const skill = byName.get(mention) || byId.get(mention);
    if (skill) resolved.set(skill.id, skill);
  }

  if (autoMatch) {
    for (const skill of matchSkills(all, { userMessage, pageContext })) {
      resolved.set(skill.id, skill);
    }
  }

  return [...resolved.values()];
}

export function buildSkillsPrompt(skills) {
  if (!skills?.length) return '';

  const blocks = skills.map(
    (s) => `### Skill: ${s.name}\n${s.description ? `> ${s.description}\n\n` : ''}${s.body}`,
  );

  return `\n\n## 已激活 Skills\n\n以下 Skill 提供领域知识，请严格遵循：\n\n${blocks.join('\n\n---\n\n')}`;
}
