/**
 * Content script — scans page DOM and executes agent actions.
 */

const INTERACTIVE_SELECTOR = [
  'input:not([type="hidden"]):not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  'button:not([disabled])',
  'a[href]',
  '[role="button"]:not([disabled])',
  '[role="link"]',
  '[role="switch"]:not([disabled])',
  '[role="textbox"]:not([disabled])',
  '[contenteditable="true"]',
].join(', ');

const COMPONENT_SELECTORS = [
  '.el-switch:not(.is-disabled)',
  '.ant-switch:not(.ant-switch-disabled)',
  'td .el-button:not(.is-disabled)',
  'td .ant-btn:not(.ant-btn-disabled)',
  'td button:not([disabled])',
  'td a[href]',
  'td [role="button"]',
  '.el-table__body-wrapper .el-button:not(.is-disabled)',
  '.ant-table-tbody .ant-btn:not(.ant-btn-disabled)',
  'td i[class*="icon"]',
  'td svg',
];

let cachedElements = [];

function isVisible(el) {
  if (!el?.isConnected) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function getRowContext(el) {
  const row = el.closest('tr');
  if (!row) return '';

  const cells = [...row.querySelectorAll('td, th')].slice(0, 5);
  const texts = cells
    .map((c) => c.textContent.trim().replace(/\s+/g, ' ').slice(0, 40))
    .filter((t) => t && t.length < 80);

  if (!texts.length) return '';
  return `row[${texts.join('|')}] `;
}

function isSwitchOn(el) {
  if (el.classList?.contains('is-checked') || el.classList?.contains('ant-switch-checked')) return true;
  if (el.getAttribute('aria-checked') === 'true') return true;
  const input = el.matches('input[type="checkbox"]')
    ? el
    : el.querySelector?.('input[type="checkbox"]');
  return Boolean(input?.checked);
}

function getSwitchLabel(el) {
  const on = isSwitchOn(el);
  const row = getRowContext(el);
  const nearby = el.closest('td')?.textContent?.trim().replace(/\s+/g, ' ').slice(0, 40) || '';
  const state = on ? '启用' : '停用';
  return `${row}switch | 状态=${state}${nearby ? ` | cell="${nearby}"` : ''}`;
}

function detectButtonIntent(el) {
  const btn = el.closest('.el-button, .ant-btn, button, a, [role="button"]') || el;
  const probe = [
    btn.getAttribute('title'),
    btn.getAttribute('aria-label'),
    btn.querySelector('[title]')?.getAttribute('title'),
    btn.querySelector('[aria-label]')?.getAttribute('aria-label'),
    btn.className,
    btn.innerHTML,
  ].filter(Boolean).join(' ').toLowerCase();

  if (/edit|编辑|modify|修改|pencil|bianji/.test(probe)) return '编辑';
  if (/delete|删除|remove|del|trash/.test(probe)) return '删除';
  if (/view|查看|detail|详情|eye|预览/.test(probe)) return '查看';
  if (/copy|复制|clone|duplicate|document-copy/.test(probe)) return '复制';
  if (/search|搜索|query|查询|magnifier/.test(probe)) return '搜索';
  if (/add|新增|create|新建|plus|新增/.test(probe)) return '新增';
  if (/save|保存|submit|提交|confirm|确定/.test(probe)) return '保存';
  return '';
}

function getOperationColumnLabel(el) {
  const td = el.closest('td, th');
  if (!td) return '';

  const buttons = [...td.querySelectorAll(
    '.el-button, .ant-btn, button:not([type="hidden"]), a.el-button, a.ant-btn, [role="button"]',
  )].filter((b) => isVisible(b) && !b.closest('.el-switch, .ant-switch, [role="switch"]'));

  const btn = el.closest('.el-button, .ant-btn, button, a, [role="button"]') || el;
  const idx = buttons.findIndex((b) => b === btn || b.contains(btn) || btn.contains(b));
  const intent = detectButtonIntent(el);

  if (idx >= 0) {
    const fallback = ['编辑', '复制', '查看', '删除'][idx];
    return `操作列第${idx + 1}个(${intent || fallback || '按钮'})`;
  }
  return intent ? `(${intent})` : '';
}

function getElementKind(el) {
  if (el.classList?.contains('el-switch') || el.classList?.contains('ant-switch') ||
      el.getAttribute('role') === 'switch') return 'switch';
  if (el.tagName === 'INPUT' && el.type === 'checkbox') return 'checkbox';
  if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button' ||
      el.classList?.contains('el-button')) return 'button';
  if (el.tagName === 'A') return 'link';
  if (el.tagName === 'SELECT') return 'select';
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return 'input';
  return el.tagName.toLowerCase();
}

function getElementLabel(el) {
  const kind = getElementKind(el);
  if (kind === 'switch') return getSwitchLabel(el);

  const parts = [];
  const row = getRowContext(el);
  if (row) parts.push(row.trim());

  if (el.id) parts.push(`#${el.id}`);
  if (el.name) parts.push(`name=${el.name}`);
  if (el.type && el.tagName === 'INPUT') parts.push(`type=${el.type}`);
  if (el.placeholder) parts.push(`placeholder="${el.placeholder}"`);
  const aria = el.getAttribute('aria-label');
  if (aria) parts.push(`aria="${aria}"`);
  if (el.title) parts.push(`title="${el.title}"`);

  const labelEl = el.labels?.[0] || el.closest('label') ||
    (el.id ? el.ownerDocument.querySelector(`label[for="${el.id}"]`) : null);
  const labelText = labelEl?.textContent?.trim();
  if (labelText) parts.push(`label="${labelText.slice(0, 60)}"`);

  const text = el.textContent?.trim().slice(0, 60);
  if (text && ['BUTTON', 'A', 'SPAN'].includes(el.tagName)) parts.push(`text="${text}"`);

  if (kind === 'button' && !text) {
    const iconTitle = el.querySelector('[title]')?.getAttribute('title');
    if (iconTitle) parts.push(`icon="${iconTitle}"`);
    const intent = detectButtonIntent(el);
    if (intent) parts.push(`action=${intent}`);
  }

  const opLabel = getOperationColumnLabel(el);
  if (opLabel) parts.push(opLabel);

  return parts.join(' ') || kind;
}

function getElementValue(el) {
  const kind = getElementKind(el);
  if (kind === 'switch' || kind === 'checkbox') {
    return isSwitchOn(el) ? '启用' : '停用';
  }
  if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return el.value || '';
  if (el.tagName === 'SELECT') return el.options[el.selectedIndex]?.text || '';
  return el.textContent?.trim().slice(0, 50) || '';
}

function shouldSkipElement(el, seen) {
  if (seen.has(el) || !isVisible(el)) return true;

  // 避免 el-switch 内部的 checkbox 重复收录
  if (el.matches('input[type="checkbox"]')) {
    const parentSwitch = el.closest('.el-switch, .ant-switch, [role="switch"]');
    if (parentSwitch && parentSwitch !== el) return true;
  }

  // 若已有外层 switch 容器，跳过内部 span
  if (el.matches('.el-switch__core, .ant-switch-inner')) return true;

  // 跳过纯图标节点，优先收录外层 button
  if (el.matches('i, svg') && el.closest('.el-button, .ant-btn, button, a, [role="button"]')) {
    return true;
  }

  return false;
}

function getScanDocuments() {
  const docs = [{ doc: document, prefix: '' }];
  document.querySelectorAll('iframe').forEach((iframe, i) => {
    try {
      if (iframe.contentDocument?.body) {
        const label = iframe.id || iframe.name || `iframe-${i + 1}`;
        docs.push({ doc: iframe.contentDocument, prefix: `[${label}] ` });
      }
    } catch {
      /* cross-origin iframe */
    }
  });
  return docs;
}

function addElement(elements, seen, el, prefix = '') {
  if (shouldSkipElement(el, seen)) return;
  seen.add(el);

  const kind = getElementKind(el);
  elements.push({
    index: elements.length,
    tag: kind,
    label: prefix + getElementLabel(el),
    value: getElementValue(el).slice(0, 50),
    el,
  });
}

function scanPage() {
  const seen = new Set();
  const elements = [];
  const scanDocs = getScanDocuments();

  for (const { doc, prefix } of scanDocs) {
    // 1. 通用可交互元素
    doc.querySelectorAll(INTERACTIVE_SELECTOR).forEach((el) => {
      addElement(elements, seen, el, prefix);
    });

    // 2. 表格内开关、行内按钮（Element UI / Ant Design）
    for (const sel of COMPONENT_SELECTORS) {
      doc.querySelectorAll(sel).forEach((el) => {
        addElement(elements, seen, el, prefix);
      });
    }

    // 3. 表格行：补充扫描 switch 与操作列按钮
    doc.querySelectorAll('tr').forEach((row) => {
      row.querySelectorAll('.el-switch, .ant-switch, [role="switch"]').forEach((el) => {
        addElement(elements, seen, el, prefix);
      });
      const lastTd = row.querySelector('td:last-child');
      if (lastTd) {
        lastTd.querySelectorAll('.el-button, .ant-btn, button, a, [role="button"]').forEach((el) => {
          addElement(elements, seen, el, prefix);
        });
      }
    });
  }

  cachedElements = elements;
  const summary = collectPageSummary(scanDocs);
  return {
    url: location.href,
    title: document.title,
    frameCount: scanDocs.length,
    summary,
    elements: elements.map(({ index, tag, label, value }) => ({ index, tag, label, value })),
  };
}

function collectPageSummary(scanDocs) {
  const summary = {
    pageType: 'unknown',
    intervalCount: 0,
    intervalDetails: [],
    formActions: [],
    tableRowCount: 0,
    hints: [],
  };

  const intervalNums = new Set();
  const actionSet = new Set();

  for (const { doc } of scanDocs) {
    const bodyText = doc.body?.innerText || '';

    const rows = doc.querySelectorAll('.el-table__body tbody tr, .ant-table-tbody tr, tbody tr');
    if (rows.length) {
      summary.tableRowCount += rows.length;
      if (summary.pageType === 'unknown') summary.pageType = 'table';
    }

    if (/预警条件|阈值|区间|预警规则/.test(bodyText)) {
      summary.pageType = summary.pageType === 'table' ? 'mixed' : 'form';
    }

    for (const m of bodyText.matchAll(/区间\s*(\d+)/g)) {
      intervalNums.add(parseInt(m[1], 10));
    }

    doc.querySelectorAll('button, .el-button, .ant-btn, a.el-button, [role="button"]').forEach((btn) => {
      const t = btn.textContent?.trim().replace(/\s+/g, '');
      if (!t || t.length > 12) return;
      if (/^(添加区间|新增区间|保存|删除|取消|查询|重置|添加)$/.test(t)) {
        actionSet.add(t);
      }
    });

    doc.querySelectorAll('input:not([type="hidden"]), textarea, select').forEach((input) => {
      if (!isVisible(input)) return;
      const val = (input.value || '').trim();
      if (!val) return;
      const block = input.closest('.el-form-item, .ant-form-item, tr, fieldset, div');
      const ctx = block?.textContent?.replace(/\s+/g, ' ').slice(0, 100) || '';
      if (/区间|阈值|大于|小于|级别/.test(ctx)) {
        summary.intervalDetails.push({
          context: ctx.slice(0, 70),
          value: val.slice(0, 40),
        });
      }
    });
  }

  summary.intervalCount = intervalNums.size;

  summary.formActions = [...actionSet];

  if (summary.intervalCount > 0) {
    summary.hints.push(`当前可见 ${summary.intervalCount} 个区间块，plan 必须与此数量一致`);
  }
  if (summary.formActions.includes('添加区间') && summary.intervalCount < 3) {
    summary.hints.push('需要更多区间时点击「添加区间」，不要删除页面上不存在的区间');
  }
  if (summary.pageType === 'form' && summary.intervalCount === 1) {
    summary.hints.push('仅 1 个区间时：应先「添加区间」凑够数量，再逐个填写阈值');
  }

  return summary;
}

function getElementByIndex(index) {
  const item = cachedElements[index];
  if (!item?.el?.isConnected) {
    scanPage();
    return cachedElements[index]?.el || null;
  }
  return item.el;
}

function getClickTarget(el) {
  if (el.classList?.contains('el-switch')) {
    return el.querySelector('.el-switch__core') || el;
  }
  if (el.classList?.contains('ant-switch')) {
    return el;
  }
  return el;
}

const OVERLAY_ID = 'pagepilot-action-overlay';
let overlayClearTimer = null;
let overlayScrollHandler = null;
let exploreSession = null;
/** @type {{ doc: Document, x: number, y: number } | null} */
let lastFingerPos = null;

const OVERLAY_STYLE_CSS = `
    #pagepilot-action-overlay {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      pointer-events: none;
      overflow: hidden;
    }
    .pagepilot-highlight-box {
      position: fixed;
      border: 3px solid #6366f1;
      border-radius: 8px;
      box-shadow: 0 0 0 4px rgba(99, 102, 241, 0.25), 0 0 24px rgba(99, 102, 241, 0.45);
      animation: pagepilot-pulse-box 0.7s ease-in-out infinite alternate;
      transition: left 0.5s ease-in-out, top 0.5s ease-in-out, width 0.5s ease-in-out, height 0.5s ease-in-out;
    }
    @keyframes pagepilot-pulse-box {
      from { box-shadow: 0 0 0 4px rgba(99, 102, 241, 0.2), 0 0 16px rgba(99, 102, 241, 0.35); }
      to { box-shadow: 0 0 0 10px rgba(99, 102, 241, 0.35), 0 0 32px rgba(99, 102, 241, 0.55); }
    }
    .pagepilot-finger {
      position: fixed;
      font-size: 52px;
      line-height: 1;
      transform: translate(-50%, -100%);
      transform-origin: 50% 100%;
      filter: drop-shadow(0 3px 8px rgba(0, 0, 0, 0.45));
      z-index: 3;
    }
    .pagepilot-finger.entering {
      animation: pagepilot-finger-enter 0.4s ease-out forwards;
    }
    @keyframes pagepilot-finger-enter {
      from { opacity: 0; transform: translate(-50%, calc(-100% - 24px)) scale(0.5); }
      to { opacity: 1; transform: translate(-50%, -100%) scale(1); }
    }
    .pagepilot-finger.moving {
      transition: left 0.65s cubic-bezier(0.4, 0, 0.2, 1), top 0.65s cubic-bezier(0.4, 0, 0.2, 1);
    }
    .pagepilot-finger.tapping {
      animation: pagepilot-finger-tap 0.4s ease-in-out;
    }
    @keyframes pagepilot-finger-tap {
      0%, 100% { transform: translate(-50%, -100%) scale(1); }
      45% { transform: translate(-50%, calc(-100% + 10px)) scale(0.82); }
    }
    .pagepilot-finger.hovering {
      animation: pagepilot-finger-hover 1s ease-in-out infinite alternate;
    }
    @keyframes pagepilot-finger-hover {
      from { transform: translate(-50%, -100%) scale(1); }
      to { transform: translate(-50%, calc(-100% - 6px)) scale(1.05); }
    }
    .pagepilot-cursor-trail {
      position: fixed;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: rgba(99, 102, 241, 0.5);
      transform: translate(-50%, -50%);
      transition: left 0.65s cubic-bezier(0.4, 0, 0.2, 1), top 0.65s cubic-bezier(0.4, 0, 0.2, 1);
      z-index: 2;
    }
    .pagepilot-ripple {
      position: fixed;
      width: 24px;
      height: 24px;
      margin: -12px 0 0 -12px;
      border-radius: 50%;
      border: 3px solid #6366f1;
      animation: pagepilot-ripple 0.55s ease-out forwards;
    }
    @keyframes pagepilot-ripple {
      from { transform: scale(0.6); opacity: 0.9; }
      to { transform: scale(2.8); opacity: 0; }
    }
    .pagepilot-label {
      position: fixed;
      background: linear-gradient(135deg, #6366f1, #818cf8);
      color: #fff;
      font-size: 12px;
      font-weight: 600;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      padding: 5px 12px;
      border-radius: 999px;
      white-space: nowrap;
      transform: translate(-50%, calc(-100% - 10px));
      box-shadow: 0 4px 14px rgba(99, 102, 241, 0.45);
      animation: pagepilot-label-pop 0.3s ease-out;
      transition: left 0.5s ease-in-out, top 0.5s ease-in-out;
      z-index: 4;
    }
    @keyframes pagepilot-label-pop {
      from { opacity: 0; transform: translate(-50%, calc(-100% - 4px)) scale(0.85); }
      to { opacity: 1; transform: translate(-50%, calc(-100% - 10px)) scale(1); }
    }
    .pagepilot-tooltip-found {
      position: fixed;
      background: #1f2937;
      color: #fbbf24;
      font-size: 13px;
      font-weight: 600;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      padding: 6px 14px;
      border-radius: 8px;
      border: 2px solid #f59e0b;
      transform: translate(-50%, calc(-100% - 56px));
      box-shadow: 0 4px 16px rgba(245, 158, 11, 0.35);
      animation: pagepilot-tooltip-pop 0.35s ease-out;
      z-index: 5;
    }
    @keyframes pagepilot-tooltip-pop {
      from { opacity: 0; transform: translate(-50%, calc(-100% - 40px)) scale(0.9); }
      to { opacity: 1; transform: translate(-50%, calc(-100% - 56px)) scale(1); }
    }
`;

function injectOverlayStyles(doc = document) {
  if (doc.getElementById('pagepilot-overlay-styles')) return;
  const style = doc.createElement('style');
  style.id = 'pagepilot-overlay-styles';
  style.textContent = OVERLAY_STYLE_CSS;
  (doc.head || doc.documentElement).appendChild(style);
}

function getOverlayRoot(doc = document) {
  let root = doc.getElementById(OVERLAY_ID);
  if (!root) {
    injectOverlayStyles(doc);
    root = doc.createElement('div');
    root.id = OVERLAY_ID;
    doc.documentElement.appendChild(root);
  }
  return root;
}

function getOverlayDocForElement(el) {
  return el?.ownerDocument || document;
}

function getElementRect(el, overlayDoc) {
  const target = getClickTarget(el);
  const rect = target.getBoundingClientRect();
  const elDoc = el.ownerDocument;

  if (overlayDoc === elDoc) {
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      centerX: rect.left + rect.width / 2,
      centerY: rect.top + rect.height / 2,
    };
  }

  let left = rect.left;
  let top = rect.top;
  let frame = elDoc.defaultView?.frameElement;
  while (frame) {
    const frameRect = frame.getBoundingClientRect();
    left += frameRect.left;
    top += frameRect.top;
    frame = frame.ownerDocument.defaultView?.frameElement;
  }

  return {
    left,
    top,
    width: rect.width,
    height: rect.height,
    centerX: left + rect.width / 2,
    centerY: top + rect.height / 2,
  };
}

function clearActionOverlayInDoc(doc = document) {
  const root = doc.getElementById(OVERLAY_ID);
  if (root) root.innerHTML = '';
}

function clearActionOverlay() {
  if (overlayClearTimer) {
    clearTimeout(overlayClearTimer);
    overlayClearTimer = null;
  }
  if (overlayScrollHandler) {
    window.removeEventListener('scroll', overlayScrollHandler, true);
    overlayScrollHandler = null;
  }
  clearActionOverlayInDoc(document);
  for (const { doc } of getScanDocuments()) {
    if (doc !== document) clearActionOverlayInDoc(doc);
  }
  lastFingerPos = null;
  exploreSession = null;
}

function positionOverlayNodes(nodes, el, overlayDoc) {
  const rect = getElementRect(el, overlayDoc);
  const { box, finger, label, ripple } = nodes;
  const pad = 4;

  box.style.left = `${rect.left - pad}px`;
  box.style.top = `${rect.top - pad}px`;
  box.style.width = `${Math.max(rect.width + pad * 2, 20)}px`;
  box.style.height = `${Math.max(rect.height + pad * 2, 20)}px`;

  finger.style.left = `${rect.centerX}px`;
  finger.style.top = `${rect.centerY}px`;

  label.style.left = `${rect.centerX}px`;
  label.style.top = `${rect.top}px`;

  if (ripple) {
    ripple.style.left = `${rect.centerX}px`;
    ripple.style.top = `${rect.centerY}px`;
  }
  if (nodes.trail) {
    nodes.trail.style.left = `${rect.centerX}px`;
    nodes.trail.style.top = `${rect.centerY}px`;
  }
}

async function showExploreStep(el, step, total, keepSession = false) {
  if (!el) return;

  const overlayDoc = getOverlayDocForElement(el);
  const target = getClickTarget(el);
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  await sleep(550);

  if (!keepSession) {
    clearActionOverlay();
    lastFingerPos = null;
  }

  const root = getOverlayRoot(overlayDoc);
  let box = root.querySelector('.pagepilot-highlight-box');
  let finger = root.querySelector('.pagepilot-finger');
  let label = root.querySelector('.pagepilot-label');
  let trail = root.querySelector('.pagepilot-cursor-trail');

  if (!box) {
    box = document.createElement('div');
    box.className = 'pagepilot-highlight-box';
    root.appendChild(box);
  }
  if (!trail) {
    trail = document.createElement('div');
    trail.className = 'pagepilot-cursor-trail';
    root.appendChild(trail);
  }
  if (!finger) {
    finger = document.createElement('div');
    finger.className = 'pagepilot-finger entering hovering';
    finger.textContent = '👆';
    finger.setAttribute('aria-hidden', 'true');
    root.appendChild(finger);
  } else {
    finger.classList.remove('entering', 'tapping');
    finger.classList.add('hovering', 'moving');
  }
  if (!label) {
    label = document.createElement('div');
    label.className = 'pagepilot-label';
    root.appendChild(label);
  }
  label.textContent = `🔍 探索 ${step}/${total}`;

  const rect = getElementRect(el, overlayDoc);
  const isMoving = lastFingerPos && lastFingerPos.doc === overlayDoc;

  if (isMoving) {
    finger.classList.add('moving');
    trail.classList.add('moving');
    await sleep(80);
  } else {
    finger.classList.add('entering');
    finger.style.left = `${rect.centerX}px`;
    finger.style.top = `${rect.centerY}px`;
    trail.style.left = `${rect.centerX}px`;
    trail.style.top = `${rect.centerY}px`;
  }

  const nodes = { box, finger, label, trail };
  positionOverlayNodes(nodes, el, overlayDoc);

  if (isMoving) {
    await sleep(700);
  } else {
    await sleep(400);
  }

  lastFingerPos = { doc: overlayDoc, x: rect.centerX, y: rect.centerY };

  overlayScrollHandler = () => positionOverlayNodes(nodes, el, overlayDoc);
  window.addEventListener('scroll', overlayScrollHandler, true);

  await sleep(1000);

  if (!keepSession) {
    overlayClearTimer = setTimeout(clearActionOverlay, 2000);
  }
}

async function showActionIndicator(el, actionType = 'point') {
  if (!el) return;

  const overlayDoc = getOverlayDocForElement(el);
  const target = getClickTarget(el);
  target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  await sleep(450);

  clearActionOverlay();
  const root = getOverlayRoot(overlayDoc);

  const box = document.createElement('div');
  box.className = 'pagepilot-highlight-box';

  const finger = document.createElement('div');
  finger.className = 'pagepilot-finger entering';
  if (actionType === 'hover' || actionType === 'explore') finger.classList.add('hovering');
  finger.textContent = '👆';
  finger.setAttribute('aria-hidden', 'true');

  const labels = {
    click: '点击这里', toggle: '切换开关', fill: '填写内容',
    select: '选择选项', hover: '悬停探索', explore: '探索按钮',
  };
  const label = document.createElement('div');
  label.className = 'pagepilot-label';
  label.textContent = labels[actionType] || '正在操作';

  root.appendChild(box);
  root.appendChild(finger);
  root.appendChild(label);

  const nodes = { box, finger, label };
  positionOverlayNodes(nodes, el, overlayDoc);

  overlayScrollHandler = () => positionOverlayNodes(nodes, el, overlayDoc);
  window.addEventListener('scroll', overlayScrollHandler, true);

  if (actionType === 'click' || actionType === 'toggle') {
    await sleep(350);
    finger.classList.remove('entering', 'hovering');
    finger.classList.add('tapping');
    const ripple = document.createElement('div');
    ripple.className = 'pagepilot-ripple';
    root.appendChild(ripple);
    nodes.ripple = ripple;
    positionOverlayNodes(nodes, el, overlayDoc);
    await sleep(400);
  } else {
    await sleep(500);
  }

  overlayClearTimer = setTimeout(
    clearActionOverlay,
    actionType === 'hover' || actionType === 'explore' ? 1800 : 1400,
  );
}

function showTooltipDiscovery(el, tooltipText) {
  const overlayDoc = getOverlayDocForElement(el);
  const root = getOverlayRoot(overlayDoc);
  const rect = getElementRect(el, overlayDoc);
  const tip = document.createElement('div');
  tip.className = 'pagepilot-tooltip-found';
  tip.textContent = `💡 ${tooltipText}`;
  tip.style.left = `${rect.centerX}px`;
  tip.style.top = `${rect.centerY}px`;
  root.appendChild(tip);
}

async function highlightElement(el, actionType = 'point') {
  await showActionIndicator(el, actionType);
}

function setNativeValue(el, value) {
  const proto = el.tagName === 'TEXTAREA'
    ? window.HTMLTextAreaElement.prototype
    : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, value);
  } else {
    el.value = value;
  }
}

function dispatchInputEvents(el) {
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

const TOOLTIP_SELECTORS = [
  '.el-tooltip__popper',
  '.ant-tooltip:not(.ant-tooltip-hidden)',
  '.ant-tooltip-inner',
  '[role="tooltip"]',
  '.v-popper__popper--shown',
  '.tippy-box',
  '.el-popper.is-dark',
  '.el-popper',
];

function getVisibleTooltipText(rootDoc = document) {
  const docs = [rootDoc];
  rootDoc.querySelectorAll('iframe').forEach((iframe) => {
    try {
      if (iframe.contentDocument) docs.push(iframe.contentDocument);
    } catch { /* cross-origin */ }
  });

  for (const doc of docs) {
    for (const sel of TOOLTIP_SELECTORS) {
      for (const el of doc.querySelectorAll(sel)) {
        if (!isVisible(el)) continue;
        const text = el.textContent?.trim().replace(/\s+/g, ' ');
        if (text && text.length < 80) return text;
      }
    }
  }
  return '';
}

function simulateHover(el) {
  const target = getClickTarget(el);
  const rect = target.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, view: target.ownerDocument.defaultView };

  const triggers = [
    target,
    target.closest('.el-tooltip'),
    target.closest('[aria-describedby]'),
    target.parentElement,
  ].filter(Boolean);

  for (const t of triggers) {
    t.dispatchEvent(new MouseEvent('mouseenter', opts));
    t.dispatchEvent(new MouseEvent('mouseover', opts));
    t.dispatchEvent(new MouseEvent('mousemove', opts));
    t.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true, clientX: x, clientY: y }));
    t.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, clientX: x, clientY: y }));
  }
}

function simulateHoverOut(el) {
  const target = getClickTarget(el);
  const triggers = [
    target,
    target.closest('.el-tooltip'),
    target.closest('[aria-describedby]'),
    target.parentElement,
  ].filter(Boolean);

  for (const t of triggers) {
    t.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    t.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    t.dispatchEvent(new PointerEvent('pointerleave', { bubbles: true }));
    t.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }));
  }
}

function upsertHoverLabel(label, tooltip) {
  const base = (label || '').replace(/\s*\| hover="[^"]*"/g, '').trim();
  return `${base} | hover="${tooltip}"`;
}

function findCachedIndexForElement(el) {
  const btn = el.closest?.('.el-button, .ant-btn, button, a, [role="button"]') || el;
  const item = cachedElements.find((c) =>
    c.el === btn || c.el === el || btn.contains(c.el) || c.el.contains(btn) || c.el.contains(el),
  );
  return item?.index ?? null;
}

async function hoverAndDiscover(el, visualType = 'hover', opts = {}) {
  const { step, total, keepSession = false } = opts;

  if (step && total) {
    await showExploreStep(el, step, total, keepSession);
  } else {
    await showActionIndicator(el, visualType);
  }

  simulateHover(el);
  await sleep(600);

  let tooltip = getVisibleTooltipText(el.ownerDocument);
  if (!tooltip) {
    await sleep(400);
    tooltip = getVisibleTooltipText(el.ownerDocument);
  }
  if (!tooltip) {
    const btn = el.closest('.el-button, .ant-btn, button, a') || el;
    tooltip = btn.getAttribute('title') || btn.getAttribute('aria-label') || '';
  }

  if (tooltip) {
    showTooltipDiscovery(el, tooltip);
    const idx = findCachedIndexForElement(el);
    if (idx != null && cachedElements[idx]) {
      cachedElements[idx].label = upsertHoverLabel(cachedElements[idx].label, tooltip);
      const intent = detectButtonIntent(el);
      if (!intent && tooltip) {
        cachedElements[idx].label += ` | action=${tooltip}`;
      }
    }
  }

  await sleep(500);
  simulateHoverOut(el);
  return tooltip || '';
}

function resolveExploreRow(code, rowIndex) {
  scanPage();
  let row = null;

  if (code) {
    const found = findRowByCode(code);
    row = found?.row;
  } else {
    for (const { doc } of getScanDocuments()) {
      const rows = [...doc.querySelectorAll('tbody tr')].filter((r) => getRowActionButtons(r).length > 0);
      row = rows[rowIndex ?? 0];
      if (row) break;
    }
  }

  if (!row) return null;
  return { row, buttons: getRowActionButtons(row) };
}

function prepareExploreRow(code, rowIndex) {
  const resolved = resolveExploreRow(code, rowIndex);
  if (!resolved) {
    return { ok: false, error: code ? `找不到包含 ${code} 的行` : '找不到可探索的表格行' };
  }
  exploreSession = { buttons: resolved.buttons, code, overlayDoc: null };
  return { ok: true, count: resolved.buttons.length, rowCode: code || null };
}

async function exploreRowStepAt(stepIndex) {
  if (!exploreSession?.buttons?.[stepIndex]) {
    return { ok: false, error: '探索会话无效或索引越界' };
  }

  const btn = exploreSession.buttons[stepIndex];
  const total = exploreSession.buttons.length;
  const keepSession = stepIndex < total - 1;

  const tooltip = await hoverAndDiscover(btn, 'explore', {
    step: stepIndex + 1,
    total,
    keepSession,
  });

  const index = findCachedIndexForElement(btn);
  return {
    ok: true,
    index,
    tooltip: tooltip || '（无提示）',
    step: stepIndex + 1,
    total,
  };
}

async function finishExploreRow() {
  clearActionOverlay();
  exploreSession = null;
  return { ok: true };
}

function findRowByCode(code, docs = getScanDocuments()) {
  for (const { doc } of docs) {
    const row = [...doc.querySelectorAll('tr')].find((tr) => tr.textContent.includes(code));
    if (row) return { row, doc };
  }
  return null;
}

function getRowActionButtons(row) {
  const cells = [...row.querySelectorAll('td')];
  const lastTd = cells[cells.length - 1];
  if (!lastTd) return [];

  return [...lastTd.querySelectorAll(
    '.el-button, .ant-btn, button:not([type="hidden"]), a.el-button, a.ant-btn, [role="button"]',
  )].filter((b) => isVisible(b) && !b.closest('.el-switch, .ant-switch, [role="switch"]'));
}

async function exploreRowByCode(code) {
  const prep = prepareExploreRow(code, null);
  if (!prep.ok) return prep;

  const discoveries = [];
  for (let i = 0; i < prep.count; i += 1) {
    const step = await exploreRowStepAt(i);
    discoveries.push({ index: step.index, tooltip: step.tooltip });
    await sleep(200);
  }
  await finishExploreRow();

  return { ok: true, type: 'explore', rowCode: code, discoveries };
}

async function executeAction(action) {
  switch (action.type) {
    case 'fill': {
      const el = getElementByIndex(action.index);
      if (!el) throw new Error(`找不到元素 index=${action.index}`);
      await highlightElement(el, 'fill');
      el.focus();

      if (el.isContentEditable) {
        el.textContent = action.value ?? '';
      } else if (el.tagName === 'SELECT') {
        const opt = [...el.options].find(
          (o) => o.value === action.value || o.text === action.value
        );
        if (opt) el.value = opt.value;
      } else {
        setNativeValue(el, action.value ?? '');
      }
      dispatchInputEvents(el);
      return { ok: true, type: 'fill', index: action.index };
    }

    case 'click':
    case 'toggle': {
      const el = getElementByIndex(action.index);
      if (!el) throw new Error(`找不到元素 index=${action.index}`);
      await highlightElement(el, action.type);

      const target = getClickTarget(el);
      target.click();

      // Element UI switch 有时需要点两次或触发 input
      const checkbox = el.querySelector?.('input[type="checkbox"]') ||
        (el.matches('input[type="checkbox"]') ? el : null);
      if (checkbox && action.type === 'toggle') {
        dispatchInputEvents(checkbox);
      }

      return { ok: true, type: action.type, index: action.index };
    }

    case 'select': {
      const el = getElementByIndex(action.index);
      if (!el || el.tagName !== 'SELECT') throw new Error(`index=${action.index} 不是下拉框`);
      await highlightElement(el, 'select');
      const opt = [...el.options].find(
        (o) => o.value === action.value || o.text.includes(action.value)
      );
      if (!opt) throw new Error(`找不到选项: ${action.value}`);
      el.value = opt.value;
      dispatchInputEvents(el);
      return { ok: true, type: 'select', index: action.index };
    }

    case 'scroll': {
      const amount = action.amount || 400;
      const dir = action.direction === 'up' ? -amount : amount;
      window.scrollBy({ top: dir, behavior: 'smooth' });
      await sleep(400);
      return { ok: true, type: 'scroll' };
    }

    case 'wait': {
      await sleep(action.ms || 500);
      return { ok: true, type: 'wait' };
    }

    case 'press': {
      const key = action.key || 'Enter';
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { key, bubbles: true })
      );
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keyup', { key, bubbles: true })
      );
      return { ok: true, type: 'press', key };
    }

    case 'hover': {
      const el = getElementByIndex(action.index);
      if (!el) throw new Error(`找不到元素 index=${action.index}`);
      const tooltip = await hoverAndDiscover(el, 'hover');
      return { ok: true, type: 'hover', index: action.index, tooltip };
    }

    case 'explore': {
      if (action.rowCode) {
        const result = await exploreRowByCode(action.rowCode);
        if (!result.ok) throw new Error(result.error);
        return result;
      }

      const indices = action.indices?.length
        ? action.indices
        : (action.index != null ? [action.index] : []);

      const discoveries = [];
      for (const idx of indices) {
        const el = getElementByIndex(idx);
        if (!el) continue;
        const tooltip = await hoverAndDiscover(el, 'explore');
        discoveries.push({ index: idx, tooltip: tooltip || '（无提示）' });
        await sleep(150);
      }
      return { ok: true, type: 'explore', discoveries };
    }

    default:
      throw new Error(`未知操作类型: ${action.type}`);
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function executeActions(actions) {
  const results = [];
  for (const action of actions) {
    try {
      results.push(await executeAction(action));
      await sleep(300);
    } catch (err) {
      results.push({ ok: false, error: err.message, action });
      break;
    }
  }
  return results;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'SCAN_PAGE') {
        if (msg.exploreRowCode) {
          const explore = await exploreRowByCode(msg.exploreRowCode);
          sendResponse({ ok: true, data: scanPage(), explore });
        } else {
          sendResponse({ ok: true, data: scanPage() });
        }
      } else if (msg.type === 'EXPLORE_ROW_PREP') {
        sendResponse(prepareExploreRow(msg.rowCode || null, msg.rowIndex ?? 0));
      } else if (msg.type === 'EXPLORE_ROW_STEP') {
        const step = await exploreRowStepAt(msg.stepIndex ?? 0);
        sendResponse(step);
      } else if (msg.type === 'EXPLORE_ROW_FINISH') {
        sendResponse(await finishExploreRow());
      } else if (msg.type === 'EXECUTE_ACTIONS') {
        scanPage();
        const results = await executeActions(msg.actions || []);
        sendResponse({ ok: true, results, page: scanPage() });
      } else {
        sendResponse({ ok: false, error: '未知消息类型' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }
  })();
  return true;
});
