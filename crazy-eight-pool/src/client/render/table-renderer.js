// Classic Billiard Parlor Table Renderer (Warm Wood Rails + Burgundy/Emerald Top-Lit Felt + QQ Ghost Ball)
import { CONST } from '../../engine/constants.js';
import {
  canShootNow,
  findPocketByUid,
  getActiveShooterBall,
  getAllPockets,
  getBallOwner,
  getCueBall,
  getEffectiveBaseBallRadius,
  getPlayBounds,
  getPocketCaptureRadius,
  isBloatedBall,
  isEggBall,
  isFrozenBall,
  isMatchPoint,
  isOpenTable,
  isPowderKegBall,
  isSnookerActive,
} from '../../engine/cards.js';
import {
  getPaintBombTargets,
  getStarLaserTargets,
  isLegalCircleSpot,
  isLegalCueSpot,
} from '../../engine/helpers.js';
import { createBall3DTracker } from './ball-3d.js';

const FELT_THEMES = {
  burgundy: {
    name: '经典酒红',
    railEdge: '#3e1e18',
    feltCenter: '#6e3338',
    feltMid: '#552429',
    feltOuter: '#351418',
    cushionInner: '#40181d',
    lineColor: 'rgba(255, 240, 220, 0.16)',
  },
  emerald: {
    name: '经典祖母绿',
    railEdge: '#0e3c2b',
    feltCenter: '#187856',
    feltMid: '#10583f',
    feltOuter: '#083626',
    cushionInner: '#0c3a2a',
    lineColor: 'rgba(255, 255, 255, 0.14)',
  },
};

export function createTableRenderer(canvas) {
  const ctx = canvas.getContext('2d');
  let feltTheme = 'burgundy'; // Default matches user's classic QQ Billiards screenshot!
  let animTime = 0;
  let screenShake = 0;
  const vfxList = [];
  const ball3D = createBall3DTracker();

  function drawRoundedRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawBadge(x, y, text, color) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, 11.5, 0, Math.PI * 2);
    ctx.fillStyle = '#0c1018';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = color;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '900 9.5px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  function drawLaserBandStrip(x1, y1, x2, y2, halfW, fillStyle, strokeStyle, bounds) {
    let dx = x2 - x1;
    let dy = y2 - y1;
    let len = Math.hypot(dx, dy);
    if (len < 1) { dx = 1; dy = 0; len = 1; }
    const angle = Math.atan2(dy / len, dx / len);
    ctx.save();
    ctx.beginPath();
    ctx.rect(bounds.left, bounds.top, bounds.width, bounds.height);
    ctx.clip();
    ctx.translate(x1, y1);
    ctx.rotate(angle);
    ctx.fillStyle = fillStyle;
    ctx.fillRect(-1400, -halfW, 2800, halfW * 2);
    if (strokeStyle) {
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = 2.2;
      ctx.strokeRect(-1400, -halfW, 2800, halfW * 2);
    }
    ctx.restore();
  }

  function drawWoodFrame(state, theme) {
    // Rich 3D beveled walnut & maple frame inspired by classic QQ Billiards
    const outerGrad = ctx.createLinearGradient(0, 0, 0, CONST.CANVAS_H);
    outerGrad.addColorStop(0, '#c07a42');
    outerGrad.addColorStop(0.14, '#925225');
    outerGrad.addColorStop(0.5, '#683618');
    outerGrad.addColorStop(0.86, '#8f4f24');
    outerGrad.addColorStop(1, '#4c2410');
    drawRoundedRect(14, 8, CONST.CANVAS_W - 28, CONST.CANVAS_H - 16, 26);
    ctx.fillStyle = outerGrad;
    ctx.fill();

    // Rich wood-grain texture bands
    ctx.save();
    drawRoundedRect(14, 8, CONST.CANVAS_W - 28, CONST.CANVAS_H - 16, 26);
    ctx.clip();
    ctx.strokeStyle = 'rgba(255, 224, 178, 0.11)';
    ctx.lineWidth = 2.2;
    for (let y = 14; y < CONST.CANVAS_H - 8; y += 9) {
      ctx.beginPath();
      ctx.moveTo(14, y);
      ctx.bezierCurveTo(320, y + 5, 720, y - 5, CONST.CANVAS_W - 14, y);
      ctx.stroke();
    }
    // Inner dark mahogany rail shadow bevel
    ctx.strokeStyle = 'rgba(24, 10, 4, 0.55)';
    ctx.lineWidth = 10;
    drawRoundedRect(20, 14, CONST.CANVAS_W - 40, CONST.CANVAS_H - 28, 22);
    ctx.stroke();
    ctx.restore();

    // Outer brass / special-effect rim
    drawRoundedRect(14, 8, CONST.CANVAS_W - 28, CONST.CANVAS_H - 16, 26);
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = state.blackHolePartyTurn
      ? '#a78bfa'
      : state.blindBox
        ? '#c084fc'
        : '#dfb162';
    ctx.stroke();

    // Corner bronze / leather guard plates (classic QQ Billiards parlor look!)
    const corners = [
      [14, 8, 1, 1],
      [CONST.CANVAS_W - 14, 8, -1, 1],
      [14, CONST.CANVAS_H - 8, 1, -1],
      [CONST.CANVAS_W - 14, CONST.CANVAS_H - 8, -1, -1],
    ];
    for (const [cx, cy, sx, sy] of corners) {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(sx, sy);
      ctx.beginPath();
      ctx.moveTo(0, 26);
      ctx.quadraticCurveTo(0, 0, 26, 0);
      ctx.lineTo(82, 0);
      ctx.lineTo(66, 32);
      ctx.lineTo(32, 66);
      ctx.lineTo(0, 82);
      ctx.closePath();
      const cg = ctx.createLinearGradient(0, 0, 72, 72);
      cg.addColorStop(0, '#5a3922');
      cg.addColorStop(0.5, '#341e12');
      cg.addColorStop(1, '#24130b');
      ctx.fillStyle = cg;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#d4a359';
      ctx.stroke();
      ctx.restore();
    }

    // Brass decorative sighting diamonds along top & bottom rails
    ctx.fillStyle = '#f8dfa0';
    const diamondXs = [210, 365, 675, 830];
    for (const dx of diamondXs) {
      for (const dy of [29, CONST.CANVAS_H - 29]) {
        ctx.save();
        ctx.translate(dx, dy);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-3.8, -3.8, 7.6, 7.6);
        ctx.restore();
      }
    }

    // Inner cushioned rail trim
    drawRoundedRect(
      CONST.BASE_LEFT - 14,
      CONST.BASE_TOP - 14,
      CONST.BASE_WIDTH + 28,
      CONST.BASE_HEIGHT + 28,
      14
    );
    ctx.fillStyle = theme.cushionInner;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(0,0,0,0.58)';
    ctx.stroke();

    // Top-lit parlor felt radial gradient
    const feltGrad = ctx.createRadialGradient(
      CONST.TABLE_CX, CONST.TABLE_CY, 30,
      CONST.TABLE_CX, CONST.TABLE_CY, 560
    );
    feltGrad.addColorStop(0, theme.feltCenter);
    feltGrad.addColorStop(0.65, theme.feltMid);
    feltGrad.addColorStop(1, theme.feltOuter);
    ctx.fillStyle = feltGrad;
    ctx.fillRect(CONST.BASE_LEFT, CONST.BASE_TOP, CONST.BASE_WIDTH, CONST.BASE_HEIGHT);

    // Subtle inner cushion drop shadow
    ctx.save();
    ctx.strokeStyle = 'rgba(0,0,0,0.46)';
    ctx.lineWidth = 8;
    ctx.strokeRect(CONST.BASE_LEFT + 2, CONST.BASE_TOP + 2, CONST.BASE_WIDTH - 4, CONST.BASE_HEIGHT - 4);
    ctx.restore();
  }

  function traceEggPath(r) {
    // True asymmetric egg contour: slightly pointed right tip (+1.34r), rounder left base (-1.18r)
    const rxFront = r * 1.34;
    const rxBack = r * 1.18;
    const ry = r * 0.80;
    ctx.beginPath();
    ctx.moveTo(rxFront, 0);
    ctx.bezierCurveTo(rxFront * 0.92, ry * 0.72, rxBack * 0.25, ry * 1.06, -rxBack * 0.35, ry * 0.98);
    ctx.bezierCurveTo(-rxBack * 0.98, ry * 0.88, -rxBack, ry * 0.42, -rxBack, 0);
    ctx.bezierCurveTo(-rxBack, -ry * 0.42, -rxBack * 0.98, -ry * 0.88, -rxBack * 0.35, -ry * 0.98);
    ctx.bezierCurveTo(rxBack * 0.25, -ry * 1.06, rxFront * 0.92, -ry * 0.72, rxFront, 0);
    ctx.closePath();
  }

  function drawBall(state, b, elevated) {
    const masked = b.masked || b.type === 'masked';
    const bloated = !masked && isBloatedBall(state, b);
    const isEgg = !masked && (b.isEgg || isEggBall(state, b));
    const isKeg = !!(b.powderKeg || isPowderKegBall(state, b));
    const timid = !masked && b.type === 'eight' && state.timidEight && state.timidEight.roundsLeft > 0;
    const drawR = elevated ? b.r * 1.15 : b.r;
    const yLift = elevated ? -10 : 0;
    const bx = b.x;
    const by = b.y + yLift;

    ctx.save();

    // Soft parlor drop shadow (oval if Egg!)
    if (isEgg) {
      ctx.save();
      ctx.translate(b.x + (elevated ? 6 : 2.5), b.y + (elevated ? 10 : 3.5));
      ctx.rotate(b.eggAngle || 0);
      traceEggPath(drawR);
      ctx.fillStyle = elevated ? 'rgba(0,0,0,0.55)' : 'rgba(0,0,0,0.42)';
      ctx.fill();
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.arc(b.x + (elevated ? 6 : 2.5), b.y + (elevated ? 10 : 3.5), drawR, 0, Math.PI * 2);
      ctx.fillStyle = elevated ? 'rgba(0,0,0,0.55)' : 'rgba(0,0,0,0.42)';
      ctx.fill();
    }

    // Active Cue Form aura
    if (b.type === 'cue' && state.activeCueCard) {
      const col =
        state.activeCueCard === 'cue_shovel'
          ? '#fbbf24'
          : state.activeCueCard === 'cue_brake'
            ? '#fb923c'
            : state.activeCueCard === 'cue_twin'
              ? '#22d3ee'
              : state.activeCueCard === 'cue_magnet'
                ? '#f472b6'
                : state.activeCueCard === 'cue_gatling'
                  ? '#f59e0b'
                  : '#a78bfa';
      ctx.beginPath();
      ctx.arc(bx, by, drawR + 5 + Math.sin(animTime * 9) * 2, 0, Math.PI * 2);
      ctx.strokeStyle = col;
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // Black 8 Unsealed Shield Ring vs Match-Point Unlock Aura!
    if (!masked && b.type === 'eight') {
      const matchPt = isMatchPoint(state, state.turn);
      ctx.beginPath();
      ctx.arc(bx, by, drawR + 5 + Math.sin(animTime * (matchPt ? 10 : 4)) * 1.8, 0, Math.PI * 2);
      if (matchPt) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 3;
        ctx.stroke();
      } else {
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.78)';
        ctx.lineWidth = 2.2;
        ctx.setLineDash([5, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // Neutral Golden Ball radiant halo
    if (b.type === 'gold_ball') {
      const gHalo = ctx.createRadialGradient(bx, by, drawR * 0.5, bx, by, drawR + 14);
      gHalo.addColorStop(0, 'rgba(254, 240, 138, 0.65)');
      gHalo.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.beginPath();
      ctx.arc(bx, by, drawR + 14, 0, Math.PI * 2);
      ctx.fillStyle = gHalo;
      ctx.fill();
    }

    // Bloated pulsing warning rim
    if (bloated) {
      ctx.beginPath();
      ctx.arc(bx, by, drawR + 3 + Math.sin(animTime * 7) * 1.5, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(244, 114, 182, 0.78)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // Frozen crystal lock aura (定身术)
    const frozen = !!(b.frozen || isFrozenBall(state, b));
    if (frozen) {
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
        const hx = bx + Math.cos(a) * (drawR + 5.5);
        const hy = by + Math.sin(a) * (drawR + 5.5);
        if (i === 0) ctx.moveTo(hx, hy);
        else ctx.lineTo(hx, hy);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(56, 189, 248, 0.28)';
      ctx.fill();
      ctx.lineWidth = 2.4;
      ctx.strokeStyle = '#7dd3fc';
      ctx.stroke();
      ctx.restore();
    }

    // Powder Keg flashing hazard aura (连环火药桶)
    if (isKeg) {
      const kegPulse = Math.sin(animTime * 13) * 2;
      ctx.beginPath();
      ctx.arc(bx, by, drawR + 5.5 + kegPulse, 0, Math.PI * 2);
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 2.8;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Ball body (Egg-shaped contour when Egg-cursed, else True 3D Quaternion Rolling Sphere!)
    if (isEgg) {
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(b.eggAngle || 0);
      traceEggPath(drawR);
      ctx.save();
      ctx.clip();
      ball3D.draw3DBallSurface(ctx, state, b, 0, 0, drawR * 1.24, animTime, false, false);
      // Warm eggshell tint + cute subtle speckles so egg shape reads at a glance!
      ctx.fillStyle = 'rgba(254, 243, 199, 0.24)';
      ctx.fillRect(-drawR * 1.5, -drawR * 1.5, drawR * 3, drawR * 3);
      ctx.fillStyle = 'rgba(180, 120, 60, 0.26)';
      ctx.beginPath(); ctx.arc(drawR * 0.45, -drawR * 0.22, 1.5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(-drawR * 0.55, drawR * 0.28, 1.7, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(drawR * 0.12, drawR * 0.42, 1.3, 0, Math.PI * 2); ctx.fill();
      ctx.restore();

      // Eggshell rim
      traceEggPath(drawR);
      ctx.lineWidth = 2.0;
      ctx.strokeStyle = '#fef3c7';
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.beginPath();
      ctx.arc(bx, by, drawR, 0, Math.PI * 2);
      ctx.save();
      ctx.clip();
      ball3D.draw3DBallSurface(ctx, state, b, bx, by, drawR, animTime, masked, timid);
      ctx.restore();

      // Rim
      ctx.beginPath();
      ctx.arc(bx, by, drawR, 0, Math.PI * 2);
      ctx.lineWidth = masked ? 2 : b.type === 'eight' || b.type === 'gold_ball' ? 2 : b.isExtra ? 1.8 : 1;
      ctx.strokeStyle = masked
        ? '#c084fc'
        : b.type === 'gold_ball'
          ? '#fef08a'
          : b.type === 'eight'
            ? '#fbbf24'
            : b.isExtra
              ? '#fde047'
              : 'rgba(0,0,0,0.4)';
      ctx.stroke();
    }

    // Powder Keg floating fuse spark badge
    if (isKeg) {
      ctx.save();
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🧨', bx + drawR * 0.72, by - drawR * 0.78 + Math.sin(animTime * 10) * 1.5);
      ctx.restore();
    }

    // Non-rolling overlays (Blind Box '?' and Timid Black 8 face stay readable upright!)
    if (masked) {
      ctx.fillStyle = '#f5d0fe';
      ctx.font = '900 13px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', bx, by + 1);
    } else if (timid) {
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(bx - 4, by - 2.5, 3, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(bx + 4, by - 2.5, 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#0f172a';
      const jitter = Math.sin(animTime * 22) * 0.8;
      ctx.beginPath(); ctx.arc(bx - 4 + jitter, by - 2.5, 1.3, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(bx + 4 + jitter, by - 2.5, 1.3, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(bx, by + 4.2, 2.8, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath(); ctx.arc(bx + drawR - 1, by - drawR + 3, 2.4, 0, Math.PI * 2); ctx.fill();
    }

    ctx.restore();
  }

  // Classic PC QQ-Billiards Aiming Overlay:
  // 1:1 4-dot Ghost Ball at cursor (or locked distance) + fine dotted line + maple cue stick.
  // ZERO collision snap, ZERO post-collision deflection arrow, ZERO rail reflection!
  function drawQQAimOverlay(state, cue, angle, power, locked, ghostDist, isHuman, isTouchMode = false) {
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const gx = cue.x + ux * ghostDist;
    const gy = cue.y + uy * ghostDist;

    ctx.save();

    // 1. Fine white dotted aiming line (authentic QQ Billiards aesthetic!)
    ctx.beginPath();
    ctx.moveTo(cue.x + ux * (cue.r + 3), cue.y + uy * (cue.r + 3));
    ctx.lineTo(gx - ux * (cue.r + 2), gy - uy * (cue.r + 2));
    ctx.strokeStyle = locked ? 'rgba(253, 224, 71, 0.88)' : 'rgba(255, 255, 255, 0.72)';
    ctx.lineWidth = locked ? 2.1 : 1.7;
    ctx.setLineDash([2, 8]);
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.setLineDash([]);

    // 2. Classic 4-dot Ghost Ball (1:1 exact cue.r size — scales to 2.2x with Giant Bowling Ball!)
    ctx.beginPath();
    ctx.arc(gx, gy, cue.r, 0, Math.PI * 2);
    ctx.fillStyle = locked ? 'rgba(253, 224, 71, 0.22)' : 'rgba(255, 255, 255, 0.24)';
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = locked ? '#fde047' : 'rgba(255, 255, 255, 0.88)';
    ctx.stroke();

    // 4 classic inner reticle dots like the QQ Billiards screenshot
    const dotOff = cue.r * 0.42;
    ctx.fillStyle = locked ? '#fde047' : '#1e293b';
    for (const [ox, oy] of [[dotOff, 0], [-dotOff, 0], [0, dotOff], [0, -dotOff]]) {
      ctx.beginPath();
      ctx.arc(gx + ox, gy + oy, Math.max(1.5, cue.r * 0.12), 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. Tapered classic maple cue stick (smoothly pulls back in sync with oscillating power!)
    const pullback = locked ? 16 + power * 88 : 16;
    const stickLen = 250;
    const tipX = cue.x - ux * (cue.r + pullback);
    const tipY = cue.y - uy * (cue.r + pullback);
    const buttX = tipX - ux * stickLen;
    const buttY = tipY - uy * stickLen;

    // Cue shadow on felt
    ctx.beginPath();
    ctx.moveTo(buttX + 4, buttY + 6);
    ctx.lineTo(tipX + 4, tipY + 6);
    ctx.strokeStyle = 'rgba(0,0,0,0.34)';
    ctx.lineWidth = 7.5;
    ctx.lineCap = 'round';
    ctx.stroke();

    // Main cue shaft gradient
    ctx.beginPath();
    ctx.moveTo(buttX, buttY);
    ctx.lineTo(tipX, tipY);
    const stickGrad = ctx.createLinearGradient(buttX, buttY, tipX, tipY);
    stickGrad.addColorStop(0, state.turn === 'p1' ? '#2c1810' : '#4a0d1d');
    stickGrad.addColorStop(0.32, state.turn === 'p1' ? '#92400e' : '#9f1239');
    stickGrad.addColorStop(0.36, '#f5d08a');
    stickGrad.addColorStop(0.93, '#fde68a');
    stickGrad.addColorStop(0.97, '#f8fafc');
    stickGrad.addColorStop(1, '#38bdf8');
    ctx.strokeStyle = stickGrad;
    ctx.lineWidth = 6.5;
    ctx.stroke();

    // Lock status pill pinned cleanly at top center of rail (NEVER overlaps cue stick!)
    if (isHuman && locked) {
      const pillText = isTouchMode
        ? `🔒 已锁线 · 力度 ${Math.round(power * 100)}%（点右侧【出杆】击球）`
        : `🔒 已锁线 · 力度 ${Math.round(power * 100)}%（左键/空格出杆 · 右键取消）`;
      ctx.font = '800 12.5px sans-serif';
      const tw = ctx.measureText(pillText).width + 26;
      const px = CONST.TABLE_CX - tw / 2;
      const py = 14;
      drawRoundedRect(px, py, tw, 24, 12);
      ctx.fillStyle = 'rgba(14, 10, 8, 0.9)';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#fbbf24';
      ctx.stroke();
      ctx.fillStyle = '#fef08a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(pillText, CONST.TABLE_CX, py + 12.5);
    }

    ctx.restore();
  }

  function drawBouncingLaserSegments(segments, halfW, fillStyle, strokeStyle) {
    if (!segments || segments.length === 0) return;
    ctx.save();
    for (const seg of segments) {
      const dx = seg.x2 - seg.x1;
      const dy = seg.y2 - seg.y1;
      const len = Math.hypot(dx, dy);
      if (len < 0.5) continue;
      const ang = Math.atan2(dy, dx);
      ctx.save();
      ctx.translate(seg.x1, seg.y1);
      ctx.rotate(ang);
      if (fillStyle) {
        ctx.fillStyle = fillStyle;
        ctx.fillRect(0, -halfW, len, halfW * 2);
      }
      if (strokeStyle) {
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(0, -halfW); ctx.lineTo(len, -halfW);
        ctx.moveTo(0, halfW); ctx.lineTo(len, halfW);
        ctx.stroke();
      }
      ctx.restore();
    }
    // Draw crisp reflection vertices
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      ctx.beginPath();
      ctx.arc(seg.x2, seg.y2, Math.max(4, halfW * 0.45), 0, Math.PI * 2);
      ctx.fillStyle = strokeStyle || fillStyle || '#ffffff';
      ctx.fill();
    }
    ctx.restore();
  }

  function renderTargetingPreview(state, targeting, mouseX, mouseY, bounds, allPockets) {
    const cid = targeting.effectiveCardId || targeting.cardId;
    const blindActive = !!(state.blindBox && state.blindBox.turnsLeft > 0);

    if (cid === 'gold_ball') {
      const baseR = getEffectiveBaseBallRadius(state);
      const ok = isLegalCircleSpot(state, mouseX, mouseY, baseR, {
        minCueDist: CONST.GOLD_BALL_MIN_CUE_DIST,
        minPocketDist: CONST.GOLD_BALL_MIN_POCKET_DIST,
        pocketPadding: 18,
        ballPadding: 5,
      });
      const cue = getCueBall(state);
      ctx.save();
      ctx.beginPath();
      ctx.rect(bounds.left, bounds.top, bounds.width, bounds.height);
      ctx.clip();
      for (const p of allPockets) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, CONST.GOLD_BALL_MIN_POCKET_DIST, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(248, 113, 113, 0.35)';
        ctx.lineWidth = 1.3;
        ctx.setLineDash([5, 5]);
        ctx.stroke();
      }
      if (cue && !cue.pocketed) {
        ctx.beginPath();
        ctx.arc(cue.x, cue.y, CONST.GOLD_BALL_MIN_CUE_DIST, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.35)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(mouseX, mouseY, baseR, 0, Math.PI * 2);
      ctx.fillStyle = ok ? 'rgba(251, 191, 36, 0.72)' : 'rgba(239, 68, 68, 0.55)';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = ok ? '#fef08a' : '#ef4444';
      ctx.stroke();
      ctx.restore();
    } else if (cid === 'pinball_bumpers') {
      const picked = targeting.bumperSpots || [];
      const ok = isLegalCircleSpot(state, mouseX, mouseY, CONST.BUMPER_R, {
        minPocketDist: CONST.BUMPER_MIN_POCKET_DIST,
        pocketPadding: 18,
        ballPadding: 12,
        extraCircles: picked.map(sp => ({ x: sp.x, y: sp.y, r: CONST.BUMPER_R })),
      });
      ctx.save();
      ctx.beginPath();
      ctx.rect(bounds.left, bounds.top, bounds.width, bounds.height);
      ctx.clip();
      for (const p of allPockets) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, CONST.BUMPER_MIN_POCKET_DIST, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(239, 68, 68, 0.08)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(248, 113, 113, 0.42)';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 5]);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      for (const sp of picked) {
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, CONST.BUMPER_R, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(217, 70, 239, 0.7)';
        ctx.fill();
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 3;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(mouseX, mouseY, CONST.BUMPER_R, 0, Math.PI * 2);
      ctx.fillStyle = ok ? 'rgba(232, 121, 249, 0.65)' : 'rgba(239, 68, 68, 0.55)';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = ok ? '#22d3ee' : '#ef4444';
      ctx.stroke();
      ctx.restore();
    } else if (cid === 'overpass') {
      if (targeting.step === 1) {
        const ok = isLegalCircleSpot(state, mouseX, mouseY, CONST.OVERPASS_ENTRY_R, { pocketPadding: 14, ballPadding: 6 });
        ctx.save();
        ctx.beginPath(); ctx.arc(mouseX, mouseY, CONST.OVERPASS_ENTRY_R, 0, Math.PI * 2);
        ctx.fillStyle = ok ? 'rgba(56, 189, 248, 0.42)' : 'rgba(239, 68, 68, 0.45)';
        ctx.fill();
        ctx.lineWidth = 2.5; ctx.strokeStyle = ok ? '#38bdf8' : '#ef4444'; ctx.stroke();
        ctx.restore();
      } else {
        const e = targeting.entryPos;
        ctx.save();
        ctx.beginPath(); ctx.arc(e.x, e.y, CONST.OVERPASS_ENTRY_R, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.55)'; ctx.fill();
        ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 3; ctx.stroke();
        for (const p of allPockets) {
          const hover = Math.hypot(mouseX - p.x, mouseY - p.y) <= getPocketCaptureRadius(state, p) + 20;
          ctx.beginPath(); ctx.arc(p.x, p.y, getPocketCaptureRadius(state, p) + 8, 0, Math.PI * 2);
          ctx.strokeStyle = hover ? '#fbbf24' : '#38bdf8';
          ctx.lineWidth = hover ? 4 : 2.5;
          ctx.stroke();
          if (hover) {
            ctx.beginPath(); ctx.moveTo(e.x, e.y); ctx.lineTo(p.x, p.y);
            ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 4; ctx.setLineDash([10, 6]); ctx.stroke(); ctx.setLineDash([]);
          }
        }
        ctx.restore();
      }
    } else if (cid === 'portal_pockets' || cid === 'call_pocket') {
      ctx.save();
      for (const p of allPockets) {
        if (cid === 'portal_pockets' && targeting.firstPocketUid === p.uid) {
          ctx.beginPath(); ctx.arc(p.x, p.y, getPocketCaptureRadius(state, p) + 10, 0, Math.PI * 2);
          ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 4; ctx.stroke();
          continue;
        }
        const hover = Math.hypot(mouseX - p.x, mouseY - p.y) <= getPocketCaptureRadius(state, p) + 22;
        ctx.beginPath(); ctx.arc(p.x, p.y, getPocketCaptureRadius(state, p) + (hover ? 12 : 7), 0, Math.PI * 2);
        ctx.strokeStyle = hover ? '#fbbf24' : cid === 'portal_pockets' ? '#e879f9' : '#fde047';
        ctx.lineWidth = hover ? 4 : 2.5;
        ctx.stroke();
      }
      ctx.restore();
    } else if (cid === 'snowball' || cid === 'snowball_trio') {
      const cue = getCueBall(state);
      if (cue && !cue.pocketed) {
        const dx = mouseX - cue.x;
        const dy = mouseY - cue.y;
        const baseAng = Math.atan2(dy, dx);
        const offsets = cid === 'snowball_trio' ? [-0.44, 0, 0.44] : [0];
        ctx.save();
        for (const off of offsets) {
          const ux = Math.cos(baseAng + off);
          const uy = Math.sin(baseAng + off);
          ctx.beginPath(); ctx.moveTo(cue.x, cue.y); ctx.lineTo(cue.x + ux * 220, cue.y + uy * 220);
          ctx.strokeStyle = '#bae6fd'; ctx.lineWidth = 3.5; ctx.setLineDash([10, 8]); ctx.stroke(); ctx.setLineDash([]);
          ctx.beginPath(); ctx.arc(cue.x + ux * 36, cue.y + uy * 36, 16.5, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(186, 230, 253, 0.55)'; ctx.fill();
          ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke();
        }
        ctx.restore();
      }
    } else if (cid === 'paint_bomb') {
      const bombR = CONST.PAINT_BOMB_R;
      const { own, allCovered } = getPaintBombTargets(state, state.turn, mouseX, mouseY, bombR);
      ctx.save();
      ctx.beginPath(); ctx.arc(mouseX, mouseY, bombR, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(251, 191, 36, 0.16)'; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = '#fbbf24'; ctx.setLineDash([8, 6]); ctx.stroke(); ctx.setLineDash([]);
      if (blindActive) {
        allCovered.forEach((b) => {
          if (b.type === 'cue') return;
          ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = '#c084fc'; ctx.lineWidth = 2.5; ctx.stroke();
        });
      } else {
        own.forEach((b) => {
          ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 3.5; ctx.stroke();
          ctx.fillStyle = '#fef08a'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
          ctx.fillText('刷漆', b.x, b.y - b.r - 8);
        });
      }
      ctx.restore();
    } else if (cid === 'star_laser') {
      const cue = getCueBall(state);
      if (cue && !cue.pocketed) {
        const dx = mouseX - cue.x;
        const dy = mouseY - cue.y;
        const dirX = Math.hypot(dx, dy) >= 2 ? dx : 100;
        const dirY = Math.hypot(dx, dy) >= 2 ? dy : 0;
        const res = getStarLaserTargets(state, state.turn, dirX, dirY, {
          maxBounces: CONST.LASER_MAX_BOUNCES,
          maxHarvest: 4,
        });
        drawBouncingLaserSegments(res.segments, CONST.LASER_HALF_W, 'rgba(34, 211, 238, 0.16)', 'rgba(34, 211, 238, 0.9)');
        ctx.save();
        if (blindActive) {
          res.allCovered.forEach((b) => {
            if (b.type === 'cue') return;
            ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 6, 0, Math.PI * 2);
            ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 2.5; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
          });
        } else {
          res.harvestBalls.forEach((hb) => {
            ctx.beginPath(); ctx.arc(hb.x, hb.y, hb.r + 7, 0, Math.PI * 2);
            ctx.strokeStyle = '#34d399'; ctx.lineWidth = 3.5; ctx.stroke();
          });
          res.knockEnemyBalls.forEach(({ ball: eb }) => {
            ctx.beginPath(); ctx.arc(eb.x, eb.y, eb.r + 6, 0, Math.PI * 2);
            ctx.strokeStyle = '#fb923c'; ctx.lineWidth = 2.5; ctx.stroke();
          });
        }
        ctx.restore();
      }
    } else if (cid === 'tornado_sweep') {
      ctx.save();
      if (targeting.step === 1) {
        ctx.beginPath();
        ctx.arc(mouseX, mouseY, CONST.TORNADO_R, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.16)';
        ctx.fill();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([8, 6]);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (targeting.entryPos) {
        const s = targeting.entryPos;
        ctx.beginPath();
        ctx.arc(s.x, s.y, CONST.TORNADO_R, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.2)';
        ctx.fill();
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 2.5;
        ctx.stroke();
        const dx = mouseX - s.x;
        const dy = mouseY - s.y;
        const l = Math.hypot(dx, dy) || 1;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.lineTo(s.x + (dx / l) * 200, s.y + (dy / l) * 200);
        ctx.strokeStyle = '#bae6fd';
        ctx.lineWidth = 4;
        ctx.setLineDash([10, 7]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    } else if (cid === 'ball_cannon') {
      ctx.save();
      if (targeting.step === 1) {
        for (const b of state.balls) {
          if (b.pocketed || b.type !== 'object' || b.frozen || isFrozenBall(state, b)) continue;
          const hover = Math.hypot(mouseX - b.x, mouseY - b.y) <= b.r + 14;
          ctx.beginPath();
          ctx.arc(b.x, b.y, b.r + (hover ? 8 : 5), 0, Math.PI * 2);
          ctx.strokeStyle = hover ? '#fbbf24' : 'rgba(251, 146, 60, 0.65)';
          ctx.lineWidth = hover ? 3.5 : 2;
          ctx.stroke();
        }
      } else if (targeting.cannonBallId != null) {
        const cb = state.balls.find(b => b.id === targeting.cannonBallId && !b.pocketed);
        if (cb) {
          ctx.beginPath();
          ctx.arc(cb.x, cb.y, cb.r + 8, 0, Math.PI * 2);
          ctx.strokeStyle = '#fbbf24';
          ctx.lineWidth = 3.5;
          ctx.stroke();
          const dx = mouseX - cb.x;
          const dy = mouseY - cb.y;
          const l = Math.hypot(dx, dy) || 1;
          ctx.beginPath();
          ctx.moveTo(cb.x, cb.y);
          ctx.lineTo(cb.x + (dx / l) * 240, cb.y + (dy / l) * 240);
          ctx.strokeStyle = '#fb923c';
          ctx.lineWidth = 4;
          ctx.setLineDash([10, 6]);
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }
      ctx.restore();
    } else if (cid === 'freeze_balls') {
      const selSet = new Set(targeting.selectedBallIds || []);
      const opp = state.turn === 'p1' ? 'p2' : 'p1';
      ctx.save();
      for (const b of state.balls) {
        if (b.pocketed || b.type !== 'object' || b.frozen || isFrozenBall(state, b)) continue;
        if (getBallOwner(state, b) !== opp) continue;
        const selected = selSet.has(b.id);
        const hover = Math.hypot(mouseX - b.x, mouseY - b.y) <= b.r + 14;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r + (selected ? 8 : hover ? 7 : 4), 0, Math.PI * 2);
        ctx.strokeStyle = selected ? '#22d3ee' : hover ? '#bae6fd' : 'rgba(125, 211, 252, 0.5)';
        ctx.lineWidth = selected ? 3.5 : 2;
        ctx.stroke();
        if (selected) {
          ctx.fillStyle = '#e0f2fe';
          ctx.font = 'bold 10px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('🧊定身', b.x, b.y - b.r - 9);
        }
      }
      ctx.restore();
    } else if (cid === 'wind_gust') {
      ctx.save();
      ctx.beginPath();
      ctx.arc(mouseX, mouseY, CONST.WIND_GUST_R, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(186, 230, 253, 0.14)';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#7dd3fc';
      ctx.setLineDash([7, 5]);
      ctx.stroke();
      ctx.setLineDash([]);
      // Outward gust arrows
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2 + animTime * 1.4;
        ctx.beginPath();
        ctx.moveTo(mouseX + Math.cos(a) * 18, mouseY + Math.sin(a) * 18);
        ctx.lineTo(mouseX + Math.cos(a) * (CONST.WIND_GUST_R * 0.72), mouseY + Math.sin(a) * (CONST.WIND_GUST_R * 0.72));
        ctx.strokeStyle = 'rgba(224, 242, 254, 0.7)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.restore();
    } else if (cid === 'gravity_well') {
      ctx.save();
      ctx.beginPath();
      ctx.arc(mouseX, mouseY, CONST.GRAVITY_PULL_R, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(139, 92, 246, 0.13)';
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#c084fc';
      ctx.setLineDash([10, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(mouseX, mouseY, 22 + Math.sin(animTime * 7) * 3, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(88, 28, 135, 0.72)';
      ctx.fill();
      ctx.strokeStyle = '#f0abfc';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.restore();
    } else if (cid === 'fate_tether') {
      const firstId = targeting.selectedBallIds && targeting.selectedBallIds[0];
      const firstBall = firstId != null ? state.balls.find(b => b.id === firstId && !b.pocketed) : null;
      ctx.save();
      for (const b of state.balls) {
        if (b.pocketed || (b.type !== 'object' && b.type !== 'eight')) continue;
        const isFirst = firstBall && b.id === firstBall.id;
        const hover = Math.hypot(mouseX - b.x, mouseY - b.y) <= b.r + 14;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r + (isFirst ? 8 : hover ? 7 : 4), 0, Math.PI * 2);
        ctx.strokeStyle = isFirst ? '#f472b6' : hover ? '#22d3ee' : 'rgba(244, 114, 182, 0.55)';
        ctx.lineWidth = isFirst || hover ? 3.5 : 2;
        ctx.stroke();
      }
      if (firstBall) {
        ctx.beginPath();
        ctx.moveTo(firstBall.x, firstBall.y);
        ctx.lineTo(mouseX, mouseY);
        ctx.strokeStyle = '#f472b6';
        ctx.lineWidth = 3.5;
        ctx.setLineDash([8, 6]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    } else if (cid === 'powder_keg') {
      const selSet = new Set(targeting.selectedBallIds || []);
      ctx.save();
      for (const b of state.balls) {
        if (b.pocketed || b.type !== 'object' || b.powderKeg || isPowderKegBall(state, b)) continue;
        const selected = selSet.has(b.id);
        const hover = Math.hypot(mouseX - b.x, mouseY - b.y) <= b.r + 14;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r + (selected ? 8 : hover ? 7 : 4), 0, Math.PI * 2);
        ctx.strokeStyle = selected ? '#ef4444' : hover ? '#fb923c' : 'rgba(239, 68, 68, 0.5)';
        ctx.lineWidth = selected ? 3.5 : 2;
        ctx.stroke();
        if (selected) {
          ctx.beginPath();
          ctx.arc(b.x, b.y, CONST.KEG_BLAST_R, 0, Math.PI * 2);
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.28)';
          ctx.lineWidth = 1.6;
          ctx.setLineDash([6, 6]);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = '#fecaca';
          ctx.font = 'bold 10px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('🧨装雷', b.x, b.y - b.r - 9);
        }
      }
      ctx.restore();
    } else if (cid === 'meteor_shower') {
      ctx.save();
      ctx.beginPath();
      ctx.arc(mouseX, mouseY, CONST.METEOR_BLAST_R, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(239, 68, 68, 0.14)';
      ctx.fill();
      ctx.strokeStyle = '#f97316';
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(mouseX, mouseY, 26 + Math.sin(animTime * 9) * 3, 0, Math.PI * 2);
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 2.5;
      ctx.stroke();
      ctx.fillStyle = '#fef08a';
      ctx.font = '900 12px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`☄️ 陨石轰炸区（${CONST.METEOR_COUNT}颗）`, mouseX, mouseY - 34);
      ctx.restore();
    } else if (cid === 'table_quake') {
      const dx = mouseX - CONST.TABLE_CX;
      const dy = mouseY - CONST.TABLE_CY;
      const len = Math.hypot(dx, dy) || 1;
      const ux = dx / len;
      const uy = dy / len;
      const ang = Math.atan2(uy, ux);
      ctx.save();
      ctx.translate(CONST.TABLE_CX, CONST.TABLE_CY);
      ctx.rotate(ang);
      ctx.strokeStyle = '#fb923c';
      ctx.fillStyle = 'rgba(251, 146, 60, 0.35)';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(-120, 0);
      ctx.lineTo(130, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(155, 0);
      ctx.lineTo(115, -24);
      ctx.lineTo(115, 24);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
  }

  function renderVFX(bounds) {
    for (const v of vfxList) {
      const t = Math.max(0, v.life / v.maxLife);
      ctx.save();
      if (v.type === 'ring') {
        const curR = v.maxR * (1 - t * 0.72);
        ctx.globalAlpha = t;
        ctx.beginPath(); ctx.arc(v.x, v.y, curR, 0, Math.PI * 2);
        ctx.strokeStyle = v.color; ctx.lineWidth = (v.lineWidth || 4) * t + 1; ctx.stroke();
      } else if (v.type === 'beam') {
        ctx.globalAlpha = t;
        ctx.beginPath(); ctx.moveTo(v.x1, v.y1); ctx.lineTo(v.x2, v.y2);
        ctx.strokeStyle = v.color; ctx.lineWidth = 6 * t + 1; ctx.stroke();
      } else if (v.type === 'shovel_fan') {
        const ang = Math.atan2(v.uy, v.ux);
        ctx.globalAlpha = t * 0.75;
        ctx.translate(v.x, v.y);
        ctx.rotate(ang);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, v.reach * (1.06 - t * 0.28), -v.halfAngle, v.halfAngle);
        ctx.closePath();
        ctx.fillStyle = 'rgba(251, 191, 36, 0.34)';
        ctx.fill();
        ctx.strokeStyle = '#fef08a';
        ctx.lineWidth = 4 * t + 1;
        ctx.stroke();
      } else if (v.type === 'free_laser') {
        if (v.segments && v.segments.length > 0) {
          ctx.globalAlpha = t * 0.78;
          drawBouncingLaserSegments(v.segments, CONST.LASER_HALF_W, v.color, null);
          ctx.globalAlpha = t;
          drawBouncingLaserSegments(v.segments, 5, '#ffffff', null);
        } else {
          ctx.globalAlpha = t * 0.78;
          drawLaserBandStrip(v.x1, v.y1, v.x2, v.y2, CONST.LASER_HALF_W, v.color, null, bounds);
          ctx.globalAlpha = t;
          drawLaserBandStrip(v.x1, v.y1, v.x2, v.y2, 5, '#ffffff', null, bounds);
        }
      } else if (v.type === 'paint_splash') {
        ctx.globalAlpha = t * 0.45;
        ctx.beginPath(); ctx.arc(v.x, v.y, v.r * (1.06 - t * 0.12), 0, Math.PI * 2);
        ctx.fillStyle = '#fbbf24'; ctx.fill();
        ctx.globalAlpha = t;
        ctx.strokeStyle = '#fef08a'; ctx.lineWidth = 5 * t; ctx.stroke();
      } else if (v.type === 'mole_burrow') {
        ctx.globalAlpha = t;
        const popY = v.y - Math.sin(t * Math.PI) * 26;
        ctx.font = '24px sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('🐹', v.x, popY);
      } else if (v.type === 'spark') {
        ctx.globalAlpha = t;
        ctx.beginPath(); ctx.arc(v.x, v.y, v.r * t, 0, Math.PI * 2);
        ctx.fillStyle = v.color; ctx.fill();
      } else if (v.type === 'float_text') {
        ctx.globalAlpha = Math.min(1, t * 1.8);
        ctx.font = '900 13px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = v.color;
        ctx.fillText(v.text, v.x, v.y - (1 - t) * 22);
      }
      ctx.restore();
    }
  }

  return {
    get feltTheme() { return feltTheme; },
    toggleFeltTheme() {
      feltTheme = feltTheme === 'burgundy' ? 'emerald' : 'burgundy';
      return FELT_THEMES[feltTheme].name;
    },
    addShake(amount) {
      screenShake = Math.max(screenShake, amount || 0);
    },
    spawnRing(x, y, maxR = 46, color = '#fbbf24', lineWidth = 4, life = 0.55) {
      vfxList.push({ type: 'ring', x, y, maxR, color, lineWidth, life, maxLife: life });
    },
    spawnBeam(x1, y1, x2, y2, color = '#22d3ee', life = 0.72) {
      vfxList.push({ type: 'beam', x1, y1, x2, y2, color, life, maxLife: life });
    },
    spawnShovelFan(x, y, ux, uy, reach, halfAngle) {
      vfxList.push({ type: 'shovel_fan', x, y, ux, uy, reach, halfAngle, life: 0.62, maxLife: 0.62 });
    },
    spawnLaser(x1, y1, x2, y2, color = '#22d3ee') {
      vfxList.push({ type: 'free_laser', x1, y1, x2, y2, color, life: 0.85, maxLife: 0.85 });
    },
    spawnBouncingLaser(segments, color = '#22d3ee') {
      vfxList.push({ type: 'free_laser', segments, color, life: 0.9, maxLife: 0.9 });
    },
    spawnShatter(x, y, color = '#fbbf24') {
      vfxList.push({ type: 'ring', x, y, maxR: 54, color, lineWidth: 5, life: 0.52, maxLife: 0.52 });
      for (let i = 0; i < 20; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 3.2 + Math.random() * 7.8;
        vfxList.push({
          type: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          color: i % 3 === 0 ? '#ffffff' : color,
          life: 0.42 + Math.random() * 0.3, maxLife: 0.72, r: 2.5 + Math.random() * 3.2,
        });
      }
      vfxList.push({ type: 'float_text', x, y: y - 14, text: '💥拍碎!', color: '#fef08a', life: 0.95, maxLife: 0.95 });
    },
    spawnPaintSplash(x, y, r) {
      vfxList.push({ type: 'paint_splash', x, y, r, life: 0.85, maxLife: 0.85 });
    },
    spawnMole(x, y) {
      vfxList.push({ type: 'mole_burrow', x, y, life: 1.0, maxLife: 1.0 });
    },
    spawnFloatText(x, y, text, color = '#fde047') {
      vfxList.push({ type: 'float_text', x, y, text, color, life: 1.05, maxLife: 1.05 });
    },
    spawnSparks(x, y, color = '#fbbf24', count = 14) {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 2.0 + Math.random() * 5.6;
        vfxList.push({
          type: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          color, life: 0.35 + Math.random() * 0.25, maxLife: 0.6, r: 2 + Math.random() * 2.5,
        });
      }
    },
    clearVFX() {
      vfxList.length = 0;
      screenShake = 0;
      ball3D.reset();
    },

    update(dtSec, state, frozen = false) {
      animTime += dtSec;
      if (!frozen && state) {
        ball3D.update(state, dtSec);
      }
      if (screenShake > 0) screenShake = Math.max(0, screenShake - dtSec * 36);
      for (let i = vfxList.length - 1; i >= 0; i--) {
        const v = vfxList[i];
        v.life -= dtSec;
        if (v.type === 'spark') {
          v.x += v.vx * dtSec * 60;
          v.y += v.vy * dtSec * 60;
          v.vx *= 0.92;
          v.vy *= 0.92;
        }
        if (v.life <= 0) vfxList.splice(i, 1);
      }
    },

    render(state, { qqState, targeting, isHumanTurn, remoteAimPreview, aiAimPreview }) {
      if (!state) return;
      const theme = FELT_THEMES[feltTheme];
      ctx.save();
      ctx.clearRect(0, 0, CONST.CANVAS_W, CONST.CANVAS_H);

      if (screenShake > 0.2) {
        ctx.translate((Math.random() - 0.5) * screenShake, (Math.random() - 0.5) * screenShake);
      }

      const bounds = getPlayBounds(state);
      const allPockets = getAllPockets(state);

      // 1. Parlor Wood Frame & Felt
      drawWoodFrame(state, theme);

      // Ice Table frost sheen (冰雪大世界 — lasts 2 turns!)
      if ((state.iceTableTurnsLeft || 0) > 0 || state.iceTableTurn) {
        ctx.save();
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
        ctx.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);
        ctx.strokeStyle = 'rgba(224, 242, 254, 0.25)';
        ctx.lineWidth = 2;
        for (let i = -2; i < 12; i++) {
          const sx = bounds.left + i * 95 + ((animTime * 22) % 95);
          ctx.beginPath();
          ctx.moveTo(sx, bounds.top);
          ctx.lineTo(sx - 65, bounds.bottom);
          ctx.stroke();
        }
        ctx.strokeStyle = '#7dd3fc';
        ctx.lineWidth = 3;
        ctx.strokeRect(bounds.left + 2, bounds.top + 2, bounds.width - 4, bounds.height - 4);
        if (state.iceTableTurnsLeft > 0) {
          drawBadge(bounds.right - 34, bounds.top - 22, `冰${state.iceTableTurnsLeft}`, '#38bdf8');
        }
        ctx.restore();
      }

      // Snooker Table Markings (丁俊晖的主场 — classic green felt tint + Snooker D-zone & spots!)
      if (isSnookerActive(state)) {
        ctx.save();
        ctx.fillStyle = 'rgba(16, 120, 74, 0.22)';
        ctx.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);
        const baulkX = bounds.left + bounds.width * 0.23;
        const dRadius = bounds.height * 0.18;
        ctx.strokeStyle = 'rgba(254, 243, 199, 0.48)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(baulkX, bounds.top);
        ctx.lineTo(baulkX, bounds.bottom);
        ctx.stroke();
        // Snooker "D" semicircle to the left of baulk line
        ctx.beginPath();
        ctx.arc(baulkX, CONST.TABLE_CY, dRadius, Math.PI * 0.5, Math.PI * 1.5);
        ctx.stroke();
        // Snooker color spots (blue center, pink pyramid, black top)
        for (const sx of [CONST.TABLE_CX, bounds.left + bounds.width * 0.72, bounds.left + bounds.width * 0.89]) {
          ctx.beginPath();
          ctx.moveTo(sx - 5, CONST.TABLE_CY); ctx.lineTo(sx + 5, CONST.TABLE_CY);
          ctx.moveTo(sx, CONST.TABLE_CY - 5); ctx.lineTo(sx, CONST.TABLE_CY + 5);
          ctx.stroke();
        }
        ctx.strokeStyle = '#34d399';
        ctx.lineWidth = 3;
        ctx.strokeRect(bounds.left + 2, bounds.top + 2, bounds.width - 4, bounds.height - 4);
        drawBadge(CONST.TABLE_CX, bounds.top - 22, `🏟️斯诺克${state.snookerTable.roundsLeft}轮`, '#34d399');
        ctx.restore();
      }

      // Double Cast active neon aura (买一送一)
      if (state.doubleCastActive) {
        ctx.save();
        ctx.strokeStyle = `rgba(244, 114, 182, ${0.55 + Math.sin(animTime * 10) * 0.28})`;
        ctx.lineWidth = 4;
        ctx.strokeRect(bounds.left + 3, bounds.top + 3, bounds.width - 6, bounds.height - 6);
        drawBadge(bounds.left + 96, bounds.top - 22, '🪞买一送一·下张送0费', '#f472b6');
        ctx.restore();
      }

      // Super Bounce neon rail glow (弹力球狂欢)
      if (state.superBounceTurn) {
        ctx.save();
        ctx.strokeStyle = `rgba(251, 146, 60, ${0.55 + Math.sin(animTime * 11) * 0.3})`;
        ctx.lineWidth = 5;
        ctx.strokeRect(bounds.left + 2, bounds.top + 2, bounds.width - 4, bounds.height - 4);
        ctx.restore();
      }

      // Active Table Quake tilt flow arrows (掀桌大地震)
      if (state.tableQuake && state.tableQuake.active) {
        const q = state.tableQuake;
        const ang = Math.atan2(q.uy, q.ux);
        ctx.save();
        ctx.beginPath();
        ctx.rect(bounds.left, bounds.top, bounds.width, bounds.height);
        ctx.clip();
        ctx.fillStyle = 'rgba(249, 115, 22, 0.12)';
        ctx.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);
        ctx.translate(CONST.TABLE_CX, CONST.TABLE_CY);
        ctx.rotate(ang);
        ctx.strokeStyle = 'rgba(253, 186, 116, 0.55)';
        ctx.lineWidth = 4;
        const shift = (animTime * 280) % 120;
        for (let x = -420 + shift; x <= 420; x += 120) {
          for (const y of [-110, 0, 110]) {
            ctx.beginPath();
            ctx.moveTo(x - 16, y - 16);
            ctx.lineTo(x + 8, y);
            ctx.lineTo(x - 16, y + 16);
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Shrunk table overlay
      if (bounds.shrunk) {
        ctx.save();
        ctx.fillStyle = 'rgba(5, 9, 18, 0.72)';
        ctx.fillRect(CONST.BASE_LEFT, CONST.BASE_TOP, CONST.BASE_WIDTH, bounds.top - CONST.BASE_TOP);
        ctx.fillRect(CONST.BASE_LEFT, bounds.bottom, CONST.BASE_WIDTH, CONST.BASE_BOTTOM - bounds.bottom);
        ctx.fillRect(CONST.BASE_LEFT, bounds.top, bounds.left - CONST.BASE_LEFT, bounds.height);
        ctx.fillRect(bounds.right, bounds.top, CONST.BASE_RIGHT - bounds.right, bounds.height);
        ctx.strokeStyle = '#22d3ee';
        ctx.lineWidth = 4;
        ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);
        drawBadge(CONST.TABLE_CX, bounds.top - 22, `缩${state.shrink.roundsLeft}`, '#22d3ee');
        ctx.restore();
      }

      // Classic felt markings (baulk line + center spot + foot spot)
      ctx.strokeStyle = theme.lineColor;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(bounds.left + bounds.width * 0.25, bounds.top);
      ctx.lineTo(bounds.left + bounds.width * 0.25, bounds.bottom);
      ctx.stroke();

      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.beginPath(); ctx.arc(bounds.left + bounds.width * 0.25, CONST.TABLE_CY, 3, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(CONST.TABLE_CX, CONST.TABLE_CY, 3, 0, Math.PI * 2); ctx.fill();

      // 2. Portal Tether Lines
      for (const portal of state.portals) {
        const pA = findPocketByUid(state, portal.uidA);
        const pB = findPocketByUid(state, portal.uidB);
        if (pA && pB) {
          ctx.save();
          ctx.strokeStyle = 'rgba(232, 121, 249, 0.36)';
          ctx.lineWidth = 2.5;
          ctx.setLineDash([8, 8]);
          ctx.lineDashOffset = -animTime * 28;
          ctx.beginPath(); ctx.moveTo(pA.x, pA.y); ctx.lineTo(pB.x, pB.y); ctx.stroke();
          ctx.setLineDash([]);
          ctx.restore();
        }
      }

      // 3. Pockets & Mole Holes (with Durability badges!)
      for (const p of allPockets) {
        const capR = getPocketCaptureRadius(state, p);

        if (state.blackHolePartyTurn) {
          ctx.save();
          const bhGrad = ctx.createRadialGradient(p.x, p.y, 12, p.x, p.y, 126);
          bhGrad.addColorStop(0, 'rgba(88, 28, 135, 0.72)');
          bhGrad.addColorStop(0.45, 'rgba(139, 92, 246, 0.26)');
          bhGrad.addColorStop(1, 'rgba(139, 92, 246, 0)');
          ctx.beginPath(); ctx.arc(p.x, p.y, 126, 0, Math.PI * 2);
          ctx.fillStyle = bhGrad; ctx.fill();
          ctx.translate(p.x, p.y);
          ctx.rotate(animTime * 2.9);
          ctx.strokeStyle = '#c4b5fd'; ctx.lineWidth = 2.5; ctx.setLineDash([12, 10]);
          ctx.beginPath(); ctx.arc(0, 0, capR, 0, Math.PI * 2); ctx.stroke();
          ctx.restore();
        }

        if (p.isHole) {
          const isCrater = p.kind === 'crater';
          ctx.save();
          ctx.beginPath(); ctx.arc(p.x, p.y, capR + 7, 0, Math.PI * 2);
          ctx.fillStyle = isCrater ? '#7c2d12' : '#78350f'; ctx.fill();
          ctx.lineWidth = isCrater ? 3 : 2;
          ctx.strokeStyle = isCrater ? '#f97316' : '#d97706';
          ctx.stroke();
          ctx.restore();
        }

        // Pocket rim + deep dark drop
        ctx.beginPath();
        ctx.arc(p.x, p.y, capR, 0, Math.PI * 2);
        ctx.fillStyle = state.blackHolePartyTurn ? '#090314' : p.isHole ? (p.kind === 'crater' ? '#2a0905' : '#1c1008') : '#050608';
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = state.blackHolePartyTurn ? '#a78bfa' : p.isHole ? (p.kind === 'crater' ? '#fb923c' : '#f59e0b') : '#2a1a12';
        ctx.stroke();

        if (p.isHole) {
          drawBadge(p.x, p.y - capR - 11, p.kind === 'crater' ? `☄️×${p.usesLeft}` : `×${p.usesLeft}`, p.kind === 'crater' ? '#f97316' : '#f59e0b');
        }

        const linkedPortal = state.portals.find(pt => pt.uidA === p.uid || pt.uidB === p.uid);
        if (linkedPortal) {
          const isA = linkedPortal.uidA === p.uid;
          ctx.save();
          ctx.translate(p.x, p.y);
          ctx.rotate(animTime * (isA ? 3.5 : -3.5));
          ctx.beginPath(); ctx.arc(0, 0, capR + 5, 0, Math.PI * 2);
          ctx.strokeStyle = isA ? '#22d3ee' : '#e879f9'; ctx.lineWidth = 3.5; ctx.setLineDash([10, 6]); ctx.stroke();
          ctx.restore();
          drawBadge(p.x + 17, p.y + 17, `传${linkedPortal.roundsLeft}`, isA ? '#22d3ee' : '#e879f9');
        }

        if (state.callPocketBet && !state.callPocketBet.resolved && state.callPocketBet.pocketUid === p.uid) {
          ctx.save();
          const pulse = Math.sin(animTime * 8) * 3;
          ctx.beginPath(); ctx.arc(p.x, p.y, capR + 10 + pulse, 0, Math.PI * 2);
          ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 3.5; ctx.stroke();
          ctx.fillStyle = '#fde047'; ctx.font = '900 11px sans-serif'; ctx.textAlign = 'center';
          ctx.fillText('🎯 押注!', p.x, p.y - capR - 12);
          ctx.restore();
        }
      }

      // 4. Overpass Entry Ramps (with Durability badges!)
      for (const ov of state.overpasses) {
        ctx.save();
        const pulse = Math.sin(animTime * 6) * 2.5;
        ctx.beginPath(); ctx.arc(ov.entryX, ov.entryY, ov.entryR + 4 + pulse, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.22)'; ctx.fill();
        ctx.beginPath(); ctx.arc(ov.entryX, ov.entryY, ov.entryR, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(14, 116, 144, 0.55)'; ctx.fill();
        ctx.lineWidth = 3; ctx.strokeStyle = '#38bdf8'; ctx.stroke();
        ctx.fillStyle = '#e0f2fe'; ctx.font = '900 10px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('入口', ov.entryX, ov.entryY);
        drawBadge(ov.entryX - 18, ov.entryY - 18, `×${ov.usesLeft}`, '#38bdf8');
        ctx.restore();
      }

      // 4b. Pinball Bumpers (三维弹珠柱)
      if (state.bumpers && state.bumpers.length > 0) {
        for (const bp of state.bumpers) {
          ctx.save();
          const pulse = Math.sin(animTime * 8 + bp.id) * 2;
          const halo = ctx.createRadialGradient(bp.x, bp.y, bp.r * 0.4, bp.x, bp.y, bp.r + 12);
          halo.addColorStop(0, 'rgba(232, 121, 249, 0.55)');
          halo.addColorStop(1, 'rgba(232, 121, 249, 0)');
          ctx.beginPath(); ctx.arc(bp.x, bp.y, bp.r + 12, 0, Math.PI * 2);
          ctx.fillStyle = halo; ctx.fill();

          const core = ctx.createRadialGradient(bp.x - 4, bp.y - 4, 2, bp.x, bp.y, bp.r);
          core.addColorStop(0, '#fdf4ff');
          core.addColorStop(0.5, '#d946ef');
          core.addColorStop(1, '#581c87');
          ctx.beginPath(); ctx.arc(bp.x, bp.y, bp.r, 0, Math.PI * 2);
          ctx.fillStyle = core; ctx.fill();
          ctx.lineWidth = 3;
          ctx.strokeStyle = '#22d3ee';
          ctx.stroke();

          ctx.beginPath(); ctx.arc(bp.x, bp.y, bp.r * 0.45 + pulse * 0.35, 0, Math.PI * 2);
          ctx.fillStyle = '#fef08a';
          ctx.fill();
          drawBadge(bp.x + 15, bp.y - 15, `×${bp.usesLeft}`, '#e879f9');
          ctx.restore();
        }
      }

      // 4c. Active Gravity Well Implosion Vortex (地爆天星)
      if (state.gravityWell && state.gravityWell.active) {
        const gw = state.gravityWell;
        const ratio = Math.max(0, Math.min(1, gw.timeLeft / (gw.maxTime || 0.85)));
        ctx.save();
        const vg = ctx.createRadialGradient(gw.x, gw.y, 6, gw.x, gw.y, CONST.GRAVITY_PULL_R);
        vg.addColorStop(0, 'rgba(240, 171, 252, 0.85)');
        vg.addColorStop(0.25, 'rgba(126, 34, 206, 0.48)');
        vg.addColorStop(1, 'rgba(88, 28, 135, 0)');
        ctx.beginPath(); ctx.arc(gw.x, gw.y, CONST.GRAVITY_PULL_R, 0, Math.PI * 2);
        ctx.fillStyle = vg; ctx.fill();

        // Shrinking collapse ring
        ctx.translate(gw.x, gw.y);
        ctx.rotate(animTime * 5.2);
        ctx.beginPath();
        ctx.arc(0, 0, 18 + ratio * (CONST.GRAVITY_PULL_R - 18), 0, Math.PI * 2);
        ctx.strokeStyle = '#f0abfc';
        ctx.lineWidth = 3.5;
        ctx.setLineDash([14, 10]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.arc(0, 0, 16 + (1 - ratio) * 14, 0, Math.PI * 2);
        ctx.fillStyle = '#090214';
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        ctx.restore();
      }

      // 5. Targeting Preview (visible on desktop hover OR mobile virtual cursor!)
      if (targeting && (qqState.mouseInside || qqState.virtualAimActive) && !state.privacyCurtain) {
        renderTargetingPreview(state, targeting, qqState.mouseX, qqState.mouseY, bounds, allPockets);
        if (qqState.virtualAimActive) {
          // Subtle non-occluding center reticle for relative-drag targeting
          const cid = targeting.effectiveCardId || targeting.cardId;
          const isTapOnly =
            cid === 'portal_pockets' ||
            cid === 'call_pocket' ||
            cid === 'freeze_balls' ||
            cid === 'powder_keg' ||
            cid === 'fate_tether' ||
            (cid === 'overpass' && targeting.step === 2) ||
            (cid === 'ball_cannon' && targeting.step === 1);
          if (!isTapOnly) {
            ctx.save();
            ctx.strokeStyle = 'rgba(254, 240, 138, 0.9)';
            ctx.lineWidth = 1.8;
            ctx.beginPath();
            ctx.moveTo(qqState.mouseX - 9, qqState.mouseY); ctx.lineTo(qqState.mouseX - 3, qqState.mouseY);
            ctx.moveTo(qqState.mouseX + 3, qqState.mouseY); ctx.lineTo(qqState.mouseX + 9, qqState.mouseY);
            ctx.moveTo(qqState.mouseX, qqState.mouseY - 9); ctx.lineTo(qqState.mouseX, qqState.mouseY - 3);
            ctx.moveTo(qqState.mouseX, qqState.mouseY + 3); ctx.lineTo(qqState.mouseX, qqState.mouseY + 9);
            ctx.stroke();
            ctx.restore();
          }
        }
      }

      // 6. Free Ball Placement Preview (with glowing Break Kitchen zone on Turn 1!)
      if (state.phase === 'placing' && !targeting && !state.privacyCurtain && isHumanTurn) {
        const cue = getCueBall(state);
        const r = cue ? cue.r : CONST.BALL_R;
        if (state.kitchenOnlyPlacement) {
          const kitchenW = bounds.width * 0.25;
          ctx.save();
          ctx.fillStyle = 'rgba(52, 211, 153, 0.10)';
          ctx.fillRect(bounds.left, bounds.top, kitchenW, bounds.height);
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.72)';
          ctx.lineWidth = 2;
          ctx.setLineDash([8, 6]);
          ctx.strokeRect(bounds.left + 1, bounds.top + 1, kitchenW - 1, bounds.height - 2);
          ctx.setLineDash([]);
          ctx.fillStyle = 'rgba(167, 243, 208, 0.85)';
          ctx.font = '800 13px sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(
            qqState.inputMode === 'touch' ? '开球自由区 · 拖动摆白球' : '开球自由区 · 点击放白球',
            bounds.left + kitchenW * 0.5,
            bounds.top + 26
          );
          ctx.restore();
        }
        const ok = isLegalCueSpot(state, qqState.mouseX, qqState.mouseY, state.kitchenOnlyPlacement);
        ctx.save();
        ctx.beginPath(); ctx.arc(qqState.mouseX, qqState.mouseY, r, 0, Math.PI * 2);
        ctx.fillStyle = ok ? 'rgba(255,255,255,0.82)' : 'rgba(239,68,68,0.5)'; ctx.fill();
        ctx.lineWidth = 2.5; ctx.strokeStyle = ok ? '#34d399' : '#ef4444'; ctx.stroke();
        if (qqState.virtualAimActive) {
          ctx.beginPath(); ctx.arc(qqState.mouseX, qqState.mouseY, r + 7, 0, Math.PI * 2);
          ctx.setLineDash([5, 4]);
          ctx.strokeStyle = ok ? 'rgba(52, 211, 153, 0.85)' : 'rgba(248, 113, 113, 0.85)';
          ctx.lineWidth = 1.8;
          ctx.stroke();
          ctx.setLineDash([]);
        }
        ctx.restore();
      }

      // 6b. M5 Fate Tethers elastic glowing chains (命运锁链)
      if (state.tethers && state.tethers.length > 0) {
        for (const t of state.tethers) {
          const bA = state.balls.find(b => b.id === t.ballIdA && !b.pocketed);
          const bB = state.balls.find(b => b.id === t.ballIdB && !b.pocketed);
          if (!bA || !bB) continue;
          const dist = Math.hypot(bB.x - bA.x, bB.y - bA.y);
          const stretched = dist > t.restLen;
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(bA.x, bA.y);
          ctx.lineTo(bB.x, bB.y);
          ctx.strokeStyle = stretched ? 'rgba(244, 63, 94, 0.85)' : 'rgba(244, 114, 182, 0.65)';
          ctx.lineWidth = stretched ? 4.5 : 3;
          ctx.setLineDash(stretched ? [10, 4] : [6, 6]);
          ctx.lineDashOffset = -animTime * (stretched ? 55 : 22);
          ctx.stroke();
          ctx.setLineDash([]);
          const mx = (bA.x + bB.x) * 0.5;
          const my = (bA.y + bB.y) * 0.5;
          drawBadge(mx, my - 10, `⛓️${t.roundsLeft}`, stretched ? '#f43f5e' : '#f472b6');
          ctx.restore();
        }
      }

      // 7. Ground Balls
      for (const b of state.balls) {
        if (b.pocketed || b.overpassRide) continue;
        if (b.type === 'cue' && state.phase === 'placing' && !targeting && isHumanTurn) continue;
        drawBall(state, b, false);
      }

      // 7b. Shadow-Clone Phantom Cue Balls (flying, pending bonus shots, and active phantom shooter!)
      const drawPhantomBall = (pc, isNextToShoot = false, badgeIdx = 0) => {
        ctx.save();
        if (pc.isBullet) {
          // Gatling glowing golden-orange tracer round!
          const glow = ctx.createRadialGradient(pc.x, pc.y, 1, pc.x, pc.y, pc.r + 10);
          glow.addColorStop(0, 'rgba(254, 240, 138, 0.95)');
          glow.addColorStop(0.5, 'rgba(249, 115, 22, 0.6)');
          glow.addColorStop(1, 'rgba(239, 68, 68, 0)');
          ctx.beginPath(); ctx.arc(pc.x, pc.y, pc.r + 10, 0, Math.PI * 2);
          ctx.fillStyle = glow; ctx.fill();
          ctx.beginPath(); ctx.arc(pc.x, pc.y, pc.r, 0, Math.PI * 2);
          ctx.fillStyle = '#fef08a'; ctx.fill();
          ctx.lineWidth = 2; ctx.strokeStyle = '#f97316'; ctx.stroke();
          ctx.restore();
          return;
        }
        const glow = ctx.createRadialGradient(pc.x, pc.y, 2, pc.x, pc.y, pc.r + 14);
        glow.addColorStop(0, 'rgba(34, 211, 238, 0.9)');
        glow.addColorStop(1, 'rgba(34, 211, 238, 0)');
        ctx.beginPath(); ctx.arc(pc.x, pc.y, pc.r + 14, 0, Math.PI * 2);
        ctx.fillStyle = glow; ctx.fill();

        if (isNextToShoot) {
          ctx.beginPath();
          ctx.arc(pc.x, pc.y, pc.r + 7 + Math.sin(animTime * 9) * 2.5, 0, Math.PI * 2);
          ctx.strokeStyle = '#fde047';
          ctx.lineWidth = 3;
          ctx.setLineDash([6, 4]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        ctx.globalAlpha = 0.88;
        const g = ctx.createRadialGradient(pc.x - 4, pc.y - 4, 2, pc.x, pc.y, pc.r);
        g.addColorStop(0, '#ecfeff');
        g.addColorStop(0.65, '#67e8f9');
        g.addColorStop(1, '#0891b2');
        ctx.beginPath(); ctx.arc(pc.x, pc.y, pc.r, 0, Math.PI * 2);
        ctx.fillStyle = g; ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
        if (badgeIdx > 0) {
          ctx.globalAlpha = 1;
          ctx.fillStyle = '#083344';
          ctx.font = '900 10px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(`影${badgeIdx}`, pc.x, pc.y);
        }
        ctx.restore();
      };
      if (state.phantomCues && state.phantomCues.length > 0) {
        for (const pc of state.phantomCues) drawPhantomBall(pc, false, 0);
      }
      if (state.pendingPhantomCues && state.pendingPhantomCues.length > 0) {
        state.pendingPhantomCues.forEach((pc, idx) => drawPhantomBall(pc, idx === 0, idx + 1));
      }
      if (state.activePhantomShooter && !state.activePhantomShooter.dead) {
        drawPhantomBall(state.activePhantomShooter, false, 0);
      }

      // 8. Elevated Overpass Tracks + Riding Balls
      for (const ov of state.overpasses) {
        const exitP = findPocketByUid(state, ov.exitUid);
        if (!exitP) continue;
        ctx.save();
        ctx.beginPath(); ctx.moveTo(ov.entryX, ov.entryY); ctx.lineTo(exitP.x, exitP.y);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)'; ctx.lineWidth = 20; ctx.lineCap = 'round'; ctx.stroke();
        ctx.beginPath(); ctx.moveTo(ov.entryX, ov.entryY); ctx.lineTo(exitP.x, exitP.y);
        ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 3; ctx.setLineDash([12, 10]); ctx.lineDashOffset = -animTime * 68; ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
      for (const b of state.balls) {
        if (!b.pocketed && b.overpassRide) drawBall(state, b, true);
      }

      // 9. Runaway Snowballs (暴走雪球 & 雪崩三连)
      if (state.snowballs && state.snowballs.length > 0) {
        for (const sb of state.snowballs) {
          if (!sb.active) continue;
          ctx.save();
          ctx.translate(sb.x, sb.y);
          const glow = ctx.createRadialGradient(0, 0, sb.r * 0.3, 0, 0, sb.r + 16);
          glow.addColorStop(0, 'rgba(224, 242, 254, 0.85)');
          glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
          ctx.beginPath(); ctx.arc(0, 0, sb.r + 16, 0, Math.PI * 2); ctx.fillStyle = glow; ctx.fill();
          ctx.rotate(sb.rot || 0);
          const g = ctx.createRadialGradient(-sb.r * 0.3, -sb.r * 0.3, 3, 0, 0, sb.r);
          g.addColorStop(0, '#ffffff'); g.addColorStop(0.65, '#bae6fd'); g.addColorStop(1, '#38bdf8');
          ctx.beginPath(); ctx.arc(0, 0, sb.r, 0, Math.PI * 2); ctx.fillStyle = g; ctx.fill();
          ctx.lineWidth = 2.5; ctx.strokeStyle = '#e0f2fe'; ctx.stroke();
          ctx.restore();
        }
      }

      // 9b. Roaming Tornado Vortex (龙卷风过境 — upgraded giant vortex!)
      if (state.tornado && state.tornado.active) {
        const tn = state.tornado;
        const suctionR = tn.r + 28;
        ctx.save();
        ctx.translate(tn.x, tn.y);
        const outer = ctx.createRadialGradient(0, 0, 10, 0, 0, suctionR);
        outer.addColorStop(0, 'rgba(240, 249, 255, 0.85)');
        outer.addColorStop(0.38, 'rgba(56, 189, 248, 0.44)');
        outer.addColorStop(0.76, 'rgba(14, 165, 233, 0.18)');
        outer.addColorStop(1, 'rgba(14, 165, 233, 0)');
        ctx.beginPath(); ctx.arc(0, 0, suctionR, 0, Math.PI * 2);
        ctx.fillStyle = outer; ctx.fill();

        // Outer suction ring pulse
        ctx.save();
        ctx.rotate((tn.spinPhase || animTime * 14) * 0.45);
        ctx.beginPath();
        ctx.arc(0, 0, tn.r + 14, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.5)';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([12, 8]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();

        for (let ring = 1; ring <= 4; ring++) {
          ctx.save();
          ctx.rotate((tn.spinPhase || animTime * 14) * (ring % 2 === 0 ? 1.25 : -1.55) + ring * 1.1);
          ctx.beginPath();
          ctx.arc(0, 0, tn.r * (0.24 * ring), 0, Math.PI * 1.55);
          ctx.strokeStyle = ring === 1 ? '#ffffff' : ring === 2 ? '#e0f2fe' : 'rgba(125, 211, 252, 0.85)';
          ctx.lineWidth = Math.max(2, 5.2 - ring * 0.85);
          ctx.lineCap = 'round';
          ctx.stroke();
          ctx.restore();
        }
        ctx.restore();
      }

      // 9c. M5 Incoming Meteor Shower Impact Reticles (灭世陨石雨)
      if (state.meteorShower && state.meteorShower.active && Array.isArray(state.meteorShower.strikes)) {
        for (const st of state.meteorShower.strikes) {
          if (st.impacted) continue;
          const progress = Math.max(0, Math.min(1, 1 - (st.delay || 0) / 0.85));
          ctx.save();
          ctx.beginPath();
          ctx.arc(st.x, st.y, CONST.METEOR_BLAST_R * 0.55 * (1.2 - progress * 0.6), 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(249, 115, 22, ${0.45 + progress * 0.5})`;
          ctx.lineWidth = 3;
          ctx.setLineDash([8, 5]);
          ctx.stroke();
          ctx.setLineDash([]);
          // Falling fiery meteor head approaching impact point
          const fallOffset = Math.max(0, (st.delay || 0) * 260);
          const mx = st.x + fallOffset * 0.45;
          const my = st.y - fallOffset;
          ctx.beginPath();
          ctx.moveTo(mx + 35, my - 55);
          ctx.lineTo(mx, my);
          ctx.strokeStyle = 'rgba(251, 146, 60, 0.8)';
          ctx.lineWidth = 8;
          ctx.lineCap = 'round';
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(mx, my, 12, 0, Math.PI * 2);
          ctx.fillStyle = '#fef08a';
          ctx.fill();
          ctx.strokeStyle = '#ef4444';
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.restore();
        }
      }

      // 10. Human QQ Billiards Aiming Overlay (supports real cue & free shadow-clone phantom shots!)
      if (isHumanTurn && state.phase === 'aiming' && canShootNow(state) && !targeting && !state.privacyCurtain) {
        const shooter = getActiveShooterBall(state);
        if (shooter && !shooter.pocketed && (qqState.mouseInside || qqState.virtualAimActive || qqState.locked)) {
          const ghostDist = qqState.locked
            ? qqState.lockedDist
            : Math.max(shooter.r * 2.2, Math.hypot(qqState.mouseX - shooter.x, qqState.mouseY - shooter.y));
          drawQQAimOverlay(
            state,
            shooter,
            qqState.angle,
            qqState.power,
            qqState.locked,
            ghostDist,
            true,
            qqState.inputMode === 'touch'
          );
        }
      }

      // 11. Remote Opponent / AI Live Aim Preview
      const peerAim = remoteAimPreview || aiAimPreview;
      if (peerAim && !isHumanTurn && state.phase === 'aiming') {
        const shooter = getActiveShooterBall(state);
        if (shooter && !shooter.pocketed) {
          drawQQAimOverlay(
            state,
            shooter,
            peerAim.angle,
            peerAim.power ?? 0.08,
            peerAim.locked ?? true,
            peerAim.ghostDist || 220,
            false
          );
        }
      }

      // 12. Open Table / Black 8 Status Subtle Corner Watermark
      if (isOpenTable(state)) {
        ctx.save();
        ctx.fillStyle = 'rgba(255, 245, 225, 0.55)';
        ctx.font = '800 11px sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(state.totalShots === 0 ? 'OPEN TABLE · 开球杆（不锁花色）' : 'OPEN TABLE · 首个合法进袋球定花色', CONST.BASE_LEFT + 10, CONST.BASE_TOP - 22);
        ctx.restore();
      }

      // 13. VFX Layer
      renderVFX(bounds);
      ctx.restore();
    },
  };
}
