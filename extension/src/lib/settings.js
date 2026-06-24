/**
 * 多模型配置管理 — 参考 CC Switch 的配置切换模式
 */

/** @typedef {{ id: string, name: string, protocol: 'openai'|'anthropic', apiKey: string, apiBase: string, model: string }} Profile */

export const PRESETS = [
  {
    name: 'OpenAI',
    protocol: 'openai',
    apiBase: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    name: 'Anthropic / Claude',
    protocol: 'anthropic',
    apiBase: 'https://api.anthropic.com',
    model: 'claude-3-5-sonnet-20241022',
  },
  {
    name: 'DeepSeek',
    protocol: 'openai',
    apiBase: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
  },
  {
    name: 'Moonshot / Kimi',
    protocol: 'openai',
    apiBase: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
  },
  {
    name: '通义千问',
    protocol: 'openai',
    apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-plus',
  },
];

function uid() {
  return crypto.randomUUID();
}

function normalizeProfile(profile) {
  return {
    ...profile,
    protocol: profile.protocol === 'anthropic' ? 'anthropic' : 'openai',
  };
}

async function loadRaw() {
  return chrome.storage.sync.get({
    profiles: null,
    activeProfileId: '',
    apiKey: '',
    apiBase: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  });
}

/** 迁移旧版单配置到 profiles */
async function ensureProfiles() {
  const data = await loadRaw();
  if (Array.isArray(data.profiles) && data.profiles.length > 0) {
    const profiles = data.profiles.map(normalizeProfile);
    const needsSave = profiles.some((p, i) => p.protocol !== data.profiles[i]?.protocol);
    const state = {
      profiles,
      activeProfileId: data.activeProfileId || profiles[0].id,
    };
    if (needsSave) await chrome.storage.sync.set(state);
    return state;
  }

  const profile = normalizeProfile({
    id: uid(),
    name: data.apiKey ? '默认配置' : 'OpenAI',
    protocol: 'openai',
    apiKey: data.apiKey || '',
    apiBase: data.apiBase || 'https://api.openai.com/v1',
    model: data.model || 'gpt-4o-mini',
  });

  const state = { profiles: [profile], activeProfileId: profile.id };
  await chrome.storage.sync.set(state);
  return state;
}

export async function getProfilesState() {
  return ensureProfiles();
}

/** @returns {Promise<Profile|null>} */
export async function getActiveProfile() {
  const { profiles, activeProfileId } = await ensureProfiles();
  return profiles.find((p) => p.id === activeProfileId) || profiles[0] || null;
}

export async function getSettings() {
  const profile = await getActiveProfile();
  if (!profile) {
    return {
      protocol: 'openai',
      apiKey: '',
      apiBase: '',
      model: '',
      profileName: '',
      profileId: '',
    };
  }
  return {
    protocol: profile.protocol,
    apiKey: profile.apiKey,
    apiBase: profile.apiBase,
    model: profile.model,
    profileName: profile.name,
    profileId: profile.id,
  };
}

export async function saveProfiles(profiles, activeProfileId) {
  await chrome.storage.sync.set({
    profiles: profiles.map(normalizeProfile),
    activeProfileId,
  });
}

export async function setActiveProfile(profileId) {
  const { profiles } = await ensureProfiles();
  if (!profiles.some((p) => p.id === profileId)) {
    throw new Error('配置不存在');
  }
  await chrome.storage.sync.set({ activeProfileId: profileId });
}

export function createProfile(partial = {}) {
  return normalizeProfile({
    id: uid(),
    name: partial.name || '新配置',
    protocol: partial.protocol || 'openai',
    apiKey: partial.apiKey || '',
    apiBase: partial.apiBase || 'https://api.openai.com/v1',
    model: partial.model || 'gpt-4o-mini',
  });
}

export function avatarText(name) {
  const trimmed = (name || '?').trim();
  if (/[\u4e00-\u9fff]/.test(trimmed)) return trimmed.slice(0, 2);
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return trimmed.slice(0, 2).toUpperCase();
}

export function avatarColor(name) {
  const colors = ['#6366f1', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#3b82f6', '#14b8a6'];
  let hash = 0;
  for (const c of name || '') hash = c.charCodeAt(0) + ((hash << 5) - hash);
  return colors[Math.abs(hash) % colors.length];
}

export async function getAppPreferences() {
  return chrome.storage.sync.get({
    activeSkillIds: [],
    autoMatchSkills: true,
  });
}

export async function saveAppPreferences(prefs) {
  await chrome.storage.sync.set(prefs);
}
