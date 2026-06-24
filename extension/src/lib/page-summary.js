/**
 * Format page summary for agent context (from content script scan).
 */

export function formatPageSummary(summary) {
  if (!summary) return '';

  const lines = ['\n【页面现状摘要 — 制定 plan 前必读】'];

  const typeLabels = {
    table: '数据列表页',
    form: '表单/编辑页',
    mixed: '列表+表单混合',
    unknown: '未知',
  };
  lines.push(`页面类型：${typeLabels[summary.pageType] || summary.pageType}`);

  if (summary.tableRowCount > 0) {
    lines.push(`表格数据行：约 ${summary.tableRowCount} 行`);
  }

  if (summary.intervalCount > 0) {
    lines.push(`预警区间块数量：${summary.intervalCount} 个（以页面「区间N」计数）`);
  }

  if (summary.intervalDetails?.length) {
    lines.push('已有区间配置：');
    for (const d of summary.intervalDetails.slice(0, 6)) {
      lines.push(`  - ${d.context} → 值="${d.value}"`);
    }
  }

  if (summary.formActions?.length) {
    lines.push(`可见表单按钮：${summary.formActions.join('、')}`);
  }

  if (summary.tierGoal) {
    lines.push(`用户档位目标：${summary.tierGoal}`);
  }

  for (const hint of summary.hints || []) {
    lines.push(`⚠ ${hint}`);
  }

  return lines.join('\n');
}

export function extractTierGoal(text) {
  if (!text) return '';
  const tierMatch = text.match(/(\d+)\s*档/);
  const parts = [];
  if (tierMatch) parts.push(`共 ${tierMatch[1]} 档`);

  const lt = text.match(/小于\s*(\d+)/);
  const range = text.match(/(\d+)\s*[到\-~至]\s*(\d+)/);
  const gt = text.match(/大于\s*(\d+)/);

  if (lt) parts.push(`第1档: <${lt[1]}`);
  if (range) parts.push(`第2档: ${range[1]}-${range[2]}`);
  if (gt) parts.push(`第3档: >${gt[1]}`);

  return parts.length ? parts.join('；') : '';
}

export function shouldRejectStepComplete(stepTitle, summary) {
  if (!stepTitle || !summary) return false;

  if (/删除.*区间\s*(\d+)/.test(stepTitle)) {
    const n = parseInt(stepTitle.match(/删除.*区间\s*(\d+)/)[1], 10);
    if (summary.intervalCount < n) return true;
  }

  if (/删除.*多余|删除.*冗余/.test(stepTitle) && summary.intervalCount <= 1) {
    return true;
  }

  return false;
}
