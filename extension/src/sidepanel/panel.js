const chatEl = document.getElementById('chat');
const inputEl = document.getElementById('input');
const sendBtn = document.getElementById('sendBtn');
const stopBtn = document.getElementById('stopBtn');
const resumeBar = document.getElementById('resumeBar');
const resumeSummary = document.getElementById('resumeSummary');
const resumeBtn = document.getElementById('resumeBtn');
const discardBtn = document.getElementById('discardBtn');
const settingsBtn = document.getElementById('settingsBtn');
const modelSwitch = document.getElementById('modelSwitch');
const modelMenu = document.getElementById('modelMenu');
const activeModelName = document.getElementById('activeModelName');
const captureBtn = document.getElementById('captureBtn');
const composerEl = document.getElementById('composer');
const dropOverlay = document.getElementById('dropOverlay');
const chatDropHint = document.getElementById('chatDropHint');
const attachmentsEl = document.getElementById('attachments');
const skillsToggle = document.getElementById('skillsToggle');
const skillsPanel = document.getElementById('skillsPanel');
const activeSkillCount = document.getElementById('activeSkillCount');

/** @type {{role: string, content: string}[]} */
let history = [];
let busy = false;
/** @type {import('../lib/skills.js').Skill[]} */
let allSkills = [];
let activeSkillIds = [];
let autoMatchSkills = true;
/** @type {string|null} */
let attachedScreenshot = null;
let dragCounter = 0;
/** @type {chrome.runtime.Port|null} */
let activeTaskPort = null;
/** @type {HTMLElement|null} */
let activeProgressEl = null;

const RESUME_PATTERN = /^(继续|继续执行|resume)$/i;

function appendMessage(role, content, extra = '', screenshot = null) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;

  if (screenshot) {
    const img = document.createElement('img');
    img.className = 'msg-screenshot';
    img.src = screenshot;
    img.alt = '截图';
    div.appendChild(img);
  }

  const textEl = document.createElement('span');
  textEl.textContent = content;
  div.appendChild(textEl);

  if (extra) {
    const actionsEl = document.createElement('div');
    actionsEl.className = 'actions';
    actionsEl.textContent = extra;
    div.appendChild(actionsEl);
  }
  chatEl.appendChild(div);
  chatEl.scrollTop = chatEl.scrollHeight;
  return div;
}

function showWelcome() {
  chatEl.innerHTML = `
    <div class="welcome">
      <h2>👋 欢迎使用 PagePilot</h2>
      <p>点击 📷 截取页面，或拖放/粘贴图片到输入框。<br/>
      支持 <em>⚡ Skills</em> 和 <em>@skill-name</em> 调用。</p>
    </div>
  `;
}

function showTyping() {
  const div = document.createElement('div');
  div.className = 'msg assistant';
  div.id = 'typing-indicator';
  div.innerHTML = '<div class="typing"><span></span><span></span><span></span></div>';
  chatEl.appendChild(div);
  chatEl.scrollTop = chatEl.scrollHeight;
}

function hideTyping() {
  document.getElementById('typing-indicator')?.remove();
}

function formatActions(result) {
  const parts = [];
  if (result.usedScreenshot) parts.push('📷 已附加截图');
  if (result.usedSkills?.length) parts.push(`⚡ ${result.usedSkills.join(', ')}`);
  if (result.taskComplete) parts.push('✅ 任务完成');
  return parts.join(' · ');
}

function formatStatusPrefix(type) {
  if (type === 'executing') return '⚡ ';
  if (type === 'step_done') return '✓ ';
  if (type === 'recovery') return '🔄 ';
  if (type === 'step_error') return '⚠ ';
  if (type === 'exploring' || type === 'explored' || type === 'explored_step') return '🔍 ';
  if (type === 'resumed') return '▶ ';
  return '';
}

function renderPlanSteps(plan) {
  if (!plan?.length) return '';
  return plan.map((step) => {
    let icon = '○';
    let cls = 'pending';
    if (step.status === 'done') {
      icon = '✓';
      cls = 'done';
    } else if (step.status === 'in_progress') {
      icon = '→';
      cls = 'active';
    }
    return `<li class="task-step ${cls}"><span class="step-icon">${icon}</span><span class="step-title">${step.title}</span></li>`;
  }).join('');
}

function createTaskProgressMessage() {
  const div = document.createElement('div');
  div.className = 'msg assistant task-progress task-progress--planning';
  div.innerHTML = `
    <div class="task-planning-row">
      <div class="task-meter" aria-hidden="true"><div class="meter-disc"></div></div>
      <div class="task-line">
        <span class="task-planning-text">正在分析任务并制定执行计划</span><span class="task-dots" aria-hidden="true"><span>.</span><span>.</span><span>.</span></span>
      </div>
    </div>
    <div class="task-detail hidden">
      <div class="task-goal hidden"></div>
      <ul class="task-steps"></ul>
      <div class="task-status"><span class="task-status-text"></span></div>
    </div>
  `;
  chatEl.appendChild(div);
  chatEl.scrollTop = chatEl.scrollHeight;
  return div;
}

function setPlanningText(el, text, { running = true } = {}) {
  if (!el) return;
  const textEl = el.querySelector('.task-planning-text');
  const dotsEl = el.querySelector('.task-dots');
  if (textEl) textEl.textContent = text;
  if (dotsEl) dotsEl.classList.toggle('hidden', !running);
}

function setDetailStatusText(el, text) {
  if (!el) return;
  const statusText = el.querySelector('.task-detail .task-status-text');
  if (statusText) statusText.textContent = text;
}

function shouldUseDetailMode(event) {
  if (event.type === 'plan') return true;
  if (event.type === 'resumed' && event.plan?.length) return true;
  if (event.plan?.length && !['started', 'exploring', 'explored', 'explored_step'].includes(event.type)) {
    return true;
  }
  return false;
}

function switchToDetailMode(el) {
  if (!el?.classList.contains('task-progress--planning')) return;
  el.classList.remove('task-progress--planning');
  el.querySelector('.task-planning-row')?.classList.add('hidden');
  el.querySelector('.task-detail')?.classList.remove('hidden');
}

function updateDetailProgress(el, event) {
  const goalEl = el.querySelector('.task-goal');
  const stepsEl = el.querySelector('.task-steps');

  if (event.goal && goalEl) {
    goalEl.textContent = `🎯 ${event.goal}`;
    goalEl.classList.remove('hidden');
  }

  if (event.plan?.length && stepsEl) {
    stepsEl.innerHTML = renderPlanSteps(event.plan);
  }

  if (event.message) {
    setDetailStatusText(el, `${formatStatusPrefix(event.type)}${event.message}`);
  }
}

function updateTaskProgress(el, event) {
  if (!el) return;

  if (shouldUseDetailMode(event)) {
    switchToDetailMode(el);
    updateDetailProgress(el, event);
  } else {
    setPlanningText(el, event.message || '正在分析任务并制定执行计划', { running: true });
  }

  chatEl.scrollTop = chatEl.scrollHeight;
}

function finalizeTaskProgress(el, result) {
  if (!el) return;

  switchToDetailMode(el);
  el.classList.add('task-progress--done');

  const goalEl = el.querySelector('.task-goal');
  const stepsEl = el.querySelector('.task-steps');

  if (result.goal && goalEl) {
    goalEl.textContent = `🎯 ${result.goal}`;
    goalEl.classList.remove('hidden');
  }

  if (result.plan?.length && stepsEl) {
    const plan = result.plan.map((step) => ({
      ...step,
      status: step.status === 'done' || result.taskComplete ? 'done' : step.status,
    }));
    stepsEl.innerHTML = renderPlanSteps(plan);
  }

  let icon = '⚠️';
  let suffix = '';
  if (result.taskComplete) icon = '✅';
  else if (result.paused) {
    icon = '⏸';
    suffix = ' · 点击「继续」恢复';
  }
  setDetailStatusText(el, `${icon} ${result.message || '执行结束'}${suffix}`);

  if (formatActions(result)) {
    const actionsEl = document.createElement('div');
    actionsEl.className = 'actions';
    actionsEl.textContent = formatActions(result);
    el.querySelector('.task-detail')?.appendChild(actionsEl);
  }

  chatEl.scrollTop = chatEl.scrollHeight;
}

function setTaskRunning(running) {
  busy = running;
  sendBtn.classList.toggle('hidden', running);
  stopBtn.classList.toggle('hidden', !running);
  captureBtn.disabled = running;
}

function runTaskWithProgress(payload) {
  return new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name: 'pagepilot-task' });
    activeTaskPort = port;
    let progressEl = activeProgressEl;

    port.onMessage.addListener((msg) => {
      if (!msg.ok) {
        reject(new Error(msg.error || '执行失败'));
        port.disconnect();
        return;
      }

      if (msg.event) {
        if (!progressEl && msg.event.type !== 'resumed') {
          hideTyping();
          progressEl = createTaskProgressMessage();
          activeProgressEl = progressEl;
        }
        if (progressEl) updateTaskProgress(progressEl, msg.event);
        if (msg.event.type === 'resumed' && !progressEl) {
          hideTyping();
          progressEl = createTaskProgressMessage();
          activeProgressEl = progressEl;
          updateTaskProgress(progressEl, msg.event);
        }
      }

      if (msg.done) {
        if (progressEl && msg.result) {
          finalizeTaskProgress(progressEl, msg.result);
        }
        activeTaskPort = null;
        activeProgressEl = null;
        resolve(msg.result);
        port.disconnect();
      }
    });

    port.onDisconnect.addListener(() => {
      activeTaskPort = null;
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message || '连接中断'));
      }
    });

    port.postMessage({ type: 'RUN_TASK', ...payload });
  });
}

async function stopCurrentTask() {
  await chrome.runtime.sendMessage({ type: 'PAUSE_TASK' });
  activeTaskPort?.disconnect();
  activeTaskPort = null;
}

async function loadTaskSession() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_TASK_SESSION' });
  return res?.ok ? res.session : null;
}

function renderResumeBar(session) {
  if (!session?.paused && !(session?.plan?.some((s) => s.status !== 'done'))) {
    resumeBar.classList.add('hidden');
    return;
  }

  const activeStep = session.plan?.find((s) => s.status === 'in_progress')
    || session.plan?.find((s) => s.status === 'pending');
  const stepText = activeStep ? ` · 当前：${activeStep.title}` : '';
  resumeSummary.textContent = `${(session.goal || session.userMessage || '').slice(0, 40)}${stepText}`;
  resumeBar.classList.remove('hidden');
}

async function refreshResumeBar() {
  const session = await loadTaskSession();
  renderResumeBar(session);
}

async function resumePausedTask(extraMessage = '') {
  if (busy) return;

  const hint = typeof extraMessage === 'string' ? extraMessage.trim() : '';

  const session = await loadTaskSession();
  const canResume = session?.paused
    || (session?.plan?.length && session.plan.some((s) => s.status !== 'done'));

  if (!canResume) {
    appendMessage('system', '没有可继续的暂停任务');
    return;
  }

  if (!session.paused) {
    await chrome.runtime.sendMessage({ type: 'PAUSE_TASK' });
  }

  if (chatEl.querySelector('.welcome')) chatEl.innerHTML = '';

  const userText = hint || '继续';
  appendMessage('user', userText);
  appendMessage('system', '▶ 正在从上次中断处继续…');

  busy = true;
  setTaskRunning(true);

  try {
    const result = await runTaskWithProgress({
      resume: true,
      userMessage: hint || undefined,
      history,
      activeSkillIds,
      autoMatchSkills,
    });

    history.push({ role: 'user', content: userText });
    history.push({ role: 'assistant', content: result.message || '任务已完成' });
    if (history.length > 12) history = history.slice(-12);
    await refreshResumeBar();
  } catch (err) {
    appendMessage('error', err.message || '继续执行失败');
    await refreshResumeBar();
  } finally {
    setTaskRunning(false);
    inputEl.focus();
  }
}

async function discardPausedTask() {
  await chrome.runtime.sendMessage({ type: 'CLEAR_TASK_SESSION' });
  resumeBar.classList.add('hidden');
  appendMessage('system', '已放弃未完成任务');
}

async function savePrefs(partial) {
  await chrome.runtime.sendMessage({ type: 'SAVE_PREFERENCES', prefs: partial });
}

function updateSkillCount() {
  activeSkillCount.textContent = String(activeSkillIds.length);
}

function renderAttachment() {
  if (!attachedScreenshot) {
    attachmentsEl.classList.add('hidden');
    attachmentsEl.innerHTML = '';
    return;
  }

  attachmentsEl.classList.remove('hidden');
  attachmentsEl.innerHTML = `
    <div class="attachment-chip">
      <img src="${attachedScreenshot}" alt="页面截图" />
      <button type="button" class="attachment-remove" title="移除">×</button>
    </div>
  `;
  attachmentsEl.querySelector('.attachment-remove').addEventListener('click', () => {
    attachedScreenshot = null;
    renderAttachment();
  });
}

function attachImageFromFile(file) {
  if (!file?.type?.startsWith('image/')) return false;
  const reader = new FileReader();
  reader.onload = () => {
    attachedScreenshot = reader.result;
    renderAttachment();
    inputEl.focus();
  };
  reader.readAsDataURL(file);
  return true;
}

function extractImageFromDataTransfer(dt) {
  if (!dt) return null;
  if (dt.files?.length) {
    for (const file of dt.files) {
      if (file.type.startsWith('image/')) return file;
    }
  }
  return null;
}

function hasImageInTransfer(dt) {
  if (!dt) return false;
  const types = [...(dt.types || [])];
  if (types.includes('Files')) return true;
  return Boolean(extractImageFromDataTransfer(dt));
}

function setDragActive(active) {
  composerEl.classList.toggle('drag-over', active);
  chatEl.classList.toggle('drag-over', active);
  dropOverlay.classList.toggle('hidden', !active);
  chatDropHint.classList.toggle('hidden', !active);
}

function setupDragDrop(el) {
  el.addEventListener('dragenter', (e) => {
    if (!hasImageInTransfer(e.dataTransfer)) return;
    e.preventDefault();
    dragCounter += 1;
    setDragActive(true);
  });

  el.addEventListener('dragover', (e) => {
    if (!hasImageInTransfer(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });

  el.addEventListener('dragleave', () => {
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) setDragActive(false);
  });

  el.addEventListener('drop', (e) => {
    e.preventDefault();
    dragCounter = 0;
    setDragActive(false);
    const file = extractImageFromDataTransfer(e.dataTransfer);
    if (file) attachImageFromFile(file);
  });
}

async function captureScreenshot() {
  captureBtn.disabled = true;
  captureBtn.classList.add('capturing');
  try {
    const res = await chrome.runtime.sendMessage({ type: 'CAPTURE_SCREENSHOT' });
    if (!res?.ok) throw new Error(res?.error || '截图失败');
    attachedScreenshot = res.screenshot;
    renderAttachment();
    inputEl.focus();
  } catch (err) {
    appendMessage('error', err.message || '截图失败');
  } finally {
    captureBtn.disabled = false;
    captureBtn.classList.remove('capturing');
  }
}

function autoResizeInput() {
  inputEl.style.height = 'auto';
  inputEl.style.height = `${Math.min(inputEl.scrollHeight, 120)}px`;
}

function renderSkillsPanel() {
  skillsPanel.innerHTML = `
    <label class="skills-auto">
      <input type="checkbox" id="autoMatchSkills" ${autoMatchSkills ? 'checked' : ''} />
      <span>自动匹配 Skill（根据页面和指令）</span>
    </label>
  `;

  skillsPanel.querySelector('#autoMatchSkills').addEventListener('change', async (e) => {
    autoMatchSkills = e.target.checked;
    await savePrefs({ autoMatchSkills });
  });

  for (const skill of allSkills) {
    const row = document.createElement('label');
    row.className = 'skill-item';
    const checked = activeSkillIds.includes(skill.id);
    row.innerHTML = `
      <input type="checkbox" data-id="${skill.id}" ${checked ? 'checked' : ''} />
      <div class="skill-item-info">
        <div class="skill-item-name">${skill.name}</div>
        <div class="skill-item-desc">${skill.description || ''}</div>
      </div>
      <span class="skill-item-tag">${skill.source === 'custom' ? '自定义' : '内置'}</span>
    `;
    row.querySelector('input').addEventListener('change', async (e) => {
      const id = e.target.dataset.id;
      if (e.target.checked) {
        if (!activeSkillIds.includes(id)) activeSkillIds.push(id);
      } else {
        activeSkillIds = activeSkillIds.filter((x) => x !== id);
      }
      updateSkillCount();
      await savePrefs({ activeSkillIds });
    });
    skillsPanel.appendChild(row);
  }
}

async function loadSkills() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_SKILLS' });
  if (res?.ok) {
    allSkills = res.skills || [];
    renderSkillsPanel();
  }
}

async function sendMessage(text) {
  const message = text.trim();
  const screenshotForSend = attachedScreenshot;

  if (RESUME_PATTERN.test(message)) {
    inputEl.value = '';
    autoResizeInput();
    await resumePausedTask();
    return;
  }

  const session = await loadTaskSession();
  const canResume = session?.paused
    || (session?.plan?.some((s) => s.status !== 'done'));
  if (canResume && busy === false && /配置|完成|继续|区间/.test(message)) {
    inputEl.value = '';
    autoResizeInput();
    await resumePausedTask(message);
    return;
  }

  if (!message && !screenshotForSend) return;
  if (busy) return;

  if (chatEl.querySelector('.welcome')) chatEl.innerHTML = '';

  appendMessage('user', message || '（附带截图）', '', screenshotForSend || null);
  inputEl.value = '';
  autoResizeInput();
  attachedScreenshot = null;
  renderAttachment();

  setTaskRunning(true);
  showTyping();

  try {
    const result = await runTaskWithProgress({
      userMessage: message || '请根据截图分析当前页面并执行合适操作',
      history,
      screenshot: screenshotForSend,
      activeSkillIds,
      autoMatchSkills,
    });

    hideTyping();

    history.push({ role: 'user', content: message || '（附带截图）' });
    history.push({ role: 'assistant', content: result.message || '任务已完成' });
    if (history.length > 12) history = history.slice(-12);
    await refreshResumeBar();
  } catch (err) {
    hideTyping();
    if (err.message !== '连接中断') {
      appendMessage('error', err.message || '未知错误');
    }
    await refreshResumeBar();
  } finally {
    setTaskRunning(false);
    inputEl.focus();
  }
}

async function handleStop() {
  if (!busy) return;
  await stopCurrentTask();
  appendMessage('system', '⏸ 任务已暂停，点击「继续」或发送「继续」恢复');
  hideTyping();
  setTaskRunning(false);
  await refreshResumeBar();
  inputEl.focus();
}

sendBtn.addEventListener('click', () => sendMessage(inputEl.value));
stopBtn.addEventListener('click', handleStop);
resumeBtn.addEventListener('click', () => resumePausedTask());
discardBtn.addEventListener('click', discardPausedTask);
captureBtn.addEventListener('click', captureScreenshot);

inputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage(inputEl.value);
  }
});

inputEl.addEventListener('input', autoResizeInput);

inputEl.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      e.preventDefault();
      attachImageFromFile(item.getAsFile());
      break;
    }
  }
});

setupDragDrop(composerEl);
setupDragDrop(chatEl);

settingsBtn.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

skillsToggle.addEventListener('click', (e) => {
  e.stopPropagation();
  skillsPanel.classList.toggle('hidden');
});

modelSwitch.addEventListener('click', (e) => {
  e.stopPropagation();
  modelMenu.classList.toggle('hidden');
});

document.addEventListener('click', () => {
  modelMenu.classList.add('hidden');
  skillsPanel.classList.add('hidden');
});

async function loadProfiles() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_PROFILES' });
  if (!res?.ok) return;

  const { profiles, activeProfileId } = res.state;
  const active = profiles.find((p) => p.id === activeProfileId) || profiles[0];
  activeModelName.textContent = active ? active.name : '未配置';

  modelMenu.innerHTML = '';
  for (const profile of profiles) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `model-menu-item${profile.id === activeProfileId ? ' active' : ''}`;
    const protocol = profile.protocol === 'anthropic' ? 'Anthropic' : 'OpenAI';
    btn.innerHTML = `${profile.name}<small>${protocol} · ${profile.model}</small>`;
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      await chrome.runtime.sendMessage({
        type: 'SET_ACTIVE_PROFILE',
        profileId: profile.id,
      });
      modelMenu.classList.add('hidden');
      loadProfiles();
    });
    modelMenu.appendChild(btn);
  }
}

document.querySelectorAll('.example-chip').forEach((chip) => {
  chip.addEventListener('click', () => {
    inputEl.value = chip.dataset.text || '';
    autoResizeInput();
    inputEl.focus();
  });
});

async function checkSettings() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_SETTINGS' });
  if (!res?.ok || !res.settings?.apiKey) {
    appendMessage('system', '⚠ 尚未配置 API Key，请点击右上角 ⚙ 添加模型配置');
    return;
  }
  activeModelName.textContent = res.settings.profileName || res.settings.model;
}

async function loadPreferences() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_PREFERENCES' });
  if (!res?.ok) return;
  const prefs = res.prefs || {};
  if (Array.isArray(prefs.activeSkillIds)) {
    activeSkillIds = prefs.activeSkillIds;
    updateSkillCount();
  }
  if (typeof prefs.autoMatchSkills === 'boolean') {
    autoMatchSkills = prefs.autoMatchSkills;
  }
}

showWelcome();
loadProfiles();
loadSkills();
loadPreferences();
checkSettings();
refreshResumeBar();
autoResizeInput();
inputEl.focus();
