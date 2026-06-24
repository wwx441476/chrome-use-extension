/**
 * Shared page scanner — extracts interactive elements for the LLM agent.
 * Used by content script; logic duplicated inline there for isolation.
 */

export const INTERACTIVE_SELECTOR = [
  'input:not([type="hidden"]):not([disabled])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  'button:not([disabled])',
  'a[href]',
  '[role="button"]:not([disabled])',
  '[role="link"]',
  '[role="textbox"]:not([disabled])',
  '[contenteditable="true"]',
].join(', ');

export function isVisible(el) {
  if (!el || !el.isConnected) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function getElementLabel(el) {
  const parts = [];
  if (el.id) parts.push(`#${el.id}`);
  if (el.name) parts.push(`name=${el.name}`);
  if (el.type && el.tagName === 'INPUT') parts.push(`type=${el.type}`);
  if (el.placeholder) parts.push(`placeholder="${el.placeholder}"`);
  if (el.getAttribute('aria-label')) parts.push(`aria="${el.getAttribute('aria-label')}"`);
  if (el.title) parts.push(`title="${el.title}"`);

  const label = el.labels?.[0]?.textContent?.trim();
  if (label) parts.push(`label="${label.slice(0, 60)}"`);

  const text = el.textContent?.trim().slice(0, 60);
  if (text && ['BUTTON', 'A'].includes(el.tagName)) parts.push(`text="${text}"`);

  return parts.join(' ') || el.tagName.toLowerCase();
}
