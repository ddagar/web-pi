// A tiny keyboard-navigable autocomplete popup, reused by @-mentions and the
// slash-command hint menu. Purely presentational: callers supply items with
// onPick callbacks and drive keyboard interaction via the public methods.

import { clear, el } from './dom';

export interface PopupItem {
  label: string;
  hint?: string;
  onPick: () => void;
}

export class Popup {
  private root: HTMLElement;
  private items: PopupItem[] = [];
  private index = 0;

  constructor(parent: HTMLElement) {
    this.root = el('div', { class: 'popup hidden' });
    parent.append(this.root);
  }

  get visible(): boolean {
    return !this.root.classList.contains('hidden');
  }

  show(items: PopupItem[]): void {
    this.items = items;
    this.index = 0;
    if (items.length === 0) {
      this.hide();
      return;
    }
    this.render();
    this.root.classList.remove('hidden');
  }

  hide(): void {
    this.root.classList.add('hidden');
    this.items = [];
  }

  move(delta: number): void {
    if (!this.visible || this.items.length === 0) return;
    this.index = (this.index + delta + this.items.length) % this.items.length;
    this.render();
  }

  /** Pick the highlighted item. Returns true if something was picked. */
  pickSelected(): boolean {
    if (!this.visible) return false;
    const item = this.items[this.index];
    if (!item) return false;
    item.onPick();
    return true;
  }

  private render(): void {
    clear(this.root);
    this.items.forEach((item, i) => {
      const row = el('div', { class: `popup-item${i === this.index ? ' active' : ''}` }, [
        el('span', { class: 'popup-label', text: item.label }),
        ...(item.hint ? [el('span', { class: 'popup-hint', text: item.hint })] : []),
      ]);
      row.addEventListener('mousedown', (e) => {
        // mousedown (not click) so the textarea doesn't lose focus first.
        e.preventDefault();
        item.onPick();
      });
      row.addEventListener('mouseenter', () => {
        this.index = i;
        this.render();
      });
      this.root.append(row);
    });
  }
}
