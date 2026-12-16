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
  '.continue-card'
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
    const openModal = document.querySelector('.modal-backdrop.open .modal-panel, .drawer-panel.open, .tv-receiver-modal.open');
    const root = openModal || document.body;
    return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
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
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag);

    // Smart TV hardware remote keys (Samsung Tizen, LG webOS, Android TV)
    const kc = e.keyCode;
    if (kc === 415 || e.key === 'MediaPlay') { this.player.els.video?.play(); return; }
    if (kc === 19 || e.key === 'MediaPause') { this.player.els.video?.pause(); return; }
    if (e.key === 'MediaPlayPause') { if (this.player.isOpen) this.player.togglePlay(); return; }
    if (kc === 413 || e.key === 'MediaStop') { if (this.player.isOpen) this.player.close(); return; }
    if (kc === 412 || e.key === 'MediaRewind') { if (this.player.isOpen) this.player.seekDelta(-15); return; }
    if (kc === 417 || e.key === 'MediaFastForward') { if (this.player.isOpen) this.player.seekDelta(15); return; }
    if (kc === 10009 || kc === 461 || e.key === 'Escape') {
      e.preventDefault();
      this.onBack();
      return;
    }

    // Player-specific hotkeys
    if (this.player.isOpen) {
      if (typing) return;
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); this.player.togglePlay(); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); this.player.seekDelta(10); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); this.player.seekDelta(-10); }
      else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const v = this.player.els.video;
        v.volume = Math.min(1, v.volume + 0.1);
        this.player.els.volume.value = v.volume;
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const v = this.player.els.video;
        v.volume = Math.max(0, v.volume - 0.1);
        this.player.els.volume.value = v.volume;
      } else if (e.key.toLowerCase() === 'f') { e.preventDefault(); this.player.toggleFullscreen(); }
      else if (e.key.toLowerCase() === 'm') { e.preventDefault(); this.player.toggleMute(); }
      else if (e.key.toLowerCase() === 'p') { e.preventDefault(); this.player.togglePip(); }
      else if (e.key.toLowerCase() === 'c') {
        e.preventDefault();
        this.player.els.popover.classList.toggle('open');
        this.player.renderPopover();
      }
      return;
    }

    if (typing) return;

    // Spatial D-Pad navigation when in TV mode (or using arrows on cards)
    if (this.enabled && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      const map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
      this.moveDirection(map[e.key]);
      return;
    }

    if (this.enabled && e.key === 'Enter' && this.lastFocused) {
      e.preventDefault();
      this.lastFocused.click();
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
          if (this.player.isOpen) this.player.togglePlay();
          else if (this.lastFocused) this.lastFocused.click();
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
