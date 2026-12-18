/* ==========================================================================
   Keibstream Cinema OS — 10-Foot Smart TV D-Pad & Gamepad Spatial Navigation
   Works with: Smart TV Remotes (Tizen, webOS, Android TV, Fire TV),
               Keyboard Arrows, Xbox / PlayStation / Bluetooth Gamepads
   ========================================================================== */

const FOCUSABLE_SELECTOR = [
  'button:not([disabled]):not(.hidden)',
  'a[href]:not(.hidden)',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
  '.media-card',
  '.continue-card',
  '.episode-row'
].join(',');

export class TvNavigationController {
  constructor(player, onBack) {
    this.player = player;
    this.onBack = onBack || (() => {});
    this.enabled = false;
    this.lastFocused = null;
    this.gamepadRaf = null;
    this.lastPadTs = 0;
  }

  init() {
    window.addEventListener('keydown', (e) => this.handleKeydown(e));
    window.addEventListener('gamepadconnected', () => this.startGamepadLoop());
    if (navigator.getGamepads && Array.from(navigator.getGamepads()).some(Boolean)) {
      this.startGamepadLoop();
    }

    // Auto-detect Smart TV browser User-Agents (Tizen, webOS, Android TV, Fire TV, PS, Xbox)
    const ua = navigator.userAgent || '';
    if (/Tizen|Web0S|SmartTV|SMART-TV|BRAVIA|AFT|GoogleTV|Android TV|PlayStation|Xbox|AppleTV/i.test(ua)) {
      this.setTvMode(true);
    }
  }

  setTvMode(active) {
    this.enabled = Boolean(active);
    document.documentElement.dataset.mode = this.enabled ? 'tv' : 'standard';
    if (this.enabled) {
      this.focusFirstVisible();
    } else if (this.lastFocused) {
      this.lastFocused.classList.remove('tv-focused');
    }
  }

  getVisibleFocusables() {
    // Scope to open modal/drawer if one is active
    const openModal = document.querySelector('.player-overlay.open, .modal-backdrop.open .modal-panel, .drawer-panel.open, .tv-receiver-modal.open');
    const root = openModal || document.body;
    return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
      if (this.enabled && el.closest('.poster-quick-actions, .media-grid:not(.list-view) .list-row-actions')) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return false;
      const style = window.getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    });
  }

  focusElement(el) {
    if (!el) return;
    if (this.lastFocused) this.lastFocused.classList.remove('tv-focused');
    this.lastFocused = el;
    el.classList.add('tv-focused');
    el.focus({ preventScroll: true });
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }

  focusFirstVisible() {
    const list = this.getVisibleFocusables();
    const preferred = list.find((el) => el.classList.contains('media-card') || el.classList.contains('btn-primary')) || list[0];
    if (preferred) this.focusElement(preferred);
  }

  moveDirection(dir) {
    const candidates = this.getVisibleFocusables();
    if (!candidates.length) return;
    const current = document.activeElement && candidates.includes(document.activeElement)
      ? document.activeElement
      : (this.lastFocused && candidates.includes(this.lastFocused) ? this.lastFocused : null);

    if (!current) {
      this.focusElement(candidates[0]);
      return;
    }

    const r = current.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;

    let best = null;
    let bestScore = Infinity;

    for (const el of candidates) {
      if (el === current) continue;
      const er = el.getBoundingClientRect();
      const ex = er.left + er.width / 2;
      const ey = er.top + er.height / 2;
      const dx = ex - cx;
      const dy = ey - cy;

      if (dir === 'right' && dx <= 6) continue;
      if (dir === 'left' && dx >= -6) continue;
      if (dir === 'down' && dy <= 6) continue;
      if (dir === 'up' && dy >= -6) continue;

      const primary = (dir === 'left' || dir === 'right') ? Math.abs(dx) : Math.abs(dy);
      const orthogonal = (dir === 'left' || dir === 'right') ? Math.abs(dy) : Math.abs(dx);
      const score = primary + orthogonal * 2.4;

      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }

    if (best) this.focusElement(best);
  }

  handleKeydown(e) {
    const tag = (e.target && e.target.tagName) || '';
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) && !(e.target.type === 'checkbox' || e.target.type === 'range');

    // Touches des télécommandes de TV (Samsung Tizen, LG webOS, Android TV, Fire TV)
    const kc = e.keyCode;
    const p = this.player;
    if (kc === 415 || e.key === 'MediaPlay') { if (p.isOpen) p.els.video.play().catch(() => {}); return; }
    if (kc === 19 || e.key === 'MediaPause') { if (p.isOpen) p.els.video.pause(); return; }
    if (kc === 10252 || e.key === 'MediaPlayPause') { if (p.isOpen) p.togglePlay(); return; }
    if (kc === 413 || e.key === 'MediaStop') { if (p.isOpen) p.close(); return; }
    if (kc === 412 || e.key === 'MediaRewind') { if (p.isOpen) p.seekDelta(-30); return; }
    if (kc === 417 || e.key === 'MediaFastForward') { if (p.isOpen) p.seekDelta(30); return; }
    if (e.key === 'MediaTrackNext') { if (p.isOpen) p.playNext(); return; }

    // Lecteur ouvert : il traite d'abord ses propres touches
    if (p.isOpen && !typing) {
      if (p.handleKey(e)) {
        e.preventDefault();
        return;
      }
    }

    const isBack = kc === 10009 || kc === 461 || e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack';
    if (isBack) {
      if (typing && e.key !== 'Escape') return;
      e.preventDefault();
      this.onBack();
      return;
    }
    if (p.isOpen || typing) return;

    // Navigation spatiale aux flèches (mode TV)
    if (this.enabled && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
      this.moveDirection(map[e.key]);
      return;
    }

    if (this.enabled && e.key === 'Enter' && document.activeElement && document.activeElement !== document.body) {
      const el = document.activeElement;
      if (el.matches('.media-card, .continue-card, .episode-row, .series-card')) {
        e.preventDefault();
        el.click();
      }
    }
  }

  startGamepadLoop() {
    if (this.gamepadRaf) return;
    const tick = (ts) => {
      const pads = navigator.getGamepads ? Array.from(navigator.getGamepads()).filter(Boolean) : [];
      if (!pads.length) {
        this.gamepadRaf = null;
        return;
      }
      if (ts - this.lastPadTs > 175) {
        const gp = pads[0];
        const axX = gp.axes[0] || 0;
        const axY = gp.axes[1] || 0;
        const b = gp.buttons;
        let acted = true;

        if (b[12]?.pressed || axY < -0.6) this.moveDirection('up');
        else if (b[13]?.pressed || axY > 0.6) this.moveDirection('down');
        else if (b[14]?.pressed || axX < -0.6) this.moveDirection('left');
        else if (b[15]?.pressed || axX > 0.6) this.moveDirection('right');
        else if (b[0]?.pressed) {
          const el = document.activeElement;
          if (el && el !== document.body && el.matches('button, a, .media-card, .continue-card, .episode-row')) el.click();
          else if (this.player.isOpen) this.player.togglePlay();
          else if (this.lastFocused) this.lastFocused.click();
        } else if (b[9]?.pressed && this.player.isOpen) {
          this.player.togglePlay();
        } else if (b[4]?.pressed && this.player.isOpen) {
          this.player.seekDelta(-30);
        } else if (b[5]?.pressed && this.player.isOpen) {
          this.player.seekDelta(30);
        } else if (b[1]?.pressed) {
          this.onBack();
        } else {
          acted = false;
        }
        if (acted) {
          if (!this.enabled) this.setTvMode(true);
          this.lastPadTs = ts;
        }
      }
      this.gamepadRaf = requestAnimationFrame(tick);
    };
    this.gamepadRaf = requestAnimationFrame(tick);
  }
}
