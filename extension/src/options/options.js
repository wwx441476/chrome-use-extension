import {
  PRESETS,
  avatarColor,
  avatarText,
  createProfile,
  getProfilesState,
  saveProfiles,
  setActiveProfile,
} from '../lib/settings.js';
import { protocolLabel } from '../lib/llm-provider.js';

const profileListEl = document.getElementById('profileList');
const profileCountEl = document.getElementById('profileCount');
const form = document.getElementById('form');
const statusEl = document.getElementById('status');
const addModal = document.getElementById('addModal');
const presetChipsEl = document.getElementById('presetChips');
const addPresetsEl = document.getElementById('addPresets');

/** @type {{ profiles: import('../lib/settings.js').Profile[], activeProfileId: string }} */
let state = { profiles: [], activeProfileId: '' };
/** @type {string|null} */
let editingId = null;

const fields = {
  name: document.getElementById('name'),
  protocol: document.getElementById('protocol'),
  apiKey: document.getElementById('apiKey'),
  apiBase: document.getElementById('apiBase'),
  model: document.getElementById('model'),
};

function setStatus(text, type = '') {
  statusEl.textContent = text;
  statusEl.className = `status ${type}`;
}

function getFormData() {
  return {
    name: fields.name.value.trim() || '未命名配置',
    protocol: fields.protocol.value === 'anthropic' ? 'anthropic' : 'openai',
    apiKey: fields.apiKey.value.trim(),
    apiBase: fields.apiBase.value.trim() || 'https://api.openai.com/v1',
    model: fields.model.value.trim() || 'gpt-4o-mini',
  };
}

function fillForm(profile) {
  fields.name.value = profile.name;
  fields.protocol.value = profile.protocol === 'anthropic' ? 'anthropic' : 'openai';
  fields.apiKey.value = profile.apiKey;
  fields.apiBase.value = profile.apiBase;
  fields.model.value = profile.model;
  editingId = profile.id;
}

function applyPreset(preset) {
  if (preset.name && !fields.name.value.trim()) fields.name.value = preset.name;
  fields.protocol.value = preset.protocol === 'anthropic' ? 'anthropic' : 'openai';
  fields.apiBase.value = preset.apiBase;
  fields.model.value = preset.model;
}

function renderProfileList() {
  profileCountEl.textContent = `${state.profiles.length} 个`;
  profileListEl.innerHTML = '';

  for (const profile of state.profiles) {
    const li = document.createElement('li');
    li.className = `profile-item${profile.id === state.activeProfileId ? ' active' : ''}`;
    li.dataset.id = profile.id;

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.style.background = avatarColor(profile.name);
    avatar.textContent = avatarText(profile.name);

    const info = document.createElement('div');
    info.className = 'profile-info';
    info.innerHTML = `
      <div class="profile-name">${escapeHtml(profile.name)}</div>
      <div class="profile-url">${escapeHtml(protocolLabel(profile.protocol))} · ${escapeHtml(profile.apiBase)}</div>
    `;

    li.appendChild(avatar);
    li.appendChild(info);

    if (profile.id === state.activeProfileId) {
      const badge = document.createElement('span');
      badge.className = 'profile-badge';
      badge.textContent = '使用中';
      li.appendChild(badge);
    }

    li.addEventListener('click', () => selectProfile(profile.id));
    profileListEl.appendChild(li);
  }
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

async function selectProfile(profileId) {
  const profile = state.profiles.find((p) => p.id === profileId);
  if (!profile) return;

  state.activeProfileId = profileId;
  await setActiveProfile(profileId);
  fillForm(profile);
  renderProfileList();
  setStatus('');
}

async function load() {
  state = await getProfilesState();
  const active = state.profiles.find((p) => p.id === state.activeProfileId) || state.profiles[0];
  if (active) fillForm(active);
  renderProfileList();
  renderPresets();
}

function renderPresets() {
  presetChipsEl.innerHTML = '';
  addPresetsEl.innerHTML = '';

  for (const preset of PRESETS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = preset.name;
    chip.addEventListener('click', () => applyPreset(preset));
    presetChipsEl.appendChild(chip);

    const option = document.createElement('button');
    option.type = 'button';
    option.className = 'preset-option';
    option.innerHTML = `
      <div class="avatar" style="background:${avatarColor(preset.name)}">${avatarText(preset.name)}</div>
      <div>
        <div class="name">${escapeHtml(preset.name)}</div>
        <div class="meta">${escapeHtml(protocolLabel(preset.protocol))} · ${escapeHtml(preset.model)}</div>
      </div>
    `;
    option.addEventListener('click', () => addProfileFromPreset(preset));
    addPresetsEl.appendChild(option);
  }
}

async function persistProfiles() {
  await saveProfiles(state.profiles, state.activeProfileId);
  renderProfileList();
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const data = getFormData();

  if (!data.apiKey) {
    setStatus('请填写 API Key', 'err');
    return;
  }

  const idx = state.profiles.findIndex((p) => p.id === editingId);
  if (idx === -1) {
    setStatus('配置不存在', 'err');
    return;
  }

  state.profiles[idx] = { ...state.profiles[idx], ...data };
  await persistProfiles();
  setStatus('✓ 已保存', 'ok');
});

document.getElementById('testBtn').addEventListener('click', async () => {
  const config = getFormData();
  if (!config.apiKey) {
    setStatus('请填写 API Key', 'err');
    return;
  }

  const btn = document.getElementById('testBtn');
  btn.disabled = true;
  setStatus('正在测试连接...', 'testing');

  try {
    const res = await chrome.runtime.sendMessage({ type: 'TEST_CONNECTION', config });
    if (!res?.ok) throw new Error(res?.error || '测试失败');
    const { result } = res;
    setStatus(
      `✓ 连接成功 · ${protocolLabel(result.protocol)} · ${result.latency}ms · ${result.model}\n回复：${result.reply}`,
      'ok',
    );
  } catch (err) {
    setStatus(err.message || '测试失败', 'err');
  } finally {
    btn.disabled = false;
  }
});

document.getElementById('deleteBtn').addEventListener('click', async () => {
  if (state.profiles.length <= 1) {
    setStatus('至少保留一个配置', 'err');
    return;
  }
  if (!confirm('确定删除当前配置？')) return;

  state.profiles = state.profiles.filter((p) => p.id !== editingId);
  if (state.activeProfileId === editingId) {
    state.activeProfileId = state.profiles[0].id;
  }
  await persistProfiles();
  fillForm(state.profiles.find((p) => p.id === state.activeProfileId));
  setStatus('已删除', 'ok');
});

document.getElementById('addBtn').addEventListener('click', () => {
  addModal.classList.remove('hidden');
});

document.getElementById('addCancelBtn').addEventListener('click', () => {
  addModal.classList.add('hidden');
});

document.getElementById('addCustomBtn').addEventListener('click', () => {
  addProfileFromPreset({});
});

async function addProfileFromPreset(preset) {
  const profile = createProfile(preset);
  state.profiles.push(profile);
  state.activeProfileId = profile.id;
  await persistProfiles();
  fillForm(profile);
  addModal.classList.add('hidden');
  setStatus('已添加新配置，请填写 API Key 并测试', 'ok');
}

async function loadSkillsList() {
  const listEl = document.getElementById('skillsList');
  const res = await chrome.runtime.sendMessage({ type: 'GET_SKILLS' });
  if (!res?.ok) return;

  listEl.innerHTML = '';
  for (const skill of res.skills) {
    const li = document.createElement('li');
    li.innerHTML = `
      <div>
        <strong>${escapeHtml(skill.name)}</strong>
        <span style="color:#6b7280;font-size:11px;margin-left:6px">${skill.source === 'custom' ? '自定义' : '内置'}</span>
        <div class="skill-meta">${escapeHtml(skill.description || '')}</div>
      </div>
    `;
    if (skill.source === 'custom') {
      const delBtn = document.createElement('button');
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'DELETE_SKILL', skillId: skill.id });
        loadSkillsList();
      });
      li.appendChild(delBtn);
    }
    listEl.appendChild(li);
  }
}

document.getElementById('importSkillBtn').addEventListener('click', async () => {
  const content = document.getElementById('skillImport').value.trim();
  const statusEl = document.getElementById('skillStatus');
  if (!content) {
    statusEl.textContent = '请粘贴 SKILL.md 内容';
    statusEl.className = 'status err';
    return;
  }
  try {
    const res = await chrome.runtime.sendMessage({ type: 'IMPORT_SKILL', content });
    if (!res?.ok) throw new Error(res?.error || '导入失败');
    statusEl.textContent = `✓ 已导入 Skill: ${res.skill.name}`;
    statusEl.className = 'status ok';
    document.getElementById('skillImport').value = '';
    loadSkillsList();
  } catch (err) {
    statusEl.textContent = err.message;
    statusEl.className = 'status err';
  }
});

load();
loadSkillsList();
