// Classic PC QQ-Billiards + Mobile Landscape Relative-Drag Control System:
// 1. PC Mouse: 1:1 white 4-dot Ghost Ball, LMB lock -> oscillating power -> LMB/Space shoot, RMB/Esc cancel.
// 2. Mobile Touch: Ghost Ball spawns at table center; single-finger relative drag with velocity-adaptive
//    precision moves aim point without finger occlusion; dedicated right-rail Lock/Shoot/Cancel buttons.
// 3. Spin Disc & Green Elevation Fan use unified Pointer Events (smooth mouse + touch drag), auto-reset after shot.
import { CONST } from '../../engine/constants.js';

export function createQQControls({
  canvas,
  spinCanvas,
  elevCanvas,
  powerCanvas,
  spinLabelEl,
  elevLabelEl,
  powerLabelEl,
  resetSpinBtn,
  getCueBall,
  canAimNow,
  onShoot,
  onControlChange,
}) {
  const state = {
    mouseX: CONST.TABLE_CX,
    mouseY: CONST.TABLE_CY,
    mouseInside: false,
    inputMode: 'mouse',       // 'mouse' | 'touch'
    virtualAimActive: false,  // true in touch mode so ghost ball & previews stay visible without hover
    angle: 0,
    locked: false,
    lockedDist: 220,    // Exact distance captured when locking aim!
    // Oscillating power meter (0.04..1.0)
    powerPhase: 0,      // radians; sin-eased sweep (~1.25s per sweep)
    power: 0.08,
    // QQ Spin & Elevation (auto-reset after shot!)
    spinX: 0,           // -1 (left) .. +1 (right)
    spinY: 0,           // -1 (low/draw) .. +1 (high/follow)
    elevation: 0,       // 0 .. 70 deg (Massé curve)
  };

  let spinPointerId = null;
  let elevPointerId = null;

  function notifyChange() {
    if (onControlChange) onControlChange(state);
  }

  function resetSpinAndElev() {
    state.spinX = 0;
    state.spinY = 0;
    state.elevation = 0;
    renderDockWidgets();
    notifyChange();
  }

  function unlockAim() {
    const wasLocked = state.locked;
    state.locked = false;
    state.powerPhase = 0;
    state.power = 0.08;
    renderDockWidgets();
    if (wasLocked) notifyChange();
  }

  function clampCursor(x, y, clampBounds) {
    if (clampBounds) {
      return {
        x: Math.max(clampBounds.left, Math.min(clampBounds.right, x)),
        y: Math.max(clampBounds.top, Math.min(clampBounds.bottom, y)),
      };
    }
    return {
      x: Math.max(12, Math.min(CONST.CANVAS_W - 12, x)),
      y: Math.max(12, Math.min(CONST.CANVAS_H - 12, y)),
    };
  }

  function updateAngleFromMouse() {
    const cue = getCueBall();
    if (!cue || cue.pocketed) return;
    const dx = state.mouseX - cue.x;
    const dy = state.mouseY - cue.y;
    if (Math.hypot(dx, dy) > 4) {
      state.angle = Math.atan2(dy, dx);
    }
  }

  function describeSpin() {
    const { spinX, spinY } = state;
    const parts = [];
    if (spinY > 0.18) parts.push('高杆');
    else if (spinY < -0.18) parts.push('低杆');
    if (spinX < -0.18) parts.push('左塞');
    else if (spinX > 0.18) parts.push('右塞');
    return parts.length ? parts.join('+') : '中杆';
  }

  function renderDockWidgets() {
    // 1. Curved Arc Power Gauge (matches QQ Billiards screenshot bottom-right!)
    if (powerCanvas) {
      const ctx = powerCanvas.getContext('2d');
      const w = powerCanvas.width;
      const h = powerCanvas.height;
      ctx.clearRect(0, 0, w, h);

      const cx = w * 0.88;
      const cy = h * 0.52;
      const outerR = h * 0.44;
      const innerR = h * 0.25;
      const startAng = Math.PI * 0.62; // bottom-left (MAX)
      const endAng = Math.PI * 1.38;   // top-left (0%)

      // Metallic arc backing
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, outerR, startAng, endAng);
      ctx.arc(cx, cy, innerR, endAng, startAng, true);
      ctx.closePath();
      ctx.fillStyle = '#0e131b';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = state.locked ? '#fbbf24' : '#4a3d2f';
      ctx.stroke();

      // Active power fill from top (endAng) sweeping down toward MAX (startAng)
      const fillRatio = state.locked ? state.power : 0;
      if (fillRatio > 0.01) {
        const curAng = endAng - (endAng - startAng) * fillRatio;
        const grad = ctx.createLinearGradient(0, 12, 0, h - 12);
        grad.addColorStop(0, '#34d399');
        grad.addColorStop(0.55, '#fbbf24');
        grad.addColorStop(1, '#ef4444');
        ctx.beginPath();
        ctx.arc(cx, cy, outerR - 2.5, curAng, endAng);
        ctx.arc(cx, cy, innerR + 2.5, endAng, curAng, true);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
      }

      // Tick notches
      ctx.strokeStyle = 'rgba(255,255,255,0.22)';
      ctx.lineWidth = 1.2;
      for (let i = 1; i <= 4; i++) {
        const a = endAng - ((endAng - startAng) * i) / 5;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * (innerR + 2), cy + Math.sin(a) * (innerR + 2));
        ctx.lineTo(cx + Math.cos(a) * (outerR - 2), cy + Math.sin(a) * (outerR - 2));
        ctx.stroke();
      }

      ctx.fillStyle = state.locked && state.power > 0.9 ? '#fde047' : '#cbd5e1';
      ctx.font = '900 10px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText('MAX', 6, h - 6);
      ctx.restore();
    }

    if (powerLabelEl) {
      powerLabelEl.textContent = state.locked
        ? `${Math.round(state.power * 100)}%`
        : state.inputMode === 'touch'
          ? '待锁线'
          : '点击锁线';
    }

    // 2. Classic White Cue Ball Spin Selector
    if (spinCanvas) {
      const ctx = spinCanvas.getContext('2d');
      const w = spinCanvas.width;
      const h = spinCanvas.height;
      const cx = w / 2;
      const cy = h / 2;
      const r = w * 0.44;
      ctx.clearRect(0, 0, w, h);

      ctx.save();
      // 3D glossy cue ball
      const grad = ctx.createRadialGradient(cx - r * 0.32, cy - r * 0.32, r * 0.1, cx, cy, r);
      grad.addColorStop(0, '#ffffff');
      grad.addColorStop(0.65, '#e2e8f0');
      grad.addColorStop(1, '#94a3b8');
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#64748b';
      ctx.stroke();

      // Crosshair & safe inner ring
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.25)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy);
      ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.72, 0, Math.PI * 2);
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      // Hit dot (top = +spinY -> smaller canvas y)
      const dotX = cx + state.spinX * r * 0.76;
      const dotY = cy - state.spinY * r * 0.76;
      ctx.beginPath();
      ctx.arc(dotX, dotY, 6, 0, Math.PI * 2);
      ctx.fillStyle = Math.hypot(state.spinX, state.spinY) > 0.12 ? '#2563eb' : '#ef4444';
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();
      ctx.restore();
    }

    if (spinLabelEl) {
      spinLabelEl.textContent = describeSpin();
    }

    // 3. Green Elevation Angle Fan (0° - 70° Massé Curve)
    if (elevCanvas) {
      const ctx = elevCanvas.getContext('2d');
      const w = elevCanvas.width;
      const h = elevCanvas.height;
      ctx.clearRect(0, 0, w, h);

      const ox = 10;
      const oy = h - 10;
      const rad = Math.min(w, h) - 18;
      const maxRad = (CONST.SPIN.MAX_ELEVATION_DEG * Math.PI) / 180;
      const curRad = (state.elevation * Math.PI) / 180;

      ctx.save();
      // Background sector (0..70 deg upward)
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.arc(ox, oy, rad, -maxRad, 0);
      ctx.closePath();
      ctx.fillStyle = 'rgba(16, 185, 129, 0.18)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = 'rgba(52, 211, 153, 0.55)';
      ctx.stroke();

      // Active green angle wedge
      if (state.elevation > 0.5) {
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.arc(ox, oy, rad, -curRad, 0);
        ctx.closePath();
        ctx.fillStyle = 'rgba(34, 197, 94, 0.65)';
        ctx.fill();
      }

      // Cue elevation rod indicator
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + Math.cos(-curRad) * (rad + 4), oy + Math.sin(-curRad) * (rad + 4));
      ctx.strokeStyle = state.elevation > 1 ? '#fde047' : '#e2e8f0';
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Origin ball
      ctx.beginPath();
      ctx.arc(ox, oy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.restore();
    }

    if (elevLabelEl) {
      elevLabelEl.textContent = `${Math.round(state.elevation)}°`;
    }
  }

  function applySpinPointer(e) {
    const rect = spinCanvas.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const maxR = Math.max(10, rect.width * 0.36);
    let dx = (e.clientX - cx) / maxR;
    let dy = -(e.clientY - cy) / maxR; // up = positive topspin
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
    // Snap near center for clean stun shot
    if (m < 0.14) { dx = 0; dy = 0; }
    state.spinX = dx;
    state.spinY = dy;
    renderDockWidgets();
    notifyChange();
  }

  function applyElevPointer(e) {
    const rect = elevCanvas.getBoundingClientRect();
    const ox = rect.left + 10;
    const oy = rect.bottom - 10;
    const dx = Math.max(2, e.clientX - ox);
    const dy = Math.max(0, oy - e.clientY);
    const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
    const clamped = Math.max(0, Math.min(CONST.SPIN.MAX_ELEVATION_DEG, deg));
    state.elevation = clamped < 4 ? 0 : Math.round(clamped);
    renderDockWidgets();
    notifyChange();
  }

  if (spinCanvas) {
    spinCanvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      spinPointerId = e.pointerId;
      try { spinCanvas.setPointerCapture(e.pointerId); } catch {}
      applySpinPointer(e);
    });
    spinCanvas.addEventListener('pointermove', (e) => {
      if (spinPointerId !== e.pointerId) return;
      e.preventDefault();
      applySpinPointer(e);
    });
    const endSpin = (e) => {
      if (spinPointerId !== e.pointerId) return;
      spinPointerId = null;
      try { spinCanvas.releasePointerCapture(e.pointerId); } catch {}
    };
    spinCanvas.addEventListener('pointerup', endSpin);
    spinCanvas.addEventListener('pointercancel', endSpin);
  }
  if (elevCanvas) {
    elevCanvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      elevPointerId = e.pointerId;
      try { elevCanvas.setPointerCapture(e.pointerId); } catch {}
      applyElevPointer(e);
    });
    elevCanvas.addEventListener('pointermove', (e) => {
      if (elevPointerId !== e.pointerId) return;
      e.preventDefault();
      applyElevPointer(e);
    });
    const endElev = (e) => {
      if (elevPointerId !== e.pointerId) return;
      elevPointerId = null;
      try { elevCanvas.releasePointerCapture(e.pointerId); } catch {}
    };
    elevCanvas.addEventListener('pointerup', endElev);
    elevCanvas.addEventListener('pointercancel', endElev);
  }
  if (resetSpinBtn) {
    resetSpinBtn.addEventListener('click', () => resetSpinAndElev());
  }

  // Keyboard precision micro-adjust & shoot/cancel
  window.addEventListener('keydown', (e) => {
    if (!canAimNow()) return;
    const step = e.shiftKey ? 0.0022 : 0.009;
    if (e.key === 'ArrowLeft' || e.key === 'z' || e.key === 'Z') {
      state.angle -= step;
      e.preventDefault();
    } else if (e.key === 'ArrowRight' || e.key === 'x' || e.key === 'X') {
      state.angle += step;
      e.preventDefault();
    } else if (e.code === 'Space' && state.locked) {
      e.preventDefault();
      fireLockedShot();
    } else if (e.key === 'Escape' && state.locked) {
      unlockAim();
    }
  });

  function lockAim() {
    if (!canAimNow() || state.locked) return false;
    updateAngleFromMouse();
    const cue = getCueBall();
    if (cue && !cue.pocketed) {
      state.lockedDist = Math.max(cue.r * 2.2, Math.hypot(state.mouseX - cue.x, state.mouseY - cue.y));
    }
    state.locked = true;
    state.powerPhase = 0;
    state.power = 0.06;
    renderDockWidgets();
    notifyChange();
    return true;
  }

  function fireLockedShot() {
    if (!state.locked) return false;
    const shotPayload = {
      angle: state.angle,
      power: state.power,
      spinX: state.spinX,
      spinY: state.spinY,
      elevation: state.elevation,
    };
    unlockAim();
    resetSpinAndElev(); // Auto-reset spin & angle after every shot like QQ Billiards!
    onShoot(shotPayload);
    return true;
  }

  function setVirtualCursor(x, y, { updateAngle = true, clampBounds = null } = {}) {
    const pt = clampCursor(x, y, clampBounds);
    state.mouseX = pt.x;
    state.mouseY = pt.y;
    if (updateAngle && !state.locked) {
      updateAngleFromMouse();
    }
  }

  function resetCursorToCenter(cue = getCueBall(), clampBounds = null) {
    let tx = CONST.TABLE_CX;
    let ty = CONST.TABLE_CY;
    if (cue && !cue.pocketed) {
      const distToCenter = Math.hypot(tx - cue.x, ty - cue.y);
      if (distToCenter < Math.max(44, cue.r * 3.2)) {
        // Cue ball sits right on center spot -> safely offset toward wider side of table
        tx = cue.x <= CONST.TABLE_CX ? CONST.TABLE_CX + 150 : CONST.TABLE_CX - 150;
      }
    }
    setVirtualCursor(tx, ty, { updateAngle: true, clampBounds });
  }

  function applyRelativeDrag(dxCss, dyCss, dtMs, canvasRect, { updateAngle = true, clampBounds = null } = {}) {
    if (!canvasRect || canvasRect.width <= 0 || canvasRect.height <= 0) return;
    const distCss = Math.hypot(dxCss, dyCss);
    if (distCss < 0.01) return;

    // Velocity-adaptive sensitivity curve:
    // - Slow finger drag (< 70 px/s)  -> ~0.32x sub-pixel micro-aiming for razor-thin cuts
    // - Mid speed (70..420 px/s)      -> smoothstep ramp
    // - Fast flick (> 420 px/s)       -> up to ~1.55x effortless cross-table sweep
    const dtSec = Math.max(0.008, Math.min(0.08, dtMs / 1000));
    const speedPxSec = distCss / dtSec;
    const t = Math.max(0, Math.min(1, (speedPxSec - 65) / 365));
    const smooth = t * t * (3 - 2 * t);
    const extraFast = speedPxSec > 430 ? Math.min(0.2, (speedPxSec - 430) / 1400) : 0;
    const gain = 0.32 + smooth * 1.13 + extraFast;

    const scaleX = CONST.CANVAS_W / canvasRect.width;
    const scaleY = CONST.CANVAS_H / canvasRect.height;
    setVirtualCursor(
      state.mouseX + dxCss * scaleX * gain,
      state.mouseY + dyCss * scaleY * gain,
      { updateAngle, clampBounds }
    );
  }

  renderDockWidgets();

  return {
    state,
    describeSpin,
    resetSpinAndElev,
    unlockAim,
    lockAim,
    fireLockedShot,
    setVirtualCursor,
    resetCursorToCenter,
    applyRelativeDrag,

    setInputMode(mode) {
      if (state.inputMode === mode) return;
      state.inputMode = mode;
      state.virtualAimActive = mode === 'touch';
      renderDockWidgets();
      notifyChange();
    },

    setVirtualAimActive(active) {
      state.virtualAimActive = !!active;
    },

    onCanvasMouseMove(x, y) {
      state.mouseX = x;
      state.mouseY = y;
      if (!state.locked) {
        updateAngleFromMouse();
      }
    },

    onCanvasMouseEnter() { state.mouseInside = true; },
    onCanvasMouseLeave() { state.mouseInside = false; },

    onCanvasLeftClick(x, y) {
      state.mouseX = x;
      state.mouseY = y;
      if (!canAimNow()) return false;
      if (!state.locked) {
        return lockAim();
      }
      return fireLockedShot();
    },

    onCanvasRightClick() {
      if (state.locked) {
        unlockAim();
        return true;
      }
      return false;
    },

    update(dtSec) {
      if (state.locked) {
        if (!canAimNow()) {
          unlockAim();
          return;
        }
        // Smooth ~1.2s per one-way sweep (slight ease at 0% and 100% endpoints for great control!)
        state.powerPhase += dtSec * (Math.PI / 1.2);
        const eased = 0.5 - 0.5 * Math.cos(state.powerPhase);
        state.power = 0.05 + eased * 0.95;
        renderDockWidgets();
      }
    },
  };
}
