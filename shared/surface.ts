import type { JsonValue } from '@varin/extension-contract';
import type { VarinManagedSurfaceContext } from '@varin/extension-sdk';

export const zh = () => navigator.language.toLowerCase().startsWith('zh');
export const text = (english: string, chinese: string) => zh() ? chinese : english;

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, label?: string, className?: string) {
  const result = document.createElement(tag);
  if (label !== undefined) result.textContent = label;
  if (className) result.className = className;
  return result;
}

export function panel(container: HTMLElement, title: string, description: string) {
  const root = element('div', undefined, 'vi-settings');
  const heading = element('h2', title);
  const intro = element('p', description, 'vi-muted');
  const status = element('p', undefined, 'vi-status');
  status.setAttribute('role', 'status');
  status.hidden = true;
  root.append(heading, intro, status);
  container.append(root);
  return { root, status };
}

export function announce(status: HTMLElement, message: string, error = false) {
  status.hidden = !message;
  status.classList.toggle('vi-error', error);
  status.textContent = message;
}

export function label<T extends HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(title: string, field: T) {
  const wrapper = element('label', undefined, 'vi-field');
  wrapper.append(element('span', title), field);
  return wrapper;
}

export function button(title: string, action?: () => void, primary = false) {
  const result = element('button', title, primary ? 'vi-button vi-primary' : 'vi-button');
  result.type = 'button';
  if (action) result.addEventListener('click', action);
  return result;
}

export function external(title: string, url: string) {
  const result = element('a', title);
  result.href = url;
  result.target = '_blank';
  result.rel = 'noreferrer noopener';
  return result;
}

export function trigger(signal: AbortSignal, status: HTMLElement, control: HTMLButtonElement, callback: () => Promise<void>) {
  if (control.disabled || signal.aborted) return;
  control.disabled = true;
  announce(status, '');
  void callback().catch(error => {
    if (!signal.aborted) announce(status, error instanceof Error ? error.message : String(error), true);
  }).finally(() => { if (!signal.aborted) control.disabled = false; });
}

export function hostClient(context: VarinManagedSurfaceContext, id: string) {
  const api = context.useService<Record<string, (...values: JsonValue[]) => Promise<JsonValue>>>(id, 1);
  if (!api) throw new Error('The integration Host service is unavailable.');
  return async <T>(method: string, ...args: JsonValue[]): Promise<T> => api[method]!(...args) as Promise<T>;
}

export function removeConnectionButton(signal: AbortSignal, status: HTMLElement, remove: () => Promise<unknown>, refresh: () => Promise<void>) {
  const control = button(text('Remove connection', '删除连接'), () => trigger(signal, status, control, async () => {
    await remove();
    await refresh();
    if (!signal.aborted) announce(status, text('Connection removed.', '连接已删除。'));
  }));
  return control;
}

export interface ConnectionView { connectionId: string; displayName: string; connected: boolean }
