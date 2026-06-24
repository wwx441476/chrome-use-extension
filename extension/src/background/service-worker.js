import { getSettings, testConnection, getAppPreferences } from '../lib/agent.js';
import { runAutonomousTask } from '../lib/orchestrator.js';
import { getProfilesState, setActiveProfile, saveAppPreferences } from '../lib/settings.js';
import { captureTabScreenshot } from '../lib/screenshot.js';
import { getAllSkills, importSkillMarkdown, deleteCustomSkill } from '../lib/skills.js';
import {
  saveTaskSession,
  loadTaskSession,
  clearTaskSession,
  isResumableSession,
} from '../lib/task-session.js';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

/** @type {(() => void)|null} */
let abortCurrentTask = null;

/** @type {{
 *   tabId: number,
 *   userMessage: string,
 *   goal: string|null,
 *   plan: object[]|null,
 *   lastCheckpoint: object|null,
 * }|null} */
let activeTaskRuntime = null;

async function pauseActiveTask() {
  abortCurrentTask?.();

  const stored = await loadTaskSession();
  const runtime = activeTaskRuntime;

  const base = runtime?.lastCheckpoint || stored;
  if (!base && !runtime?.plan && !stored?.plan) return;

  await saveTaskSession({
    userMessage: runtime?.userMessage || base?.userMessage || stored?.userMessage || '',
    goal: runtime?.goal || base?.goal || stored?.goal || '',
    plan: runtime?.plan || base?.plan || stored?.plan || null,
    executionLog: base?.executionLog || stored?.executionLog || [],
    iteration: base?.iteration ?? stored?.iteration ?? 0,
    emptyRounds: base?.emptyRounds ?? stored?.emptyRounds ?? 0,
    exploredCode: base?.exploredCode || stored?.exploredCode || '',
    finalMessage: base?.finalMessage || stored?.finalMessage || '',
    tabId: runtime?.tabId ?? stored?.tabId ?? null,
    paused: true,
  });
}

function trackTaskProgress(event, tabId, userMessage) {
  if (!activeTaskRuntime) {
    activeTaskRuntime = { tabId, userMessage, goal: null, plan: null, lastCheckpoint: null };
  }
  if (event.goal) activeTaskRuntime.goal = event.goal;
  if (event.plan) activeTaskRuntime.plan = event.plan;
  if (event.checkpoint) activeTaskRuntime.lastCheckpoint = event.checkpoint;
}

const RESTRICTED_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'chrome-devtools://',
  'edge://',
  'about:',
  'devtools://',
  'view-source:',
];

function assertTabAccessible(tab) {
  const url = tab.url || '';
  if (!url || url === 'about:blank') {
    throw new Error('当前标签页为空，请先打开要操控的网页（http/https）');
  }

  for (const prefix of RESTRICTED_PREFIXES) {
    if (url.startsWith(prefix)) {
      throw new Error(
        '无法操控浏览器内部页面。请切换到普通网站（如登录页），再在侧边栏发送指令',
      );
    }
  }

  if (url.startsWith('file://')) {
    throw new Error(
      '无法访问本地文件页面。请在 chrome://extensions 中为本扩展开启「允许访问文件网址」',
    );
  }

  if (!/^https?:\/\//i.test(url)) {
    throw new Error(`不支持操控此类型页面：${url.split(':')[0] || 'unknown'}`);
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error('找不到当前标签页');
  assertTabAccessible(tab);
  return tab;
}

async function injectContentScript(tabId) {
  const files = chrome.runtime.getManifest().content_scripts?.[0]?.js ?? [];
  if (!files.length) {
    throw new Error('Content script 未配置，请刷新页面后重试');
  }

  try {
    await chrome.scripting.executeScript({ target: { tabId }, files });
  } catch (err) {
    const msg = err?.message || String(err);
    if (msg.includes('Cannot access contents')) {
      throw new Error(
        '无法访问当前页面内容。请确认：1) 当前标签页是普通 http/https 网站；2) 不是扩展设置页本身；3) 本地文件页需开启「允许访问文件网址」',
      );
    }
    throw err;
  }
}

async function sendToContent(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await injectContentScript(tabId);
    return chrome.tabs.sendMessage(tabId, message);
  }
}

async function scanPage(tabId, options = {}) {
  const res = await sendToContent(tabId, { type: 'SCAN_PAGE', ...options });
  if (!res?.ok) throw new Error(res?.error || '页面扫描失败');
  const data = res.data || {};
  if (res.explore) data.explore = res.explore;
  return data;
}

async function executeActions(tabId, actions) {
  const res = await sendToContent(tabId, { type: 'EXECUTE_ACTIONS', actions });
  if (!res?.ok) throw new Error(res?.error || '操作执行失败');
  return res;
}

async function exploreRowPrep(tabId, { rowCode, rowIndex } = {}) {
  const res = await sendToContent(tabId, {
    type: 'EXPLORE_ROW_PREP',
    rowCode: rowCode || null,
    rowIndex: rowIndex ?? 0,
  });
  if (!res?.ok) throw new Error(res?.error || '探索准备失败');
  return res;
}

async function exploreRowStep(tabId, stepIndex) {
  return sendToContent(tabId, { type: 'EXPLORE_ROW_STEP', stepIndex });
}

async function exploreRowFinish(tabId) {
  return sendToContent(tabId, { type: 'EXPLORE_ROW_FINISH' });
}

async function runAgentTask({
  userMessage,
  history,
  tabId,
  screenshot,
  activeSkillIds,
  autoMatchSkills,
  onProgress,
  resumeState = null,
  shouldAbort = null,
  continuationHint = '',
}) {
  const settings = await getSettings();
  if (!settings.apiKey) {
    throw new Error('请先在设置中添加模型配置并填写 API Key');
  }

  const effectiveUserMessage = resumeState?.userMessage || userMessage;

  let finalResult = {
    message: '',
    goal: effectiveUserMessage,
    plan: resumeState?.plan || null,
    taskComplete: false,
    paused: false,
    executionLog: resumeState?.executionLog || [],
    usedScreenshot: Boolean(screenshot),
    usedSkills: [],
  };

  let lastCheckpoint = resumeState || null;

  const task = runAutonomousTask({
    tabId,
    userMessage: effectiveUserMessage,
    settings,
    screenshot: resumeState ? null : screenshot,
    activeSkillIds,
    autoMatchSkills,
    scanPage,
    executeActions,
    exploreRowPrep,
    exploreRowStep,
    exploreRowFinish,
    resumeState,
    shouldAbort,
    continuationHint,
    captureScreenshot: async (id) => {
      const tab = await chrome.tabs.get(id);
      return captureTabScreenshot(tab.windowId);
    },
  });

  for await (const event of task) {
    if (onProgress) onProgress(event);

    if (event.checkpoint) {
      lastCheckpoint = event.checkpoint;
      await saveTaskSession({
        ...event.checkpoint,
        tabId,
        paused: false,
      });
    }

    if (event.type === 'plan' && event.plan) {
      lastCheckpoint = {
        ...(lastCheckpoint || {}),
        userMessage: effectiveUserMessage,
        goal: event.goal || lastCheckpoint?.goal || effectiveUserMessage,
        plan: event.plan,
        executionLog: lastCheckpoint?.executionLog || [],
        iteration: lastCheckpoint?.iteration || 0,
        emptyRounds: lastCheckpoint?.emptyRounds || 0,
        exploredCode: lastCheckpoint?.exploredCode || '',
        finalMessage: event.message || lastCheckpoint?.finalMessage || '',
      };
      await saveTaskSession({
        ...lastCheckpoint,
        tabId,
        paused: false,
      });
    }

    if (event.type === 'paused') {
      finalResult = {
        ...finalResult,
        message: event.message || '任务已暂停',
        goal: event.goal || finalResult.goal,
        plan: event.plan || finalResult.plan,
        taskComplete: false,
        paused: true,
        session: event.checkpoint || lastCheckpoint,
      };
      await saveTaskSession({
        ...(event.checkpoint || lastCheckpoint),
        tabId,
        paused: true,
      });
      break;
    }

    if (event.type === 'complete' || event.type === 'max_iterations') {
      finalResult = {
        ...finalResult,
        message: event.message || finalResult.message,
        goal: event.goal || finalResult.goal,
        plan: event.plan || finalResult.plan,
        taskComplete: event.type === 'complete',
        paused: false,
        executionLog: event.executionLog || finalResult.executionLog,
      };
      if (event.type === 'complete') {
        await clearTaskSession();
      }
    } else if (event.type === 'stuck') {
      finalResult = {
        ...finalResult,
        message: event.message || finalResult.message,
        plan: event.plan || finalResult.plan,
        taskComplete: false,
        paused: false,
      };
    } else if (event.type === 'plan') {
      finalResult.goal = event.goal || finalResult.goal;
      finalResult.plan = event.plan || finalResult.plan;
      finalResult.message = event.message || finalResult.message;
    } else if (event.message) {
      finalResult.message = event.message;
    }
    if (event.plan) finalResult.plan = event.plan;
  }

  return finalResult;
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'pagepilot-task') return;

  port.onMessage.addListener((msg) => {
    if (msg.type !== 'RUN_TASK') return;

    let aborted = false;
    abortCurrentTask = () => { aborted = true; };

    (async () => {
      try {
        const tab = msg.tabId
          ? { id: msg.tabId }
          : await getActiveTab();

        if (msg.tabId) {
          const fullTab = await chrome.tabs.get(msg.tabId);
          assertTabAccessible(fullTab);
        }

        const prefs = await getAppPreferences();
        const activeSkillIds = msg.activeSkillIds ?? prefs.activeSkillIds ?? [];
        const autoMatchSkills = msg.autoMatchSkills ?? prefs.autoMatchSkills ?? true;

        let resumeState = null;
        if (msg.resume) {
          const session = await loadTaskSession();
          if (!isResumableSession(session)) {
            throw new Error('没有可继续的暂停任务');
          }
          if (!session.paused) {
            await saveTaskSession({ ...session, paused: true });
          }
          resumeState = session;
        }

        const incomingMessage = typeof msg.userMessage === 'string' ? msg.userMessage.trim() : '';

        activeTaskRuntime = {
          tabId: tab.id,
          userMessage: resumeState?.userMessage || incomingMessage,
          goal: resumeState?.goal || null,
          plan: resumeState?.plan || null,
          lastCheckpoint: resumeState || null,
        };

        const continuationHint = msg.resume && incomingMessage
          && !/^(继续|继续执行|resume)$/i.test(incomingMessage)
          ? incomingMessage
          : '';

        const result = await runAgentTask({
          userMessage: incomingMessage || resumeState?.userMessage || '',
          history: msg.history || [],
          tabId: tab.id,
          screenshot: msg.screenshot || null,
          activeSkillIds,
          autoMatchSkills,
          resumeState,
          shouldAbort: () => aborted,
          continuationHint,
          onProgress: (event) => {
            trackTaskProgress(event, tab.id, activeTaskRuntime.userMessage);
            try {
              port.postMessage({ ok: true, event });
            } catch {
              /* port closed */
            }
          },
        });

        activeTaskRuntime = null;
        try {
          port.postMessage({ ok: true, done: true, result });
        } catch {
          /* port closed */
        }
      } catch (err) {
        try {
          port.postMessage({ ok: false, done: true, error: err.message });
        } catch {
          /* port closed */
        }
      } finally {
        abortCurrentTask = null;
      }
    })();
  });

  port.onDisconnect.addListener(() => {
    pauseActiveTask().finally(() => {
      abortCurrentTask = null;
      activeTaskRuntime = null;
    });
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'STOP_TASK' || msg.type === 'PAUSE_TASK') {
        await pauseActiveTask();
        sendResponse({ ok: true });
      } else if (msg.type === 'GET_TASK_SESSION') {
        sendResponse({ ok: true, session: await loadTaskSession() });
      } else if (msg.type === 'CLEAR_TASK_SESSION') {
        await clearTaskSession();
        sendResponse({ ok: true });
      } else if (msg.type === 'RUN_TASK') {
        const tab = msg.tabId
          ? { id: msg.tabId }
          : await getActiveTab();

        if (msg.tabId) {
          const fullTab = await chrome.tabs.get(msg.tabId);
          assertTabAccessible(fullTab);
        }

        const prefs = await getAppPreferences();
        const activeSkillIds = msg.activeSkillIds ?? prefs.activeSkillIds ?? [];
        const autoMatchSkills = msg.autoMatchSkills ?? prefs.autoMatchSkills ?? true;

        const result = await runAgentTask({
          userMessage: msg.userMessage,
          history: msg.history || [],
          tabId: tab.id,
          screenshot: msg.screenshot || null,
          activeSkillIds,
          autoMatchSkills,
        });

        sendResponse({ ok: true, result });
      } else if (msg.type === 'CAPTURE_SCREENSHOT') {
        const tab = await getActiveTab();
        const screenshot = await captureTabScreenshot(tab.windowId);
        sendResponse({ ok: true, screenshot });
      } else if (msg.type === 'GET_SETTINGS') {
        sendResponse({ ok: true, settings: await getSettings() });
      } else if (msg.type === 'TEST_CONNECTION') {
        const result = await testConnection(msg.config || await getSettings());
        sendResponse({ ok: true, result });
      } else if (msg.type === 'GET_PROFILES') {
        sendResponse({ ok: true, state: await getProfilesState() });
      } else if (msg.type === 'SET_ACTIVE_PROFILE') {
        await setActiveProfile(msg.profileId);
        sendResponse({ ok: true, settings: await getSettings() });
      } else if (msg.type === 'GET_PREFERENCES') {
        sendResponse({ ok: true, prefs: await getAppPreferences() });
      } else if (msg.type === 'SAVE_PREFERENCES') {
        await saveAppPreferences(msg.prefs || {});
        sendResponse({ ok: true });
      } else if (msg.type === 'GET_SKILLS') {
        sendResponse({ ok: true, skills: await getAllSkills() });
      } else if (msg.type === 'IMPORT_SKILL') {
        const skill = await importSkillMarkdown(msg.content || '');
        sendResponse({ ok: true, skill });
      } else if (msg.type === 'DELETE_SKILL') {
        await deleteCustomSkill(msg.skillId);
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false, error: '未知消息' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }
  })();
  return true;
});
