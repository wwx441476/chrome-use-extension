/**
 * Autonomous task orchestrator — plan → execute → verify loop.
 */

import { callAgent } from './agent.js';
import { buildCheckpoint } from './task-session.js';
import { formatPageSummary, extractTierGoal, shouldRejectStepComplete } from './page-summary.js';

const MAX_ITERATIONS = 25;
const MAX_EMPTY_ROUNDS = 8;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function extractGoalCode(text) {
  if (!text) return '';
  const match = text.match(/[A-Z]{1,4}[_-][A-Z0-9_]{2,}/i)
    || text.match(/[A-Z]{2,}\d{4}_\d+/);
  return match ? match[0] : '';
}

function tierGoalFromUser(userMessage, goal) {
  return extractTierGoal(userMessage) || extractTierGoal(goal || '');
}

export function buildOrchestratorPrompt({
  userMessage,
  goal,
  plan,
  executionLog,
  iteration,
  recoveryLevel = 0,
  pageSummary = null,
  continuationHint = '',
}) {
  const summaryBlock = pageSummary ? formatPageSummary(pageSummary) : '';
  const tierGoal = extractTierGoal(userMessage || goal || '');

  if (iteration === 1) {
    return `【新任务】请先阅读下方页面现状摘要，再制定 plan 并执行第 1 步。
${summaryBlock}
${tierGoal ? `\n用户档位要求：${tierGoal}` : ''}

规划要求：
- plan 必须与页面现状一致（区间数、按钮、已有值）
- 不要安排删除页面上不存在的区间
- 需要 N 档但区间不足 → 先「添加区间」
- 制定 plan 后立即输出第 1 步 actions

用户目标：${userMessage}`;
  }

  const planText = (plan || [])
    .map((s) => `  ${s.id}. [${s.status}] ${s.title}`)
    .join('\n') || '  （无计划）';

  const logText = executionLog
    .slice(-6)
    .map((log) => {
      const actionSummary = (log.actions || [])
        .map((a) => {
          if (a.type === 'fill') return `填写[${a.index}]`;
          if (a.type === 'click') return `点击[${a.index}]`;
          if (a.type === 'toggle') return `切换[${a.index}]`;
          if (a.type === 'hover') return `悬停[${a.index}]`;
          if (a.type === 'explore') return `探索${a.rowCode || a.indices?.join(',') || a.index}`;
          return a.type;
        })
        .join(' → ');
      const failed = log.results?.find((r) => !r.ok);
      const status = failed ? `失败: ${failed.error}` : '成功';
      return `  步骤${log.stepId ?? '?'}: ${actionSummary || '无操作'} → ${status}`;
    })
    .join('\n');

  const current = plan?.find((s) => s.status === 'in_progress')
    || plan?.find((s) => s.status === 'pending');

  let prompt = `【继续执行】先对照页面现状验证上一步，再决定下一步。
${summaryBlock}
${continuationHint ? `\n用户补充指令：${continuationHint}` : ''}

原始目标：${goal || userMessage}
${tierGoal ? `档位要求：${tierGoal}` : ''}

当前计划进度：
${planText}

当前步骤：${current ? `${current.id}. ${current.title}` : '（检查是否已全部完成）'}

最近执行记录：
${logText || '  （无）'}

请根据最新页面状态决定：
1. 当前步骤未完成 → 输出 actions 继续操作（不要只描述）
2. 验证通过（verifyNote 成立且与页面摘要一致）→ stepComplete=true
3. 全部完成 → taskComplete=true
4. 若发现 plan 与现状矛盾，调整 actions 修正，不要虚假 stepComplete`;

  if (recoveryLevel >= 1) {
    prompt += `\n\n【强制要求】你已 ${recoveryLevel} 次未输出有效 actions，当前步骤仍未完成！
必须立即从元素列表中选择 index 并输出 click/fill/toggle 等 actions，禁止只回复文字。`;
  }

  if (recoveryLevel >= 2) {
    const code = extractGoalCode(goal || userMessage);
    prompt += `\n\n【纠错提示】
- 编辑/修改：用 click 点 label 含「操作列」和「编辑」的 button，不要用 switch
- switch 仅用于启用/停用，不能打开编辑页
${code ? `- 目标编码 ${code}：找 label 含 row[${code} 且 操作列 的元素` : ''}
- 若上一步点错了，立即改点正确的编辑按钮`;
  }

  if (recoveryLevel >= 4) {
    prompt += `\n\n【最后机会】必须输出至少 1 个 action，否则任务失败。优先尝试 click 操作列第1个(编辑)按钮。`;
  }

  return prompt;
}

function normalizePlan(rawPlan) {
  if (!Array.isArray(rawPlan)) return [];
  return rawPlan.map((step, i) => ({
    id: step.id ?? i + 1,
    title: step.title || step.description || String(step),
    status: 'pending',
  }));
}

function getActiveStep(plan) {
  return plan?.find((s) => s.status === 'in_progress')
    || plan?.find((s) => s.status === 'pending')
    || null;
}

function markStepDone(plan, stepId) {
  const step = plan.find((s) => s.id === stepId);
  if (step) step.status = 'done';
}

function advancePlan(plan) {
  const active = getActiveStep(plan);
  if (active?.status === 'in_progress') return active;

  const next = plan.find((s) => s.status === 'pending');
  if (next) {
    next.status = 'in_progress';
    return next;
  }
  return null;
}

function allStepsDone(plan) {
  return plan.length > 0 && plan.every((s) => s.status === 'done');
}

/**
 * @param {object} options
 * @param {number} options.tabId
 * @param {string} options.userMessage
 * @param {object} options.settings
 * @param {string|null} options.screenshot
 * @param {string[]} options.activeSkillIds
 * @param {boolean} options.autoMatchSkills
 * @param {function} options.scanPage
 * @param {function} options.executeActions
 * @param {function} [options.captureScreenshot]
 */
function shouldAutoExplore(text) {
  return /编辑|修改|查看|复制|操作|规则|新增|打开|这条|此条/.test(text || '');
}

function shouldExploreWithoutCode(text, hasScreenshot) {
  return hasScreenshot || /这条|此条|这个|该项/.test(text || '');
}

async function* runExploreSequence(options, code, rowIndex = 0) {
  const { tabId, exploreRowPrep, exploreRowStep, exploreRowFinish, shouldAbort } = options;

  const prep = await exploreRowPrep(tabId, { rowCode: code || null, rowIndex });
  if (!prep.ok) return;

  for (let i = 0; i < prep.count; i += 1) {
    if (shouldAbort?.()) {
      yield { type: 'pause_requested' };
      return;
    }

    yield {
      type: 'exploring',
      message: code
        ? `🔍 悬停探索 ${code} 行按钮 ${i + 1}/${prep.count}…`
        : `🔍 悬停探索操作按钮 ${i + 1}/${prep.count}…`,
      step: i + 1,
      total: prep.count,
    };

    const step = await exploreRowStep(tabId, i);
    if (step?.ok) {
      yield {
        type: 'explored_step',
        message: step.tooltip ? `发现：${step.tooltip}` : '',
        discovery: step,
        step: i + 1,
        total: prep.count,
      };
    }
  }

  await exploreRowFinish(tabId);
}

export async function* runAutonomousTask(options) {
  const {
    tabId,
    userMessage: initialUserMessage,
    settings,
    screenshot,
    activeSkillIds,
    autoMatchSkills,
    scanPage,
    executeActions,
    exploreRowPrep,
    exploreRowStep,
    exploreRowFinish,
    captureScreenshot,
    resumeState = null,
    shouldAbort = null,
    continuationHint = '',
  } = options;

  let userMessage = resumeState?.userMessage || initialUserMessage;
  let plan = resumeState?.plan ? resumeState.plan.map((s) => ({ ...s })) : null;
  let goal = resumeState?.goal || userMessage;
  let iteration = resumeState?.iteration || 0;
  let taskComplete = false;
  let executionLog = resumeState?.executionLog ? [...resumeState.executionLog] : [];
  let emptyRounds = resumeState?.emptyRounds || 0;
  let finalMessage = resumeState?.finalMessage || '';
  let exploredCode = resumeState?.exploredCode || '';

  const isResume = Boolean(resumeState);

  function checkpoint() {
    return buildCheckpoint({
      userMessage,
      goal,
      plan,
      executionLog,
      iteration,
      emptyRounds,
      exploredCode,
      finalMessage,
    });
  }

  function emitPaused(message) {
    return {
      type: 'paused',
      message,
      goal,
      plan: plan ? [...plan] : null,
      checkpoint: checkpoint(),
    };
  }

  if (shouldAbort?.()) {
    yield emitPaused('任务已暂停');
    return;
  }

  if (isResume) {
    yield {
      type: 'resumed',
      message: '从上次中断处继续执行…',
      goal,
      plan: plan ? [...plan] : null,
    };
  } else {
    yield { type: 'started', message: '正在分析任务并制定执行计划…' };
  }

  const goalCode = extractGoalCode(userMessage);
  const canExplore = !isResume
    && shouldAutoExplore(userMessage)
    && (goalCode || shouldExploreWithoutCode(userMessage, Boolean(screenshot)));

  if (canExplore) {
    try {
      for await (const event of runExploreSequence(
        options,
        goalCode || null,
        0,
      )) {
        if (event.type === 'pause_requested') {
          yield emitPaused('任务已暂停');
          return;
        }
        yield event;
      }
      if (goalCode) exploredCode = goalCode;
      else exploredCode = 'first-row';
    } catch {
      /* explore optional */
    }
  }

  while (!taskComplete && iteration < MAX_ITERATIONS) {
    if (shouldAbort?.()) {
      yield emitPaused('任务已暂停，可随时点击「继续」恢复');
      return;
    }

    iteration += 1;

    const pageContext = exploredCode && iteration === 1
      ? await scanPage(tabId)
      : await scanPage(
        tabId,
        emptyRounds >= 2 && extractGoalCode(goal || userMessage) && !exploredCode
          ? { exploreRowCode: extractGoalCode(goal || userMessage) }
          : {},
      );

    if (pageContext?.summary && tierGoalFromUser(userMessage, goal)) {
      pageContext.summary.tierGoal = tierGoalFromUser(userMessage, goal);
    }

    const orchestratorPrompt = buildOrchestratorPrompt({
      userMessage,
      goal,
      plan,
      executionLog,
      iteration,
      recoveryLevel: emptyRounds,
      pageSummary: pageContext?.summary || null,
      continuationHint: isResume ? continuationHint : '',
    });

    let currentScreenshot = null;
    const needsScreenshot = iteration === 1
      || emptyRounds > 0
      || iteration % 3 === 0
      || (pageContext?.summary?.pageType === 'form');
    if (iteration === 1 && screenshot) {
      currentScreenshot = screenshot;
    } else if (captureScreenshot && needsScreenshot) {
      try {
        currentScreenshot = await captureScreenshot(tabId);
      } catch {
        /* screenshot optional */
      }
    }

    const agentResult = await callAgent({
      ...settings,
      pageContext,
      userMessage: orchestratorPrompt,
      history: [],
      screenshot: currentScreenshot,
      activeSkillIds,
      autoMatchSkills,
      orchestratorMode: true,
    });

    if (agentResult.goal) goal = agentResult.goal;

    if (agentResult.plan?.length && !plan) {
      plan = normalizePlan(agentResult.plan);
      advancePlan(plan);

      const planCode = extractGoalCode(
        `${goal} ${agentResult.goal || ''} ${agentResult.plan.map((s) => s.title).join(' ')}`,
      );
      if (planCode && !exploredCode && shouldAutoExplore(userMessage)) {
        try {
          for await (const event of runExploreSequence(options, planCode, 0)) {
            if (event.type === 'pause_requested') {
              yield emitPaused('任务已暂停，可随时点击「继续」恢复');
              return;
            }
            yield event;
          }
          exploredCode = planCode;
        } catch {
          /* optional */
        }
      }

      yield {
        type: 'plan',
        goal,
        plan: [...plan],
        message: agentResult.message || '计划已制定，开始执行…',
      };
    }

    const activeStep = getActiveStep(plan);
    const currentStepId = agentResult.currentStep ?? activeStep?.id ?? null;

    if (agentResult.message) {
      finalMessage = agentResult.message;
      yield {
        type: 'status',
        message: agentResult.message,
        currentStep: currentStepId,
        plan: plan ? [...plan] : null,
      };
    }

    if (agentResult.actions?.length) {
      if (shouldAbort?.()) {
        yield emitPaused('任务已暂停，可随时点击「继续」恢复');
        return;
      }

      yield {
        type: 'executing',
        actions: agentResult.actions,
        currentStep: currentStepId,
        message: agentResult.message,
        plan: plan ? [...plan] : null,
      };

      const exec = await executeActions(tabId, agentResult.actions);
      executionLog.push({
        iteration,
        stepId: currentStepId,
        actions: agentResult.actions,
        results: exec.results,
        message: agentResult.message,
      });

      const failed = exec.results?.find((r) => !r.ok);
      if (failed) {
        yield {
          type: 'step_error',
          error: failed.error,
          stepId: currentStepId,
          plan: plan ? [...plan] : null,
        };
      } else {
        yield {
          type: 'executed',
          results: exec.results,
          stepId: currentStepId,
          plan: plan ? [...plan] : null,
        };
      }
      emptyRounds = 0;
    } else if (!agentResult.stepComplete && !agentResult.taskComplete && getActiveStep(plan)) {
      emptyRounds += 1;
      yield {
        type: 'recovery',
        message: agentResult.message || `未检测到操作，正在重试（${emptyRounds}/${MAX_EMPTY_ROUNDS}）…`,
        plan: plan ? [...plan] : null,
        recoveryLevel: emptyRounds,
      };
    } else {
      emptyRounds = 0;
    }

    if (agentResult.stepComplete && plan && currentStepId) {
      const step = plan.find((s) => s.id === currentStepId);
      if (shouldRejectStepComplete(step?.title || '', pageContext?.summary)) {
        emptyRounds += 1;
        yield {
          type: 'step_error',
          error: `步骤「${step?.title}」与页面现状不符（当前 ${pageContext?.summary?.intervalCount || 0} 个区间），已忽略错误的完成标记`,
          stepId: currentStepId,
          plan: [...plan],
        };
      } else {
        markStepDone(plan, currentStepId);
        advancePlan(plan);
        yield {
          type: 'step_done',
          stepId: currentStepId,
          plan: [...plan],
          message: agentResult.message,
        };
      }
    }

    taskComplete = agentResult.taskComplete === true
      || agentResult.done === true
      || (plan && allStepsDone(plan) && agentResult.stepComplete);

    if (taskComplete) {
      if (plan) {
        for (const step of plan) {
          if (step.status !== 'done') step.status = 'done';
        }
      }
      yield {
        type: 'complete',
        goal,
        plan: plan ? [...plan] : null,
        message: agentResult.message || finalMessage || '任务已完成',
        executionLog,
        checkpoint: checkpoint(),
      };
      break;
    }

    yield {
      type: 'checkpoint',
      checkpoint: checkpoint(),
      plan: plan ? [...plan] : null,
      goal,
    };

    if (emptyRounds >= MAX_EMPTY_ROUNDS) {
      yield {
        type: 'stuck',
        message: finalMessage || '多次未能执行操作，请检查页面或重新描述需求',
        plan: plan ? [...plan] : null,
      };
      break;
    }

    await sleep(emptyRounds > 0 ? 600 : 350);

    if (shouldAbort?.()) {
      yield emitPaused('任务已暂停，可随时点击「继续」恢复');
      return;
    }
  }

  if (!taskComplete && iteration >= MAX_ITERATIONS) {
    yield {
      type: 'max_iterations',
      message: finalMessage || '已达到最大执行轮次，部分步骤可能尚未完成',
      plan: plan ? [...plan] : null,
      executionLog,
    };
  }
}
