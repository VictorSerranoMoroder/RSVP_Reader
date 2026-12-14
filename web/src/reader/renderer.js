import { splitAnchor } from './anchor.js';

/**
 * Draws one word so that its anchor letter's centre sits exactly on
 * `anchorX` (FR-RDR-03). Direct DOM writes, no React, for 1000 WPM
 * (NFR-PERF-02). Only `transform` changes between words, so nothing shifts.
 */
export class WordRenderer {
  constructor(stage) {
    this.stage = stage;
    this.el = document.createElement('div');
    this.el.className = 'rsvp-word';
    this.el.setAttribute('aria-hidden', 'true');
    this.pre = document.createElement('span');
    this.anchor = document.createElement('span');
    this.anchor.className = 'rsvp-anchor';
    this.post = document.createElement('span');
    this.el.append(this.pre, this.anchor, this.post);
    stage.appendChild(this.el);
    this.text = '';
    this.anchorX = 0;
    this.width = 0;
    this.margin = 12;
  }

  /** Recompute the anchor position after a resize, then redraw. */
  layout(anchorRatio = 0.42) {
    const rect = this.stage.getBoundingClientRect();
    this.width = rect.width;
    this.anchorX = Math.round(rect.width * anchorRatio);
    this.margin = Math.max(8, Math.round(rect.width * 0.03));
    // The guide marks read the same position, so they line up with the anchor exactly.
    this.stage.parentElement?.style.setProperty('--anchor-x', `${this.anchorX}px`);
    if (this.text) this.render(this.text, true);
    return this.anchorX;
  }

  render(text, force = false) {
    if (text === this.text && !force) return;
    this.text = text;
    const { pre, anchor, post } = splitAnchor(text);
    if (this.pre.textContent !== pre) this.pre.textContent = pre;
    if (this.anchor.textContent !== anchor) this.anchor.textContent = anchor;
    if (this.post.textContent !== post) this.post.textContent = post;
    // Measure at scale 1.
    this.el.style.transform = 'none';
    const elRect = this.el.getBoundingClientRect();
    const aRect = this.anchor.getBoundingClientRect();
    const center = aRect.left - elRect.left + aRect.width / 2;
    const total = elRect.width;
    // FR-RDR-08: shrink words that don't fit; the anchor stays aligned.
    const left = Math.max(1, this.anchorX - this.margin);
    const right = Math.max(1, this.width - this.anchorX - this.margin);
    let scale = 1;
    if (center > left) scale = Math.min(scale, left / center);
    if (total - center > right) scale = Math.min(scale, right / (total - center));
    const x = this.anchorX - center * scale;
    this.el.style.transform = scale < 1 ? `translateX(${x}px) scale(${scale})` : `translateX(${x}px)`;
  }

  clear() {
    this.text = '';
    this.pre.textContent = '';
    this.anchor.textContent = '';
    this.post.textContent = '';
  }

  destroy() {
    this.el.remove();
  }
}
