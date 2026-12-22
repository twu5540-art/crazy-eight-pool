(() => {
  'use strict';

  const RB = (window.RB = window.RB || {});
  const C = RB.CONST;

  RB.vfxList = [];
  RB.screenShake = 0;
  RB.animTime = 0;

  // =========================================================================
  // VFX SPAWNERS
  // =========================================================================
  RB.spawnBannerVFX = function (text, color = '#fbbf24', duration = 2.05) {
    RB.vfxList.push({
      type: 'banner', text, color, x: C.TABLE_CX, y: C.TABLE_CY - 22,
      life: duration, maxLife: duration,
    });
  };
  RB.spawnFloatText = function (x, y, text, color = '#fde047') {
    RB.vfxList.push({ type: 'float_text', x, y, text, color, life: 1.0, maxLife: 1.0 });
  };
  RB.spawnRingVFX = function (x, y, maxR, color, lineWidth = 4, life = 0.55) {
    RB.vfxList.push({ type: 'ring', x, y, maxR, color, lineWidth, life, maxLife: life });
  };
  RB.spawnBeamVFX = function (x1, y1, x2, y2, color, life = 0.72) {
    RB.vfxList.push({ type: 'beam', x1, y1, x2, y2, color, life, maxLife: life });
  };
  RB.spawnFreeLaserVFX = function (x1, y1, x2, y2, color = '#22d3ee') {
    RB.vfxList.push({ type: 'free_laser', x1, y1, x2, y2, color, life: 0.85, maxLife: 0.85 });
  };
  RB.spawnPaintSplashVFX = function (x, y, r) {
    RB.vfxList.push({ type: 'paint_splash', x, y, r, life: 0.85, maxLife: 0.85 });
  };
  RB.spawnMoleVFX = function (x, y) {
    RB.vfxList.push({ type: 'mole_burrow', x, y, life: 1.05, maxLife: 1.05 });
  };
  RB.spawnSparks = function (x, y, color, count = 14) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 2.0 + Math.random() * 5.6;
      RB.vfxList.push({
        type: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        color, life: 0.35 + Math.random() * 0.25, maxLife: 0.6, r: 2 + Math.random() * 2.6,
      });
    }
  };

  RB.updateVFX = function (dtSec) {
    if (RB.screenShake > 0) RB.screenShake = Math.max(0, RB.screenShake - dtSec * 36);
    for (let i = RB.vfxList.length - 1; i >= 0; i--) {
      const v = RB.vfxList[i];
      v.life -= dtSec;
      if (v.type === 'spark') {
        v.x += v.vx * dtSec * 60;
        v.y += v.vy * dtSec * 60;
        v.vx *= 0.92; v.vy *= 0.92;
      }
      if (v.life <= 0) RB.vfxList.splice(i, 1);
    }
    if (RB.state && RB.state.moleHoles) {
      for (const h of RB.state.moleHoles) {
        if (h.bornAnim > 0) h.bornAnim = Math.max(0, h.bornAnim - dtSec * 1.4);
      }
    }
  };

  // =========================================================================
  // CANVAS HELPERS
  // =========================================================================
  function drawRoundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawRoundBadge(ctx, x, y, rounds, bg, tag) {
    ctx.save();
    ctx.beginPath(); ctx.arc(x, y, 11.5, 0, Math.PI * 2);
    ctx.fillStyle = '#090d16'; ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = bg; ctx.stroke();
    ctx.fillStyle = '#fff'; ctx.font = '900 9.5px sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(`${tag}${rounds}`, x, y + 0.5);
    ctx.restore();
  }

  // Draw an arbitrary-angle laser band clipped to play bounds
  function drawLaserBandStrip(ctx, x1, y1, x2, y2, halfW, fillStyle, strokeStyle, bounds) {
    let dx = x2 - x1, dy = y2 - y1;
    let len = Math.hypot(dx, dy);
    if (len < 1) { dx = 1; dy = 0; len = 1; }
    const ux = dx / len, uy = dy / len;
    const angle = Math.atan2(uy, ux);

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

  // =========================================================================
  // MAIN TABLE RENDERER
  // =========================================================================
  RB.renderTable = function () {
    const canvas = RB.canvas;
    const ctx = RB.ctx;
    const st = RB.state;
    if (!canvas || !ctx || !st) return;

    ctx.save();
    ctx.clearRect(0, 0, C.CANVAS_W, C.CANVAS_H);

    if (RB.screenShake > 0.2) {
      ctx.translate((Math.random() - 0.5) * RB.screenShake, (Math.random() - 0.5) * RB.screenShake);
    }

    const bounds = RB.getPlayBounds();
    const allPockets = RB.getAllPockets();
    const stdPockets = RB.getStandardPockets();

    // 1. Outer Casino Frame
    const outerGrad = ctx.createLinearGradient(0, 0, 0, C.CANVAS_H);
    outerGrad.addColorStop(0, '#2a1c19');
    outerGrad.addColorStop(0.5, '#19131c');
    outerGrad.addColorStop(1, '#261816');
    drawRoundedRect(ctx, 24, 14, C.CANVAS_W - 48, C.CANVAS_H - 28, 28);
    ctx.fillStyle = outerGrad;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = st.blackHolePartyTurn ? '#a78bfa' : (st.blindBox ? '#c084fc' : '#574035');
    ctx.stroke();

    // Cushion border & base felt
    drawRoundedRect(ctx, C.BASE_LEFT - 14, C.BASE_TOP - 14, C.BASE_WIDTH + 28, C.BASE_HEIGHT + 28, 16);
    ctx.fillStyle = '#0c3528';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.3)';
    ctx.stroke();

    const baseFelt = ctx.createRadialGradient(C.TABLE_CX, C.TABLE_CY, 40, C.TABLE_CX, C.TABLE_CY, 560);
    baseFelt.addColorStop(0, '#146b4e');
    baseFelt.addColorStop(0.65, '#0e4d38');
    baseFelt.addColorStop(1, '#083224');
    ctx.fillStyle = baseFelt;
    ctx.fillRect(C.BASE_LEFT, C.BASE_TOP, C.BASE_WIDTH, C.BASE_HEIGHT);

    // Shrunk table overlay
    if (bounds.shrunk) {
      ctx.save();
      ctx.fillStyle = 'rgba(5, 9, 18, 0.72)';
      ctx.fillRect(C.BASE_LEFT, C.BASE_TOP, C.BASE_WIDTH, bounds.top - C.BASE_TOP);
      ctx.fillRect(C.BASE_LEFT, bounds.bottom, C.BASE_WIDTH, C.BASE_BOTTOM - bounds.bottom);
      ctx.fillRect(C.BASE_LEFT, bounds.top, bounds.left - C.BASE_LEFT, bounds.height);
      ctx.fillRect(bounds.right, bounds.top, C.BASE_RIGHT - bounds.right, bounds.height);
      ctx.strokeStyle = '#22d3ee';
      ctx.lineWidth = 4;
      ctx.strokeRect(bounds.left, bounds.top, bounds.width, bounds.height);
      drawRoundBadge(ctx, C.TABLE_CX, bounds.top - 22, st.shrink.roundsLeft, '#22d3ee', '缩');
      ctx.restore();
    }

    // Felt markings (baulk line, center line, rack apex spot)
    ctx.strokeStyle = 'rgba(255,255,255,0.09)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(bounds.left + bounds.width * 0.25, bounds.top);
    ctx.lineTo(bounds.left + bounds.width * 0.25, bounds.bottom);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(C.TABLE_CX, C.TABLE_CY, 3.5, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.22)';
    ctx.fill();

    // 2. Portal Tether Lines (under pockets)
    for (const portal of st.portals) {
      const pA = RB.findPocketByUid(portal.uidA);
      const pB = RB.findPocketByUid(portal.uidB);
      if (pA && pB) {
        ctx.save();
        ctx.strokeStyle = 'rgba(232, 121, 249, 0.35)';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([8, 8]);
        ctx.lineDashOffset = -RB.animTime * 28;
        ctx.beginPath();
        ctx.moveTo(pA.x, pA.y);
        ctx.lineTo(pB.x, pB.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
      }
    }

    // 3. Pockets & Mole Holes (with Black Hole, Portal & Call Pocket highlights!)
    for (const p of allPockets) {
      const capR = RB.getPocketCaptureRadius(p);

      // Black Hole Party vortex
      if (st.blackHolePartyTurn) {
        ctx.save();
        const bhGrad = ctx.createRadialGradient(p.x, p.y, 12, p.x, p.y, 126);
        bhGrad.addColorStop(0, 'rgba(88, 28, 135, 0.72)');
        bhGrad.addColorStop(0.45, 'rgba(139, 92, 246, 0.26)');
        bhGrad.addColorStop(1, 'rgba(139, 92, 246, 0)');
        ctx.beginPath(); ctx.arc(p.x, p.y, 126, 0, Math.PI * 2);
        ctx.fillStyle = bhGrad; ctx.fill();

        ctx.translate(p.x, p.y);
        ctx.rotate(RB.animTime * 2.9);
        ctx.strokeStyle = '#c4b5fd';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([12, 10]);
        ctx.beginPath(); ctx.arc(0, 0, capR, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      }

      // Mole Hole dirt rim
      if (p.isHole) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(p.x, p.y, capR + 7, 0, Math.PI * 2);
        ctx.fillStyle = '#78350f';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#d97706';
        ctx.stroke();
        ctx.restore();
      }

      // Main hole body
      ctx.beginPath();
      ctx.arc(p.x, p.y, capR, 0, Math.PI * 2);
      ctx.fillStyle = st.blackHolePartyTurn ? '#090314' : (p.isHole ? '#1c1008' : '#06090f');
      ctx.fill();
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = st.blackHolePartyTurn ? '#a78bfa' : (p.isHole ? '#f59e0b' : '#3c4a5e');
      ctx.stroke();

      if (p.isHole) {
        drawRoundBadge(ctx, p.x, p.y - capR - 10, p.roundsLeft, '#f59e0b', '洞');
      }

      // Portal swirl ring
      const linkedPortal = st.portals.find(pt => pt.uidA === p.uid || pt.uidB === p.uid);
      if (linkedPortal) {
        const isA = linkedPortal.uidA === p.uid;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(RB.animTime * (isA ? 3.5 : -3.5));
        ctx.beginPath();
        ctx.arc(0, 0, capR + 5, 0, Math.PI * 2);
        ctx.strokeStyle = isA ? '#22d3ee' : '#e879f9';
        ctx.lineWidth = 3.5;
        ctx.setLineDash([10, 6]);
        ctx.stroke();
        ctx.restore();
        drawRoundBadge(ctx, p.x + 16, p.y + 16, linkedPortal.roundsLeft, isA ? '#22d3ee' : '#e879f9', '传');
      }

      // Call Pocket bet highlight
      if (st.callPocketBet && !st.callPocketBet.resolved && st.callPocketBet.pocketUid === p.uid) {
        ctx.save();
        const pulse = Math.sin(RB.animTime * 8) * 3;
        ctx.beginPath();
        ctx.arc(p.x, p.y, capR + 10 + pulse, 0, Math.PI * 2);
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 3.5;
        ctx.stroke();
        ctx.fillStyle = '#fde047';
        ctx.font = '900 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('🎯 押注!', p.x, p.y - capR - 12);
        ctx.restore();
      }
    }

    // 4. Golden Chip (public pickup)
    if (st.goldChip) {
      const ch = st.goldChip;
      ctx.save();
      ctx.translate(ch.x, ch.y);
      const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, ch.r + 18);
      glow.addColorStop(0, 'rgba(251, 191, 36, 0.65)');
      glow.addColorStop(1, 'rgba(251, 191, 36, 0)');
      ctx.beginPath(); ctx.arc(0, 0, ch.r + 18, 0, Math.PI * 2); ctx.fillStyle = glow; ctx.fill();

      ctx.rotate(RB.animTime * 1.9);
      ctx.beginPath(); ctx.arc(0, 0, ch.r, 0, Math.PI * 2);
      ctx.fillStyle = '#f59e0b'; ctx.fill();
      ctx.lineWidth = 3; ctx.strokeStyle = '#fef08a'; ctx.setLineDash([6, 4]); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(0, 0, ch.r - 5, 0, Math.PI * 2);
      ctx.fillStyle = '#fbbf24'; ctx.fill();
      ctx.rotate(-RB.animTime * 1.9);
      ctx.fillStyle = '#451a03';
      ctx.font = '900 13px sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('¥', 0, 1);
      ctx.restore();
    }

    // 5. Overpass Entry Ramps (drawn under ground balls; elevated track drawn above ground balls!)
    for (const ov of st.overpasses) {
      ctx.save();
      const pulse = Math.sin(RB.animTime * 6) * 2.5;
      ctx.beginPath();
      ctx.arc(ov.entryX, ov.entryY, ov.entryR + 4 + pulse, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(ov.entryX, ov.entryY, ov.entryR, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(14, 116, 144, 0.55)';
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#38bdf8';
      ctx.stroke();
      ctx.fillStyle = '#e0f2fe';
      ctx.font = '900 10px sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('入口', ov.entryX, ov.entryY);
      drawRoundBadge(ctx, ov.entryX - 18, ov.entryY - 18, ov.roundsLeft, '#38bdf8', '桥');
      ctx.restore();
    }

    // 6. Targeting Ghost Previews (STRICT BLIND BOX ANTI-LEAK!)
    const targeting = RB.targeting;
    const mouse = RB.mouse;
    if (targeting && mouse.inside && !st.privacyCurtain) {
      renderTargetingPreview(ctx, targeting, mouse, bounds, allPockets);
    }

    // 7. Free Ball Placement Preview
    if (st.phase === 'placing' && !targeting && !st.privacyCurtain && RB.isHumanTurn()) {
      const cue = RB.getCueBall();
      const r = cue ? cue.r : C.BALL_R;
      const ok = RB.isLegalCueSpot(mouse.x, mouse.y);
      ctx.save();
      ctx.beginPath(); ctx.arc(mouse.x, mouse.y, r, 0, Math.PI * 2);
      ctx.fillStyle = ok ? 'rgba(255,255,255,0.7)' : 'rgba(239,68,68,0.5)';
      ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = ok ? '#34d399' : '#ef4444'; ctx.stroke();
      ctx.restore();
    }

    // 8. Ground Balls
    for (const b of st.balls) {
      if (b.pocketed || b.overpassRide) continue;
      if (b.type === 'cue' && st.phase === 'placing' && !targeting && RB.isHumanTurn()) continue;
      drawBall(ctx, b, false);
    }

    // 9. Elevated Overpass Tracks + Riding Balls (drawn ABOVE ground balls!)
    for (const ov of st.overpasses) {
      const exitP = RB.findPocketByUid(ov.exitUid);
      if (!exitP) continue;
      ctx.save();
      // Glowing track rails
      ctx.beginPath();
      ctx.moveTo(ov.entryX, ov.entryY);
      ctx.lineTo(exitP.x, exitP.y);
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
      ctx.lineWidth = 20;
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(ov.entryX, ov.entryY);
      ctx.lineTo(exitP.x, exitP.y);
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 3;
      ctx.setLineDash([12, 10]);
      ctx.lineDashOffset = -RB.animTime * 68;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    for (const b of st.balls) {
      if (!b.pocketed && b.overpassRide) {
        drawBall(ctx, b, true);
      }
    }

    // 10. Runaway Snowball
    if (st.snowball && st.snowball.active) {
      const sb = st.snowball;
      ctx.save();
      ctx.translate(sb.x, sb.y);
      const glow = ctx.createRadialGradient(0, 0, sb.r * 0.3, 0, 0, sb.r + 16);
      glow.addColorStop(0, 'rgba(224, 242, 254, 0.85)');
      glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.beginPath(); ctx.arc(0, 0, sb.r + 16, 0, Math.PI * 2); ctx.fillStyle = glow; ctx.fill();

      ctx.rotate(sb.rot);
      const g = ctx.createRadialGradient(-sb.r * 0.3, -sb.r * 0.3, 3, 0, 0, sb.r);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.65, '#bae6fd');
      g.addColorStop(1, '#38bdf8');
      ctx.beginPath(); ctx.arc(0, 0, sb.r, 0, Math.PI * 2);
      ctx.fillStyle = g; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = '#e0f2fe'; ctx.stroke();

      // Snowflakes/facets
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = 2;
      for (let k = 0; k < 4; k++) {
        const a = (k * Math.PI) / 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * sb.r * 0.25, Math.sin(a) * sb.r * 0.25);
        ctx.lineTo(Math.cos(a) * sb.r * 0.72, Math.sin(a) * sb.r * 0.72);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 11. Shovel Cue Visual Wave during simulation
    if (st.phase === 'simulating' && st.simMode === 'shot' && st.activeCueCard === 'cue_shovel') {
      const cue = RB.getCueBall();
      if (cue && !cue.pocketed && !cue.overpassRide) {
        const csp = Math.hypot(cue.vx, cue.vy);
        if (csp > 1.8) {
          const a = Math.atan2(cue.vy, cue.vx);
          ctx.save();
          ctx.translate(cue.x, cue.y);
          ctx.rotate(a);
          ctx.fillStyle = 'rgba(251, 191, 36, 0.26)';
          ctx.strokeStyle = '#fde047';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(10, 0, C.SHOVEL_WIDTH * 0.52, -Math.PI * 0.42, Math.PI * 0.42);
          ctx.lineTo(6, 0);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }
    }

    // 12. Human Aiming Overlay (ALWAYS FULL AIMING ASSIST!)
    const aim = RB.aim;
    if (aim.active && st.phase === 'aiming' && RB.isHumanTurn() && !st.privacyCurtain) {
      const cue = RB.getCueBall();
      if (cue && !cue.pocketed && aim.pullLen >= C.CANCEL_DEADZONE) {
        drawAimOverlay(ctx, cue, aim.dirX, aim.dirY, aim.power, true);
      } else if (cue && !cue.pocketed) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(cue.x, cue.y, cue.r + 12, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(251, 113, 133, 0.8)';
        ctx.lineWidth = 2; ctx.setLineDash([4, 4]); ctx.stroke();
        ctx.fillStyle = '#fecdd3'; ctx.font = 'bold 12px sans-serif'; ctx.textAlign = 'center';
        ctx.fillText('松手取消出杆', cue.x, cue.y - cue.r - 14);
        ctx.restore();
      }
    }

    // 13. AI Telegraph Aim Preview
    if (RB.aiAimPreview && st.phase === 'ai_thinking') {
      const cue = RB.getCueBall();
      if (cue && !cue.pocketed) {
        drawAimOverlay(ctx, cue, RB.aiAimPreview.dirX, RB.aiAimPreview.dirY, RB.aiAimPreview.power, false);
      }
    }

    // 14. VFX Layer
    renderVFX(ctx, bounds);
    ctx.restore();
  };

  function renderTargetingPreview(ctx, targeting, mouse, bounds, allPockets) {
    const cid = targeting.cardId;
    const blindActive = !!(RB.state.blindBox && RB.state.blindBox.turnsLeft > 0);

    if (cid === 'gold_chip') {
      const ok = RB.isLegalCircleSpot(mouse.x, mouse.y, C.CHIP_R);
      ctx.save();
      ctx.beginPath(); ctx.arc(mouse.x, mouse.y, C.CHIP_R, 0, Math.PI * 2);
      ctx.fillStyle = ok ? 'rgba(251, 191, 36, 0.45)' : 'rgba(239, 68, 68, 0.45)';
      ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = ok ? '#fde047' : '#ef4444'; ctx.stroke();
      ctx.restore();
    } else if (cid === 'overpass') {
      if (targeting.step === 1) {
        const ok = RB.isLegalCircleSpot(mouse.x, mouse.y, C.OVERPASS_ENTRY_R, { pocketPadding: 14, ballPadding: 6 });
        ctx.save();
        ctx.beginPath(); ctx.arc(mouse.x, mouse.y, C.OVERPASS_ENTRY_R, 0, Math.PI * 2);
        ctx.fillStyle = ok ? 'rgba(56, 189, 248, 0.42)' : 'rgba(239, 68, 68, 0.45)';
        ctx.fill();
        ctx.lineWidth = 2.5; ctx.strokeStyle = ok ? '#38bdf8' : '#ef4444'; ctx.stroke();
        ctx.restore();
      } else {
        // Step 2: highlight chosen entry + all selectable pockets/holes
        const e = targeting.entryPos;
        ctx.save();
        ctx.beginPath(); ctx.arc(e.x, e.y, C.OVERPASS_ENTRY_R, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(56, 189, 248, 0.55)'; ctx.fill();
        ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 3; ctx.stroke();

        for (const p of allPockets) {
          const hover = Math.hypot(mouse.x - p.x, mouse.y - p.y) <= RB.getPocketCaptureRadius(p) + 18;
          ctx.beginPath(); ctx.arc(p.x, p.y, RB.getPocketCaptureRadius(p) + 8, 0, Math.PI * 2);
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
          ctx.beginPath(); ctx.arc(p.x, p.y, RB.getPocketCaptureRadius(p) + 10, 0, Math.PI * 2);
          ctx.strokeStyle = '#22d3ee'; ctx.lineWidth = 4; ctx.stroke();
          continue;
        }
        const hover = Math.hypot(mouse.x - p.x, mouse.y - p.y) <= RB.getPocketCaptureRadius(p) + 20;
        ctx.beginPath(); ctx.arc(p.x, p.y, RB.getPocketCaptureRadius(p) + (hover ? 12 : 7), 0, Math.PI * 2);
        ctx.strokeStyle = hover ? '#fbbf24' : (cid === 'portal_pockets' ? '#e879f9' : '#fde047');
        ctx.lineWidth = hover ? 4 : 2.5;
        ctx.stroke();
      }
      ctx.restore();
    } else if (cid === 'snowball') {
      const cue = RB.getCueBall();
      if (cue && !cue.pocketed) {
        const dx = mouse.x - cue.x, dy = mouse.y - cue.y;
        const l = Math.hypot(dx, dy) || 1;
        const ux = dx / l, uy = dy / l;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(cue.x, cue.y);
        ctx.lineTo(cue.x + ux * 220, cue.y + uy * 220);
        ctx.strokeStyle = '#bae6fd';
        ctx.lineWidth = 4;
        ctx.setLineDash([10, 8]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(cue.x + ux * 36, cue.y + uy * 36, 17, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(186, 230, 253, 0.55)'; ctx.fill();
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke();
        ctx.restore();
      }
    } else if (cid === 'paint_bomb') {
      const { own, allCovered } = RB.getPaintBombTargets(RB.state.turn, mouse.x, mouse.y);
      ctx.save();
      ctx.beginPath(); ctx.arc(mouse.x, mouse.y, C.PAINT_BOMB_R, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(251, 191, 36, 0.16)'; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = '#fbbf24'; ctx.setLineDash([8, 6]); ctx.stroke(); ctx.setLineDash([]);

      // STRICT ANTI-LEAK: during Blind Box, highlight covered balls neutrally!
      if (blindActive) {
        allCovered.forEach(b => {
          if (b.type === 'cue') return;
          ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = '#c084fc'; ctx.lineWidth = 2.5; ctx.stroke();
        });
      } else {
        own.forEach(b => {
          ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 3.5; ctx.stroke();
          ctx.fillStyle = '#fef08a'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
          ctx.fillText('刷漆', b.x, b.y - b.r - 8);
        });
      }
      ctx.restore();
    } else if (cid === 'star_laser') {
      const drag = targeting.laserDrag;
      let x1, y1, x2, y2;
      if (drag && drag.active) {
        x1 = drag.x1; y1 = drag.y1;
        x2 = drag.x2; y2 = drag.y2;
        if (Math.hypot(x2 - x1, y2 - y1) < 6) { x2 = x1 + 100; y2 = y1; }
      } else {
        const ang = targeting.hoverAngle || 0;
        x1 = mouse.x; y1 = mouse.y;
        x2 = mouse.x + Math.cos(ang) * 120;
        y2 = mouse.y + Math.sin(ang) * 120;
      }

      drawLaserBandStrip(ctx, x1, y1, x2, y2, C.LASER_HALF_W, 'rgba(34, 211, 238, 0.17)', 'rgba(34, 211, 238, 0.88)', bounds);

      const res = RB.getStarLaserTargets(RB.state.turn, x1, y1, x2, y2);
      ctx.save();
      if (blindActive) {
        // STRICT ANTI-LEAK: never reveal own/enemy/8-ball inside laser preview!
        res.allCovered.forEach(b => {
          if (b.type === 'cue') return;
          ctx.beginPath(); ctx.arc(b.x, b.y, b.r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = '#e2e8f0'; ctx.lineWidth = 2.5; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
          ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
          ctx.fillText('区域内', b.x, b.y - b.r - 8);
        });
      } else {
        res.harvestBalls.forEach(hb => {
          ctx.beginPath(); ctx.arc(hb.x, hb.y, hb.r + 7, 0, Math.PI * 2);
          ctx.strokeStyle = '#34d399'; ctx.lineWidth = 3.5; ctx.stroke();
          ctx.fillStyle = '#bbf7d0'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
          ctx.fillText('收割!', hb.x, hb.y - hb.r - 8);
        });
        res.knockEnemyBalls.forEach(({ ball: eb }) => {
          ctx.beginPath(); ctx.arc(eb.x, eb.y, eb.r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = '#fb923c'; ctx.lineWidth = 2.5; ctx.stroke();
          ctx.fillStyle = '#fed7aa'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
          ctx.fillText('炸飞', eb.x, eb.y - eb.r - 8);
        });
        res.immuneBalls.forEach(ib => {
          ctx.beginPath(); ctx.arc(ib.x, ib.y, ib.r + 6, 0, Math.PI * 2);
          ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 2; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
          ctx.fillStyle = '#e2e8f0'; ctx.font = 'bold 10px sans-serif'; ctx.textAlign = 'center';
          ctx.fillText('绕过', ib.x, ib.y - ib.r - 8);
        });
      }
      ctx.restore();
    }
  }

  function drawBall(ctx, b, elevated) {
    const st = RB.state;
    const masked = RB.isMaskedBall(b);
    const bloated = !masked && RB.isBloatedBall(b);
    const timid = !masked && b.type === 'eight' && st.timidEight && st.timidEight.roundsLeft > 0;
    const drawR = elevated ? b.r * 1.15 : b.r;
    const yLift = elevated ? -10 : 0;
    const bx = b.x, by = b.y + yLift;

    ctx.save();

    // Shadow
    ctx.beginPath();
    ctx.arc(b.x + (elevated ? 6 : 2.5), b.y + (elevated ? 10 : 3.5), drawR, 0, Math.PI * 2);
    ctx.fillStyle = elevated ? 'rgba(0,0,0,0.52)' : 'rgba(0,0,0,0.42)';
    ctx.fill();

    // Active Cue Form aura
    if (b.type === 'cue' && st.activeCueCard) {
      const col = st.activeCueCard === 'cue_shovel' ? '#fbbf24' : '#a78bfa';
      ctx.beginPath();
      ctx.arc(bx, by, drawR + 5 + Math.sin(RB.animTime * 9) * 2, 0, Math.PI * 2);
      ctx.strokeStyle = col;
      ctx.lineWidth = 3;
      ctx.stroke();
    }

    // Bloated pulsing warning rim
    if (bloated) {
      ctx.beginPath();
      ctx.arc(bx, by, drawR + 3 + Math.sin(RB.animTime * 7) * 1.5, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(244, 114, 182, 0.72)';
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    // Ball Body
    ctx.beginPath();
    ctx.arc(bx, by, drawR, 0, Math.PI * 2);
    ctx.save();
    ctx.clip();

    if (masked) {
      // BLIND BOX MYSTERY SHELL (IDENTICAL FOR ALL COLORED BALLS & BLACK 8!)
      const mg = ctx.createRadialGradient(bx - drawR * 0.3, by - drawR * 0.3, 2, bx, by, drawR);
      mg.addColorStop(0, '#312e81');
      mg.addColorStop(0.6, '#1e1b4b');
      mg.addColorStop(1, '#09071a');
      ctx.fillStyle = mg;
      ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);
    } else if (b.style === 'stripe') {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);
      ctx.fillStyle = b.color;
      ctx.fillRect(bx - drawR, by - drawR * 0.56, drawR * 2, drawR * 1.12);
    } else if (b.style === 'cue') {
      ctx.fillStyle = st.activeCueCard === 'cue_bowling' ? '#e2e8f0' : '#f8fafc';
      ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);
    } else {
      ctx.fillStyle = b.color;
      ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);
    }

    // 3D glossy shading
    const shade = ctx.createRadialGradient(bx - drawR * 0.35, by - drawR * 0.35, drawR * 0.1, bx, by, drawR * 1.08);
    shade.addColorStop(0, 'rgba(255,255,255,0.48)');
    shade.addColorStop(0.45, 'rgba(255,255,255,0.04)');
    shade.addColorStop(1, 'rgba(0,0,0,0.46)');
    ctx.fillStyle = shade;
    ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);
    ctx.restore();

    // Rim
    ctx.beginPath();
    ctx.arc(bx, by, drawR, 0, Math.PI * 2);
    ctx.lineWidth = masked ? 2 : (b.type === 'eight' ? 2 : (b.isExtra ? 1.8 : 1));
    ctx.strokeStyle = masked ? '#c084fc' : (b.type === 'eight' ? '#fbbf24' : (b.isExtra ? '#fde047' : 'rgba(0,0,0,0.38)'));
    ctx.stroke();

    // Face / Number / Symbol
    if (masked) {
      ctx.fillStyle = '#f5d0fe';
      ctx.font = '900 13px sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('?', bx, by + 1);
    } else if (timid) {
      // Panicked Black 8 face!
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(bx - 4, by - 2.5, 3, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(bx + 4, by - 2.5, 3, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#0f172a';
      const jitter = Math.sin(RB.animTime * 22) * 0.8;
      ctx.beginPath(); ctx.arc(bx - 4 + jitter, by - 2.5, 1.3, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(bx + 4 + jitter, by - 2.5, 1.3, 0, Math.PI * 2); ctx.fill();
      // Scared open O mouth
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(bx, by + 4.2, 2.8, 0, Math.PI * 2); ctx.stroke();
      // Sweat drop
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath(); ctx.arc(bx + drawR - 1, by - drawR + 3, 2.4, 0, Math.PI * 2); ctx.fill();
    } else if (b.type === 'object' || b.type === 'eight') {
      ctx.beginPath();
      ctx.arc(bx, by, 6.2, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.fillStyle = '#0f172a';
      ctx.font = '900 8.5px sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(b.isExtra ? '★' : String(b.num), bx, by + 0.5);
    } else if (b.type === 'cue') {
      if (st.activeCueCard === 'cue_bowling') {
        // 3 bowling finger holes!
        ctx.fillStyle = '#334155';
        ctx.beginPath(); ctx.arc(bx - 6, by - 6, 3.2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(bx + 4, by - 7, 3.2, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(bx - 1, by + 4, 3.6, 0, Math.PI * 2); ctx.fill();
      } else {
        ctx.beginPath();
        ctx.arc(bx + 3, by - 3, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = st.activeCueCard === 'cue_shovel' ? '#f59e0b' : '#38bdf8';
        ctx.fill();
      }
    }

    ctx.restore();
  }

  // FULL AIMING ASSIST (ALWAYS RETAINED — NEVER DEGRADES!)
  function drawAimOverlay(ctx, cue, dirX, dirY, power, isHuman) {
    const accent = isHuman ? (RB.state.turn === 'p1' ? '#38bdf8' : '#fb7185') : '#fb7185';
    const ray = RB.computeAimRaycast(cue, dirX, dirY);
    ctx.save();

    // 1. Dashed cue path to ghost ball
    ctx.beginPath();
    ctx.moveTo(cue.x, cue.y);
    ctx.lineTo(ray.ghostX, ray.ghostY);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2.2;
    ctx.setLineDash([8, 6]);
    ctx.stroke();
    ctx.setLineDash([]);

    // 2. Ghost ball circle (scales with cue.r for Giant Bowling Ball!)
    ctx.beginPath();
    ctx.arc(ray.ghostX, ray.ghostY, cue.r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.88)';
    ctx.stroke();

    // 3. Target ball deflection vector OR rail reflection (ALWAYS ON!)
    if (ray.hitType === 'ball' && ray.hitBall) {
      const len = 72 + power * 58;
      ctx.beginPath();
      ctx.moveTo(ray.hitBall.x, ray.hitBall.y);
      ctx.lineTo(ray.hitBall.x + ray.hitNx * len, ray.hitBall.y + ray.hitNy * len);
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 3;
      ctx.stroke();
      const ax = ray.hitBall.x + ray.hitNx * len;
      const ay = ray.hitBall.y + ray.hitNy * len;
      const a = Math.atan2(ray.hitNy, ray.hitNx);
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax - Math.cos(a - 0.45) * 9, ay - Math.sin(a - 0.45) * 9);
      ctx.lineTo(ax - Math.cos(a + 0.45) * 9, ay - Math.sin(a + 0.45) * 9);
      ctx.closePath();
      ctx.fillStyle = '#fbbf24';
      ctx.fill();
    } else {
      const dot = dirX * ray.hitNx + dirY * ray.hitNy;
      const rx = dirX - 2 * dot * ray.hitNx;
      const ry = dirY - 2 * dot * ray.hitNy;
      ctx.beginPath();
      ctx.moveTo(ray.ghostX, ray.ghostY);
      ctx.lineTo(ray.ghostX + rx * 78, ray.ghostY + ry * 78);
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = 1.9;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Preview Shovel Cue wide arc while aiming!
    if (RB.state.activeCueCard === 'cue_shovel') {
      const a = Math.atan2(dirY, dirX);
      ctx.save();
      ctx.translate(cue.x, cue.y);
      ctx.rotate(a);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.72)';
      ctx.fillStyle = 'rgba(251, 191, 36, 0.14)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(10, 0, C.SHOVEL_WIDTH * 0.52, -Math.PI * 0.42, Math.PI * 0.42);
      ctx.lineTo(6, 0);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 4. Cue stick
    const pullback = 18 + power * 82;
    const stickLen = 195;
    const tipX = cue.x - dirX * (cue.r + pullback);
    const tipY = cue.y - dirY * (cue.r + pullback);
    const buttX = tipX - dirX * stickLen;
    const buttY = tipY - dirY * stickLen;

    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(buttX, buttY);
    ctx.lineTo(tipX, tipY);
    const stickGrad = ctx.createLinearGradient(buttX, buttY, tipX, tipY);
    stickGrad.addColorStop(0, RB.state.turn === 'p1' ? '#1e293b' : '#4c0519');
    stickGrad.addColorStop(0.35, RB.state.turn === 'p1' ? '#0ea5e9' : '#e11d48');
    stickGrad.addColorStop(0.92, '#fde68a');
    stickGrad.addColorStop(1, '#38bdf8');
    ctx.strokeStyle = stickGrad;
    ctx.lineWidth = 6.5;
    ctx.stroke();

    // 5. Power Meter Bar
    if (isHuman) {
      const barW = 200, barH = 12;
      const bx = C.TABLE_CX - barW / 2, by = C.BASE_BOTTOM + 22;
      drawRoundedRect(ctx, bx, by, barW, barH, 6);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      ctx.fill();
      ctx.strokeStyle = '#334155'; ctx.lineWidth = 1.5; ctx.stroke();

      const fillW = Math.max(4, barW * power);
      const pGrad = ctx.createLinearGradient(bx, by, bx + barW, by);
      pGrad.addColorStop(0, '#34d399');
      pGrad.addColorStop(0.55, '#fbbf24');
      pGrad.addColorStop(1, '#ef4444');
      drawRoundedRect(ctx, bx + 1, by + 1, fillW - 2, barH - 2, 5);
      ctx.fillStyle = pGrad; ctx.fill();

      ctx.fillStyle = power > 0.9 ? '#fde047' : '#e2e8f0';
      ctx.font = 'bold 11.5px sans-serif';
      ctx.textAlign = 'left';
      ctx.fillText(`力度 ${Math.round(power * 100)}%${power > 0.92 ? ' 💥满力炸球!' : ''}`, bx + barW + 10, by + 10);
    }

    ctx.restore();
  }

  function renderVFX(ctx, bounds) {
    for (const v of RB.vfxList) {
      const t = Math.max(0, v.life / v.maxLife);
      ctx.save();
      if (v.type === 'ring') {
        const curR = v.maxR * (1 - t * 0.72);
        ctx.globalAlpha = t;
        ctx.beginPath(); ctx.arc(v.x, v.y, curR, 0, Math.PI * 2);
        ctx.strokeStyle = v.color; ctx.lineWidth = v.lineWidth * t + 1; ctx.stroke();
      } else if (v.type === 'beam') {
        ctx.globalAlpha = t;
        ctx.beginPath(); ctx.moveTo(v.x1, v.y1); ctx.lineTo(v.x2, v.y2);
        ctx.strokeStyle = v.color; ctx.lineWidth = 6 * t + 1; ctx.stroke();
      } else if (v.type === 'free_laser') {
        ctx.globalAlpha = t * 0.78;
        drawLaserBandStrip(ctx, v.x1, v.y1, v.x2, v.y2, C.LASER_HALF_W, v.color, null, bounds);
        ctx.globalAlpha = t;
        drawLaserBandStrip(ctx, v.x1, v.y1, v.x2, v.y2, 7, '#ffffff', null, bounds);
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
      } else if (v.type === 'banner') {
        const alpha = Math.min(1, t * 2.4);
        const yOff = (1 - t) * 28;
        ctx.globalAlpha = alpha;
        ctx.font = '900 16px "Segoe UI", "PingFang SC", sans-serif';
        const tw = ctx.measureText(v.text).width;
        const bw = Math.min(C.CANVAS_W - 60, tw + 36), bh = 38;
        drawRoundedRect(ctx, v.x - bw / 2, v.y - yOff - bh / 2, bw, bh, 19);
        ctx.fillStyle = 'rgba(9, 13, 22, 0.92)'; ctx.fill();
        ctx.lineWidth = 2.5; ctx.strokeStyle = v.color; ctx.stroke();
        ctx.fillStyle = v.color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(v.text, v.x, v.y - yOff + 1);
      }
      ctx.restore();
    }
  }
})();
