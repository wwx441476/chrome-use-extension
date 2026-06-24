/**
 * Persist autonomous task state for pause / resume.
 */

const SESSION_KEY = 'pagepilot_task_session';

/** @typedef {{
 *   userMessage: string,
 *   goal: string,
 *   plan: Array<{ id: number, title: string, status: string }>|null,
 *   executionLog: object[],
 *   iteration: number,
 *   emptyRounds: number,
 *   exploredCode: string,
 *   finalMessage: string,
 *   tabId: number|null,
 *   paused: boolean,
 *   pausedAt: number,
 * }} TaskSession */

export async function saveTaskSession(session) {
  if (!session) return;
  await chrome.storage.local.set({
    [SESSION_KEY]: {
      ...session,
      pausedAt: Date.now(),
    },
  });
}

export async function loadTaskSession() {
  const data = await chrome.storage.local.get(SESSION_KEY);
  return data[SESSION_KEY] || null;
}

export async function clearTaskSession() {
  await chrome.storage.local.remove(SESSION_KEY);
}

export function buildCheckpoint(state) {
  return {
    userMessage: state.userMessage,
    goal: state.goal,
    plan: state.plan ? state.plan.map((s) => ({ ...s })) : null,
    executionLog: [...(state.executionLog || [])],
    iteration: state.iteration,
    emptyRounds: state.emptyRounds,
    exploredCode: state.exploredCode || '',
    finalMessage: state.finalMessage || '',
  };
}

/** 是否有可恢复的未完成任务 */
export function isResumableSession(session) {
  if (!session) return false;
  if (session.paused) return true;
  if (session.plan?.length && session.plan.some((s) => s.status !== 'done')) {
    return true;
  }
  return false;
}
