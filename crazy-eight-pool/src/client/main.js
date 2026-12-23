// Client Entry Point — Wires Lobby, Parlor Renderer, QQ Controls, Hit-Stop PresentationQueue,
// LocalTransport (PvE / Local PvP) & WsTransport (M2 Authoritative Online 1v1)
import { CONST, EMOTES, HITSTOP_DURATIONS } from '../engine/constants.js';
import {
  CARD_DEFS,
  CARD_MAP,
  canShootNow,
  factionLabel,
  getActiveBallCount,
  getActiveShooterBall,
  getAllPockets,
  getBallOwner,
  getCueBall,
  getEffectiveBaseBallRadius,
  getEffectiveCardCost,
  getOpponent,
  getPlayBounds,
  getPocketCaptureRadius,
  getRemainingOwnBalls,
  getRemainingOwnCount,
  isFrenzyRound,
  isFrozenBall,
  isOpenTable,
  isPowderKegBall,
  isSnookerActive,
  sideLabel,
} from '../engine/cards.js';
import { canEndTurnNow, getCardPlayBlockReason } from '../engine/engine.js';
import { findSafeSpot, isLegalCircleSpot, isLegalCueSpot } from '../engine/helpers.js';
import { normalizeRoomCode } from '../server/protocol.js';
import { createSfx } from './audio/sfx.js';
import { createPresentationQueue } from './fx/presentation-queue.js';
import { createTableRenderer } from './render/table-renderer.js';
import { createQQControls } from './input/qq-controls.js';
import { createLocalTransport } from './net/local-transport.js';
import { createWsTransport, loadSavedOnlineSession } from './net/ws-transport.js';

const NICK_STORAGE_KEY = 'crazy_eight_pool_nick_v1';

const canvas = document.getElementById('tableCanvas');
const sfx = createSfx();
const presentationQueue = createPresentationQueue(
  document.getElementById('centerSplash'),
  document.getElementById('tableStage'),
  {
    onBusyChange() {
      syncMobileActionPad();
    },
  }
);
const renderer = createTableRenderer(canvas);

let latestView = null;
let currentMode = 'pve'; // 'pve' | 'pvp' | 'online'
let peekAiTraps = false;
let targeting = null;
let remoteAimPreview = null;
let onlineRoomInfo = null;
let onlineSession = null;
const emoteTimers = { p1: null, p2: null };

// Mobile & Touch Adaptive UI State
const mobileCompactMql = window.matchMedia('(pointer: coarse) and (max-height: 540px), (max-height: 500px) and (max-width: 1024px)');
const mobilePortraitMql = window.matchMedia('(max-width: 720px) and (orientation: portrait)');
const coarsePointerMql = window.matchMedia('(pointer: coarse)');
let mobileHandOpen = false;
let inspectedHandIndex = null;
let lastAimResetKey = '';
let activeDragPointerId = null;
let lastDragClientX = 0;
let lastDragClientY = 0;
let lastDragTs = 0;

function isMobileCompactLayout() {
  return mobileCompactMql.matches;
}

function isTouchControlActive() {
  return qqControls.state.inputMode === 'touch';
}

function syncRotateOverlay() {
  const overlay = document.getElementById('rotateOverlay');
  if (!overlay) return;
  const lobbyHidden = document.getElementById('lobbyOverlay')?.classList.contains('hidden');
  const onlineOpen = document.getElementById('onlineModal')?.classList.contains('open');
  const rulesOpen = document.getElementById('rulesModal')?.classList.contains('open');
  const iosFsOpen = document.getElementById('iosFullscreenModal')?.classList.contains('open');
  // Allow portrait comfortably in Lobby, Online room setup, and 50-card Gallery; prompt landscape once in match
  const shouldShow = !!(mobilePortraitMql.matches && lobbyHidden && !onlineOpen && !rulesOpen && !iosFsOpen);
  overlay.classList.toggle('open', shouldShow);
  overlay.setAttribute('aria-hidden', shouldShow ? 'false' : 'true');
}

function openModal(id) {
  document.getElementById(id).classList.add('open');
  syncRotateOverlay();
}
function closeModal(id) {
  document.getElementById(id).classList.remove('open');
  syncRotateOverlay();
}

function setOnlineStatus(text, kind = '') {
  const bar = document.getElementById('onlineStatusBar');
  if (!bar) return;
  bar.textContent = text;
  bar.className = `online-status-bar ${kind}`;
}

function updateUrlRoomParam(roomCode) {
  try {
    const url = new URL(window.location.href);
    if (roomCode) {
      url.searchParams.set('room', roomCode);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // Ignore history API restrictions
  }
}

async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  document.body.removeChild(ta);
  return ok;
}

function showEmoteBubble(side, label) {
  const el = document.getElementById(side === 'p2' ? 'p2EmoteBubble' : 'p1EmoteBubble');
  if (!el) return;
  const who = latestView ? sideLabel(latestView, side) : (side === 'p1' ? 'P1' : 'P2');
  el.textContent = `${who}：${label}`;
  el.classList.remove('visible');
  void el.offsetWidth; // Force reflow so back-to-back emotes replay pop animation
  el.classList.add('visible');
  if (emoteTimers[side]) clearTimeout(emoteTimers[side]);
  emoteTimers[side] = setTimeout(() => {
    el.classList.remove('visible');
  }, 3600);
}

const localTransport = createLocalTransport({
  presentationQueue,
  onState(view) {
    if (currentMode === 'online') return;
    latestView = view;
    updateUI();
  },
  onAiAimPreview(preview) {
    if (currentMode === 'online') return;
    remoteAimPreview = preview;
  },
  onPrivacyCurtain(raw, ev) {
    const s = raw.sides[ev.side];
    const fac = factionLabel(s.faction);
    document.getElementById('curtainTitle').textContent = `轮到 ${sideLabel(raw, ev.side)}（${fac}）行动`;
    document.getElementById('curtainMeta').textContent =
      `费用：${s.mana} / ${s.effectiveMaxMana} ${ev.noteStr || ''} ｜ 手牌：${s.hand.length} 张 ｜ 剩余彩球：${getRemainingOwnCount(raw, ev.side)} 颗`;
    openModal('privacyCurtain');
  },
  onEvents(events) {
    if (currentMode === 'online') return;
    processEventBatch(events);
  },
});

const wsTransport = createWsTransport({
  presentationQueue,
  onState(view) {
    if (currentMode !== 'online') return;
    latestView = view;
    if (view && onlineRoomInfo && onlineRoomInfo.status === 'playing') {
      closeModal('onlineModal');
      document.getElementById('lobbyOverlay').classList.add('hidden');
      syncRotateOverlay();
    }
    updateUI();
  },
  onEvents(events) {
    if (currentMode !== 'online') return;
    processEventBatch(events);
  },
  onRemoteAimPreview(preview) {
    if (currentMode !== 'online') return;
    remoteAimPreview = preview;
  },
  onRoomUpdate(room, session, meta = {}) {
    onlineRoomInfo = room;
    onlineSession = session;
    renderOnlineModal();
    if (session && session.roomCode) {
      updateUrlRoomParam(session.roomCode);
    } else if (meta.left || meta.reconnectFailed) {
      updateUrlRoomParam(null);
    }
    if (meta.reconnected && room && room.status === 'playing') {
      closeModal('onlineModal');
      document.getElementById('lobbyOverlay').classList.add('hidden');
      syncRotateOverlay();
      presentationQueue.enqueue({
        badge: '🌐 重连成功',
        title: `已恢复房间 ${room.code} 对局！`,
        color: '#34d399',
        duration: 1.2,
      });
    }
    if (currentMode === 'online') {
      updateUI();
      updateGameOverModalForOnline();
    }
  },
  onMatchStarted(room, session, msg) {
    currentMode = 'online';
    activeTransport = wsTransport;
    onlineRoomInfo = room;
    onlineSession = session;
    targeting = null;
    remoteAimPreview = null;
    qqControls.unlockAim();
    qqControls.resetSpinAndElev();
    renderer.clearVFX();
    closeModal('onlineModal');
    closeModal('gameOverModal');
    closeModal('privacyCurtain');
    document.getElementById('lobbyOverlay').classList.add('hidden');
    syncRotateOverlay();
    const starterName = room?.players?.[msg.startingSide]?.nickname || (msg.startingSide === 'p1' ? 'P1' : 'P2');
    presentationQueue.enqueue({
      badge: `第 ${msg.matchIndex || 1} 局开始`,
      title: `🎱 ${starterName} 先手开球！`,
      subtitle: '双方手牌与暗谋严格保密',
      color: '#38bdf8',
      kind: 'gold',
      duration: 1.2,
    });
  },
  onEmote(msg) {
    if (currentMode !== 'online') return;
    sfx.ensure();
    sfx.playCard();
    showEmoteBubble(msg.side, msg.label);
  },
  onConnectionStatus(status, detail) {
    if (status === 'connected') setOnlineStatus(`🟢 ${detail}`, 'ok');
    else if (status === 'error') setOnlineStatus(`🔴 ${detail}`, 'err');
    else if (status === 'reconnecting' || status === 'connecting') setOnlineStatus(`🟡 ${detail}`, 'warn');
    else setOnlineStatus(`⚪ ${detail}`, '');
  },
  onError(message) {
    setOnlineStatus(`⚠️ ${message}`, 'err');
    if (currentMode === 'online' && !document.getElementById('onlineModal').classList.contains('open')) {
      presentationQueue.enqueue({ title: message, color: '#fb7185', duration: 1.15 });
    }
  },
});

let activeTransport = localTransport;

const qqControls = createQQControls({
  canvas,
  spinCanvas: document.getElementById('qqSpinCanvas'),
  elevCanvas: document.getElementById('qqElevCanvas'),
  powerCanvas: document.getElementById('qqPowerCanvas'),
  spinLabelEl: document.getElementById('qqSpinLabel'),
  elevLabelEl: document.getElementById('qqElevLabel'),
  powerLabelEl: document.getElementById('qqPowerLabel'),
  resetSpinBtn: document.getElementById('qqResetBtn'),
  getCueBall: () => (latestView ? getActiveShooterBall(latestView) : null),
  canAimNow: () =>
    !!(
      latestView &&
      !targeting &&
      !latestView.privacyCurtain &&
      activeTransport.isHumanTurn() &&
      latestView.phase === 'aiming' &&
      canShootNow(latestView) &&
      !presentationQueue.isBusy()
    ),
  onShoot(payload) {
    sfx.ensure();
    const res = activeTransport.sendCommand({ type: 'shoot', ...payload });
    if (!res.ok && res.error) {
      presentationQueue.enqueue({ title: res.error, color: '#fb7185', duration: 1.0 });
    }
  },
  onControlChange() {
    syncMobileActionPad();
  },
});

if (coarsePointerMql.matches || mobileCompactMql.matches) {
  qqControls.setInputMode('touch');
}

function getTargetingInputKind(tg) {
  if (!tg) return 'none';
  const cid = tg.effectiveCardId || tg.cardId;
  if (
    cid === 'portal_pockets' ||
    cid === 'call_pocket' ||
    cid === 'freeze_balls' ||
    cid === 'powder_keg' ||
    cid === 'fate_tether' ||
    (cid === 'overpass' && tg.step === 2) ||
    (cid === 'ball_cannon' && tg.step === 1)
  ) {
    return 'tap';
  }
  if (
    cid === 'star_laser' ||
    cid === 'snowball' ||
    cid === 'snowball_trio' ||
    cid === 'table_quake' ||
    (cid === 'tornado_sweep' && tg.step === 2) ||
    (cid === 'ball_cannon' && tg.step === 2)
  ) {
    return 'drag_dir';
  }
  return 'drag_pos';
}

function initVirtualCursorForPlacing(st) {
  if (!st) return;
  const b = getPlayBounds(st);
  const cue = getCueBall(st);
  const r = cue ? cue.r : CONST.BALL_R;
  if (st.kitchenOnlyPlacement) {
    const defX = b.left + b.width * 0.25;
    const spot = findSafeSpot(st, defX, CONST.TABLE_CY, r, { ignoreBallId: 0, kitchenOnly: true }) || { x: defX, y: CONST.TABLE_CY };
    qqControls.setVirtualCursor(spot.x, spot.y, { updateAngle: false });
  } else {
    const spot = findSafeSpot(st, CONST.TABLE_CX, CONST.TABLE_CY, r, { ignoreBallId: 0 }) || { x: CONST.TABLE_CX, y: CONST.TABLE_CY };
    qqControls.setVirtualCursor(spot.x, spot.y, { updateAngle: false });
  }
}

function initVirtualCursorForTargeting(tg) {
  if (!tg || !latestView) return;
  const kind = getTargetingInputKind(tg);
  if (kind === 'tap') return;
  const cid = tg.effectiveCardId || tg.cardId;
  if (kind === 'drag_pos') {
    qqControls.setVirtualCursor(CONST.TABLE_CX, CONST.TABLE_CY, { updateAngle: false });
    return;
  }
  // Direction-based cards: spawn cursor cleanly offset from origin so preview line/bounce shows immediately
  let ox = CONST.TABLE_CX;
  let oy = CONST.TABLE_CY;
  if (cid === 'star_laser' || cid === 'snowball' || cid === 'snowball_trio') {
    const cue = getCueBall(latestView);
    if (cue && !cue.pocketed) { ox = cue.x; oy = cue.y; }
  } else if (cid === 'tornado_sweep' && tg.entryPos) {
    ox = tg.entryPos.x; oy = tg.entryPos.y;
  } else if (cid === 'ball_cannon' && tg.cannonBallId != null) {
    const cb = latestView.balls.find(b => b.id === tg.cannonBallId && !b.pocketed);
    if (cb) { ox = cb.x; oy = cb.y; }
  }
  const offsetX = ox <= CONST.TABLE_CX ? 180 : -180;
  qqControls.setVirtualCursor(ox + offsetX, oy, { updateAngle: false });
}

function setMobileHandOpen(open) {
  mobileHandOpen = !!open;
  if (!mobileHandOpen) inspectedHandIndex = null;
  document.getElementById('handDock')?.classList.toggle('mobile-open', mobileHandOpen);
  document.getElementById('mobileHandToggle')?.classList.toggle('hidden-behind-drawer', mobileHandOpen);
  if (mobileHandOpen) {
    document.getElementById('qqSpinPopover')?.classList.remove('open');
    document.getElementById('mobileTrapPopover')?.classList.remove('open');
    document.getElementById('miniToolsBar')?.classList.remove('mobile-menu-open');
    document.getElementById('emotePopover')?.classList.remove('open');
  }
  renderMobileCardInspector();
}

function closeAllMobilePopovers() {
  if (mobileHandOpen) setMobileHandOpen(false);
  document.getElementById('qqSpinPopover')?.classList.remove('open');
  document.getElementById('mobileTrapPopover')?.classList.remove('open');
  document.getElementById('miniToolsBar')?.classList.remove('mobile-menu-open');
  document.getElementById('emotePopover')?.classList.remove('open');
}

function syncMobileSpinBadge() {
  const dot = document.getElementById('mobileSpinDot');
  const txt = document.getElementById('mobileSpinText');
  const toggleBtn = document.getElementById('mobileSpinToggle');
  if (!dot || !txt || !toggleBtn) return;
  const { spinX, spinY, elevation } = qqControls.state;
  const hasSpin = Math.hypot(spinX, spinY) > 0.14 || elevation > 0;
  dot.style.transform = `translate(${(spinX * 7).toFixed(1)}px, ${(-spinY * 7).toFixed(1)}px)`;
  dot.classList.toggle('active', hasSpin);
  toggleBtn.classList.toggle('has-spin', hasSpin);
  const spinName = qqControls.describeSpin();
  txt.textContent = elevation > 0 ? `${spinName} ${Math.round(elevation)}°` : spinName;
}

function syncMobileActionPad() {
  syncMobileSpinBadge();
  const primaryBtn = document.getElementById('mobilePrimaryBtn');
  const iconEl = document.getElementById('mpbIcon');
  const textEl = document.getElementById('mpbText');
  const cancelBtn = document.getElementById('mobileCancelBtn');
  if (!primaryBtn || !iconEl || !textEl || !cancelBtn) return;

  const st = latestView;
  primaryBtn.className = 'mobile-primary-btn';
  cancelBtn.style.display = 'none';

  if (!st || st.phase === 'gameover') {
    primaryBtn.disabled = true;
    iconEl.textContent = '🎱';
    textEl.textContent = '已结束';
    return;
  }
  if (!activeTransport.isHumanTurn() || st.privacyCurtain) {
    primaryBtn.disabled = true;
    iconEl.textContent = '⏳';
    textEl.textContent = currentMode === 'online' ? '对手回合' : 'AI 行动';
    return;
  }
  if (st.phase === 'simulating' || presentationQueue.isBusy()) {
    primaryBtn.disabled = true;
    iconEl.textContent = '✨';
    textEl.textContent = '结算中';
    return;
  }

  if (targeting) {
    const cid = targeting.effectiveCardId || targeting.cardId;
    const kind = getTargetingInputKind(targeting);
    cancelBtn.style.display = 'inline-flex';
    if (cid === 'freeze_balls' || cid === 'powder_keg') {
      const cnt = (targeting.selectedBallIds || []).length;
      primaryBtn.disabled = cnt === 0;
      primaryBtn.classList.add(cnt > 0 ? 'mode-confirm' : 'mode-wait');
      iconEl.textContent = cnt > 0 ? '✅' : '👆';
      textEl.textContent = cnt > 0 ? `确认(${cnt})` : '点选球';
      return;
    }
    if (kind === 'tap') {
      primaryBtn.disabled = true;
      primaryBtn.classList.add('mode-wait');
      iconEl.textContent = '👆';
      textEl.textContent = cid === 'portal_pockets' || cid === 'call_pocket' || cid === 'overpass' ? '点球袋' : '点目标球';
      return;
    }
    // Continuous position/direction targeting: confirm at current virtual cursor!
    primaryBtn.disabled = false;
    primaryBtn.classList.add('mode-confirm');
    iconEl.textContent = '⚡';
    textEl.textContent = (cid === 'overpass' || cid === 'pinball_bumpers' || cid === 'tornado_sweep') && targeting.step === 1
      ? '确认落点'
      : '确认释放';
    return;
  }

  if (st.phase === 'placing') {
    const legal = isLegalCueSpot(st, qqControls.state.mouseX, qqControls.state.mouseY, st.kitchenOnlyPlacement);
    primaryBtn.disabled = !legal;
    primaryBtn.classList.add(legal ? 'mode-confirm' : 'mode-invalid');
    iconEl.textContent = legal ? '✅' : '🚫';
    textEl.textContent = legal ? '放白球' : '位置非法';
    return;
  }

  if (!canShootNow(st)) {
    primaryBtn.disabled = true;
    iconEl.textContent = '⏭';
    textEl.textContent = '请结束';
    return;
  }

  if (qqControls.state.locked) {
    primaryBtn.disabled = false;
    primaryBtn.classList.add('mode-shoot');
    iconEl.textContent = '🎱';
    textEl.textContent = '出杆!';
    cancelBtn.style.display = 'inline-flex';
  } else {
    primaryBtn.disabled = false;
    primaryBtn.classList.add('mode-lock');
    iconEl.textContent = '🔒';
    textEl.textContent = '锁线';
  }
}

// Deferred VFX helper: fires card visuals AFTER center splash fades out (zero text occlusion!)
function runVisualEventNow(ev) {
  switch (ev.type) {
    case 'shot_launched':
      sfx.playCueHit(ev.power);
      if (ev.shake) renderer.addShake(ev.shake);
      break;
    case 'ball_clack':
      sfx.playBallClack(ev.intensity);
      if (ev.shake) renderer.addShake(ev.shake);
      break;
    case 'rail_hit':
      sfx.playRail(false);
      break;
    case 'ball_pocketed':
      sfx.playPocket();
      renderer.spawnRing(ev.x, ev.y, 40, ev.ballType === 'cue' ? '#ef4444' : '#34d399', 3.5, 0.48);
      renderer.spawnSparks(ev.x, ev.y, ev.color || '#ffffff', 14);
      break;
    case 'ball_spawned':
      renderer.spawnRing(ev.x, ev.y, 46, '#fde047', 4, 0.6);
      renderer.spawnSparks(ev.x, ev.y, ev.color, 12);
      break;
    case 'shovel_blast':
      sfx.playExplosion();
      renderer.addShake(16);
      renderer.spawnShovelFan(ev.x, ev.y, ev.ux, ev.uy, ev.reach, ev.halfAngle);
      renderer.spawnSparks(ev.x, ev.y, '#fde047', 34);
      break;
    case 'shovel_shatter':
      sfx.playShatter();
      renderer.addShake(11);
      renderer.spawnShatter(ev.x, ev.y, ev.color || '#fbbf24');
      break;
    case 'portal_teleport':
      sfx.playPortal();
      renderer.spawnBeam(ev.fromX, ev.fromY, ev.toX, ev.toY, '#22d3ee', 0.65);
      renderer.spawnRing(ev.fromX, ev.fromY, 46, '#22d3ee', 4, 0.45);
      renderer.spawnRing(ev.toX, ev.toY, 58, '#e879f9', 5, 0.55);
      break;
    case 'oversized_bounce':
      sfx.playRail(true);
      renderer.spawnRing(ev.x, ev.y, (ev.capR || 22) + 18, '#fbbf24', 3.5, 0.4);
      renderer.spawnFloatText(ev.x, ev.y - 16, ev.label, '#fde047');
      break;
    case 'blind_reveal':
      renderer.spawnRing(ev.x, ev.y, 58, '#c084fc', 5, 0.65);
      renderer.spawnFloatText(ev.x, ev.y - 22, `揭晓: ${ev.label}`, '#e9d5ff');
      break;
    case 'vfx_overpass':
      sfx.playPortal();
      renderer.spawnRing(ev.entryX, ev.entryY, 50, '#38bdf8', 4, 0.6);
      if (ev.exitX != null) renderer.spawnBeam(ev.entryX, ev.entryY, ev.exitX, ev.exitY, '#fbbf24', 0.85);
      break;
    case 'vfx_mole':
      sfx.playBurrow();
      renderer.addShake(8);
      renderer.spawnMole(ev.x, ev.y);
      renderer.spawnRing(ev.x, ev.y, 48, '#d97706', 4, 0.7);
      break;
    case 'vfx_black_hole':
      sfx.playPortal();
      if (latestView) {
        for (const p of getAllPockets(latestView)) renderer.spawnRing(p.x, p.y, 92, '#a78bfa', 5, 0.75);
      }
      break;
    case 'vfx_portal_link':
      sfx.playPortal();
      if (ev.x1 != null && ev.x2 != null) renderer.spawnBeam(ev.x1, ev.y1, ev.x2, ev.y2, '#e879f9', 0.9);
      break;
    case 'vfx_paint_bomb':
      sfx.playExplosion();
      renderer.addShake(11);
      renderer.spawnPaintSplash(ev.x, ev.y, ev.r);
      break;
    case 'vfx_star_laser':
      sfx.playLaser();
      renderer.addShake(15);
      if (ev.segments && ev.segments.length > 0) {
        renderer.spawnBouncingLaser(ev.segments, ev.color);
      } else {
        renderer.spawnLaser(ev.x1, ev.y1, ev.x2, ev.y2, ev.color);
      }
      break;
    case 'vfx_ring':
      if (ev.sfx) sfx.playByName(ev.sfx);
      renderer.spawnRing(ev.x, ev.y, ev.maxR, ev.color);
      break;
    case 'vfx_shake':
      if (ev.sfx) sfx.playByName(ev.sfx);
      renderer.addShake(ev.shake || 8);
      break;
    case 'snowball_hit':
      sfx.playSnowball();
      if (ev.shake) renderer.addShake(ev.shake);
      renderer.spawnSparks(ev.x, ev.y, '#bae6fd', 10);
      break;
    case 'snowball_melt':
      sfx.playSnowball();
      renderer.spawnRing(ev.x, ev.y, (ev.r || 20) + 28, '#bae6fd', 4, 0.5);
      break;
    case 'overpass_mount':
      sfx.playPortal();
      renderer.spawnRing(ev.x, ev.y, 38, '#fbbf24', 3.5, 0.4);
      break;
    case 'cue_brake_stop':
      sfx.playRail(true);
      renderer.spawnRing(ev.x, ev.y, 44, '#fb923c', 4, 0.45);
      renderer.spawnSparks(ev.x, ev.y, '#fed7aa', 18);
      renderer.spawnFloatText(ev.x, ev.y - 16, '急刹!', '#fb923c');
      break;
    case 'twin_spawn':
      sfx.playPortal();
      renderer.addShake(8);
      renderer.spawnRing(ev.x, ev.y, 68, '#22d3ee', 4.5, 0.6);
      renderer.spawnSparks(ev.x, ev.y, '#67e8f9', 22);
      renderer.spawnFloatText(ev.x, ev.y - 18, '影分身×2!', '#67e8f9');
      break;
    case 'phantom_vanish':
      renderer.spawnRing(ev.x, ev.y, 34, '#22d3ee', 3, 0.35);
      renderer.spawnSparks(ev.x, ev.y, '#67e8f9', 10);
      break;
    case 'magnet_pulse':
      sfx.playPortal();
      renderer.addShake(7);
      renderer.spawnRing(ev.x, ev.y, ev.r || 220, '#f472b6', 5, 0.72);
      renderer.spawnSparks(ev.x, ev.y, '#fbcfe8', 22);
      break;
    case 'bumper_hit':
      sfx.playCoin();
      renderer.addShake(5);
      renderer.spawnRing(ev.x, ev.y, 48, '#e879f9', 4, 0.4);
      renderer.spawnSparks(ev.x, ev.y, '#fde047', 12);
      break;
    case 'gravity_burst':
      sfx.playExplosion();
      renderer.addShake(16);
      renderer.spawnRing(ev.x, ev.y, (ev.r || 240) * 1.05, '#f0abfc', 7, 0.75);
      renderer.spawnSparks(ev.x, ev.y, '#e879f9', 36);
      renderer.spawnFloatText(ev.x, ev.y - 20, '星爆!', '#f5d0fe');
      break;
    case 'vfx_ice':
      sfx.playSnowball();
      renderer.spawnRing(CONST.TABLE_CX, CONST.TABLE_CY, 380, '#7dd3fc', 5, 0.7);
      break;
    case 'vfx_wind_gust':
      sfx.playSnowball();
      renderer.spawnRing(ev.x, ev.y, ev.r || 125, '#bae6fd', 4.5, 0.55);
      renderer.spawnSparks(ev.x, ev.y, '#e0f2fe', 16);
      break;
    case 'vfx_pickpocket':
      sfx.playCoin();
      renderer.addShake(6);
      break;
    case 'vfx_sweep':
      sfx.playPortal();
      renderer.addShake(10);
      renderer.spawnRing(CONST.TABLE_CX, CONST.TABLE_CY, 420, '#34d399', 6, 0.72);
      break;
    case 'vfx_quake':
      sfx.playExplosion();
      renderer.addShake(15);
      break;
    case 'vfx_gravity_well':
      sfx.playPortal();
      renderer.addShake(8);
      renderer.spawnRing(ev.x, ev.y, ev.r || 260, '#c084fc', 5, 0.7);
      break;
    case 'vfx_snooker':
      sfx.playPortal();
      renderer.addShake(9);
      renderer.spawnRing(CONST.TABLE_CX, CONST.TABLE_CY, 440, '#34d399', 5, 0.75);
      break;
    case 'vfx_tornado':
      sfx.playTornado();
      renderer.addShake(10);
      renderer.spawnRing(ev.x, ev.y, (ev.r || 76) + 28, '#38bdf8', 5, 0.65);
      break;
    case 'tornado_end': {
      const endR = (ev.r || CONST.TORNADO_R) + 42;
      renderer.spawnRing(ev.x, ev.y, endR, '#38bdf8', 5.5, 0.58);
      if (ev.flungCount > 0) {
        renderer.spawnRing(ev.x, ev.y, endR + 36, '#e0f2fe', 3.5, 0.48);
      }
      renderer.spawnSparks(ev.x, ev.y, '#e0f2fe', 28);
      break;
    }
    case 'vfx_cannon':
      sfx.playExplosion();
      renderer.addShake(11);
      renderer.spawnRing(ev.x, ev.y, 62, '#fb923c', 5, 0.55);
      renderer.spawnSparks(ev.x, ev.y, '#fde047', 22);
      break;
    case 'vfx_freeze':
      sfx.playFreeze();
      renderer.spawnRing(ev.x, ev.y, 44, '#7dd3fc', 4, 0.55);
      renderer.spawnSparks(ev.x, ev.y, '#bae6fd', 14);
      break;
    case 'vfx_double_cast':
      sfx.playCoin();
      renderer.addShake(6);
      renderer.spawnRing(CONST.TABLE_CX, CONST.TABLE_CY, 360, '#f472b6', 5, 0.65);
      break;
    case 'vfx_egg_curse':
      sfx.playInflate();
      renderer.addShake(8);
      renderer.spawnRing(CONST.TABLE_CX, CONST.TABLE_CY, 380, '#fef08a', 5, 0.68);
      break;
    case 'vfx_tether':
      sfx.playPortal();
      if (ev.x1 != null && ev.x2 != null) {
        renderer.spawnBeam(ev.x1, ev.y1, ev.x2, ev.y2, '#f472b6', 0.85);
      }
      break;
    case 'tether_snap':
      sfx.playShatter();
      if (ev.x1 != null && ev.x2 != null) {
        renderer.spawnSparks((ev.x1 + ev.x2) * 0.5, (ev.y1 + ev.y2) * 0.5, '#f472b6', 16);
      }
      break;
    case 'keg_explode':
      sfx.playExplosion();
      renderer.addShake(ev.shake || 13);
      renderer.spawnRing(ev.x, ev.y, ev.r || CONST.KEG_BLAST_R, '#ef4444', 7, 0.72);
      renderer.spawnSparks(ev.x, ev.y, '#fb923c', 32);
      renderer.spawnFloatText(ev.x, ev.y - 18, ev.chain ? '💥连环爆!' : '🧨引爆!', '#fef08a');
      break;
    case 'gatling_fire':
      sfx.playGatling();
      renderer.spawnSparks(ev.x, ev.y, '#fde047', 6);
      break;
    case 'vfx_meteor_start':
      sfx.playExplosion();
      renderer.addShake(10);
      break;
    case 'meteor_impact':
      sfx.playMeteor();
      renderer.addShake(ev.shake || 14);
      renderer.spawnRing(ev.x, ev.y, ev.r || CONST.METEOR_BLAST_R, '#f97316', 7, 0.78);
      renderer.spawnSparks(ev.x, ev.y, '#fef08a', 34);
      renderer.spawnFloatText(ev.x, ev.y - 20, ev.craterSpawned ? '☄️砸出球坑!' : '☄️轰击!', '#fde047');
      break;
    case 'cue_placed':
      renderer.spawnRing(ev.x, ev.y, 36, '#34d399', 3);
      break;
    case 'sfx':
      sfx.playByName(ev.name);
      break;
  }
}

const DEFERRED_CARD_VFX = new Set([
  'vfx_star_laser', 'vfx_paint_bomb', 'vfx_mole', 'vfx_overpass',
  'vfx_portal_link', 'vfx_black_hole', 'vfx_shake', 'vfx_ring', 'ball_spawned', 'sfx',
  'vfx_ice', 'vfx_wind_gust', 'vfx_pickpocket', 'vfx_sweep', 'vfx_quake', 'vfx_gravity_well',
  'vfx_snooker', 'vfx_tornado', 'vfx_cannon', 'vfx_freeze',
  'vfx_double_cast', 'vfx_egg_curse', 'vfx_tether', 'vfx_meteor_start',
]);

function processEventBatch(events) {
  const splashAnchorEv = events.find(e => e.type === 'card_played' || e.type === 'lottery_step');
  const deferredForCard = splashAnchorEv ? events.filter(e => DEFERRED_CARD_VFX.has(e.type)) : [];

  for (const ev of events) {
    if (splashAnchorEv && DEFERRED_CARD_VFX.has(ev.type)) continue; // Fired cleanly inside card splash onEnd!

    if (ev.type === 'card_played') {
      presentationQueue.enqueue({
        badge: ev.isSecret ? '暗谋部署' : ev.cardId === 'chaos_lottery' ? '🎰 10费终极狂欢' : '技能发动',
        title: ev.title,
        subtitle: ev.subtitle,
        color: ev.color,
        kind: ev.isSecret ? 'secret' : ev.cardId === 'chaos_lottery' ? 'gold' : 'card',
        duration: ev.cardId === 'chaos_lottery' ? HITSTOP_DURATIONS.chaos_lottery : HITSTOP_DURATIONS.card_played,
        freezeSim: true,
        onStart: () => sfx.playCard(),
        onEnd: () => {
          for (const vfxEv of deferredForCard) runVisualEventNow(vfxEv);
        },
      });
    } else if (ev.type === 'lottery_step') {
      presentationQueue.enqueue({
        badge: `🎰 大乐透开奖 · 第 ${ev.index}/${ev.total} 张`,
        title: ev.title,
        subtitle: ev.subtitle,
        color: ev.color || '#fbbf24',
        kind: ev.isSecret ? 'secret' : 'gold',
        duration: HITSTOP_DURATIONS.lottery_step,
        freezeSim: true,
        onStart: () => sfx.playCard(),
        onEnd: () => {
          for (const vfxEv of deferredForCard) runVisualEventNow(vfxEv);
        },
      });
    } else if (ev.type === 'secret_triggered') {
      presentationQueue.enqueue({
        badge: '⚡ 暗谋触发！',
        title: ev.title,
        subtitle: ev.subtitle,
        color: ev.color || '#fb7185',
        kind: 'secret',
        duration: HITSTOP_DURATIONS.secret_triggered,
        freezeSim: true,
        onStart: () => sfx.playTrap(),
        onEnd: () => {
          if (ev.shake) renderer.addShake(ev.shake);
          if (ev.beam) renderer.spawnBeam(ev.beam.x1, ev.beam.y1, ev.beam.x2, ev.beam.y2, '#f43f5e', 0.95);
          if (ev.x != null) {
            renderer.spawnSparks(ev.x, ev.y, '#fbbf24', 26);
            renderer.spawnRing(ev.x, ev.y, 76, '#fb7185', 5, 0.7);
          }
        },
      });
    } else if (ev.type === 'eight_shield_bounce') {
      presentationQueue.enqueue({
        badge: '🛡️ 黑 8 护盾触发',
        title: '黑 8 尚未解封 · 弹回桌心！',
        subtitle: '不直接判负 · 记犯规（换手送自由球）',
        color: '#fbbf24',
        kind: 'shield',
        duration: HITSTOP_DURATIONS.eight_shield_bounce,
        freezeSim: true,
        onStart: () => sfx.playShieldBounce(),
        onEnd: () => {
          renderer.addShake(11);
          renderer.spawnBeam(ev.fromX, ev.fromY, ev.toX, ev.toY, '#fde047', 0.85);
          renderer.spawnRing(ev.toX, ev.toY, 68, '#fbbf24', 5, 0.75);
        },
      });
    } else if (ev.type === 'gold_ball_pocketed') {
      presentationQueue.enqueue({
        badge: '🌕 财神大奖',
        title: ev.title,
        subtitle: ev.subtitle,
        color: '#fbbf24',
        kind: 'gold',
        duration: HITSTOP_DURATIONS.gold_ball_pocketed,
        freezeSim: true,
        onStart: () => sfx.playCoin(),
        onEnd: () => {
          renderer.addShake(9);
          renderer.spawnRing(ev.x, ev.y, 82, '#fbbf24', 5, 0.72);
          renderer.spawnSparks(ev.x, ev.y, '#fde047', 28);
        },
      });
    } else if (ev.type === 'faction_assigned') {
      presentationQueue.enqueue({
        badge: '🎯 花色已定',
        title: ev.title,
        subtitle: ev.subtitle,
        color: '#34d399',
        kind: 'gold',
        duration: 1.35,
        onStart: () => sfx.playCoin(),
      });
    } else if (ev.type === 'banner') {
      presentationQueue.enqueue({
        badge: '战局提示',
        title: ev.text,
        color: ev.color || '#fbbf24',
        duration: 1.15,
        onStart: () => { if (ev.sfx) sfx.playByName(ev.sfx); },
      });
    } else if (ev.type === 'game_over') {
      const st = latestView;
      const mySide = currentMode === 'online' ? (onlineSession?.side || 'p1') : 'p1';
      const win = currentMode === 'pvp' || ev.winner === mySide;
      sfx.playEnd(win);
      const titleEl = document.getElementById('gameOverTitle');
      if (currentMode === 'pve') {
        titleEl.textContent = ev.winner === 'p1' ? '🎉 胜利！疯癫中八台球之王！' : '💀 败北！AI 赢下了这局';
        titleEl.style.color = ev.winner === 'p1' ? '#34d399' : '#fb7185';
      } else if (currentMode === 'online') {
        const winnerName = st ? sideLabel(st, ev.winner) : ev.winner.toUpperCase();
        titleEl.textContent = ev.winner === mySide
          ? '🎉 胜利！拿下好友对决！'
          : `💀 败北！${winnerName} 赢下了这局`;
        titleEl.style.color = ev.winner === mySide ? '#34d399' : '#fb7185';
      } else {
        titleEl.textContent = `🏆 ${st ? sideLabel(st, ev.winner) : ev.winner} 获胜！`;
        titleEl.style.color = ev.winner === 'p1' ? '#38bdf8' : '#fb7185';
      }
      document.getElementById('gameOverReason').textContent = ev.reason;
      updateGameOverModalForOnline();
      openModal('gameOverModal');
    } else {
      runVisualEventNow(ev);
    }
  }
}

// =========================================================================
// ONLINE MODAL & REMATCH UI
// =========================================================================
function renderOnlineModal() {
  const entryEl = document.getElementById('onlineEntryView');
  const waitingEl = document.getElementById('onlineWaitingView');

  if (!onlineRoomInfo || !onlineSession) {
    entryEl.style.display = '';
    waitingEl.style.display = 'none';
    return;
  }

  entryEl.style.display = 'none';
  waitingEl.style.display = '';
  document.getElementById('waitingRoomCode').textContent = onlineRoomInfo.code;

  for (const side of ['p1', 'p2']) {
    const p = onlineRoomInfo.players[side];
    const isMe = onlineSession.side === side;
    const card = document.getElementById(side === 'p1' ? 'seatCardP1' : 'seatCardP2');
    const nameEl = document.getElementById(side === 'p1' ? 'seatNameP1' : 'seatNameP2');
    const statusEl = document.getElementById(side === 'p1' ? 'seatStatusP1' : 'seatStatusP2');

    card.classList.toggle('me', isMe);
    card.classList.toggle('ready', !!(p && p.ready));

    if (!p) {
      nameEl.textContent = side === 'p1' ? '等待房主…' : '等待好友加入…';
      statusEl.textContent = '空位';
    } else {
      const dot = p.connected ? '🟢' : '🔴';
      nameEl.textContent = `${dot} ${p.nickname}${isMe ? ' (我)' : ''}`;
      if (!p.connected) statusEl.textContent = '断线重连中…';
      else statusEl.textContent = p.ready ? '✅ 已准备' : '未准备';
    }
  }

  const me = onlineRoomInfo.players[onlineSession.side];
  const readyBtn = document.getElementById('readyToggleBtn');
  if (me && me.ready) {
    readyBtn.textContent = '⏸ 取消准备';
    readyBtn.classList.remove('pulse-ready');
  } else {
    readyBtn.textContent = '✅ 点击准备';
    readyBtn.classList.add('pulse-ready');
  }
}

function updateGameOverModalForOnline() {
  const hintEl = document.getElementById('gameOverRematchHint');
  const btn = document.getElementById('gameOverRestartBtn');

  if (currentMode !== 'online' || !onlineRoomInfo || !onlineSession) {
    hintEl.style.display = 'none';
    btn.disabled = false;
    btn.textContent = '🔄 再来一局';
    return;
  }

  const mySide = onlineSession.side;
  const oppSide = getOpponent(mySide);
  const me = onlineRoomInfo.players[mySide];
  const opp = onlineRoomInfo.players[oppSide];

  if (!opp || !opp.connected) {
    hintEl.style.display = 'block';
    hintEl.textContent = '对手已离开或断线，无法发起再来一局';
    btn.disabled = true;
    btn.textContent = '对手已离线';
    return;
  }

  if (me?.rematchRequested && !opp.rematchRequested) {
    hintEl.style.display = 'block';
    hintEl.textContent = '⏳ 已发送再来一局邀请，等待对手确认 (1/2)…';
    btn.disabled = true;
    btn.textContent = '等待对方确认…';
  } else if (!me?.rematchRequested && opp.rematchRequested) {
    hintEl.style.display = 'block';
    hintEl.textContent = `🔥 ${opp.nickname} 邀请再来一局！（下局将交替先手开球）`;
    btn.disabled = false;
    btn.textContent = '✅ 接受再来一局';
  } else {
    hintEl.style.display = 'none';
    btn.disabled = false;
    btn.textContent = '🔄 再来一局（交替开球）';
  }
}

// =========================================================================
// UI RENDERING (100% DRIVEN BY REDACTED latestView — ZERO latestRaw!)
// =========================================================================
function setFactionPlate(badgeId, tagId, whoText, faction, isTurn) {
  const plate = document.getElementById(badgeId);
  const tag = document.getElementById(tagId);
  plate.querySelector('.faction-who').textContent = whoText;
  plate.classList.toggle('active-turn', isTurn);

  tag.classList.remove('solid-tag', 'stripe-tag');
  if (faction === 'solid') {
    tag.textContent = '● 纯色 (1-7)';
    tag.classList.add('solid-tag');
  } else if (faction === 'stripe') {
    tag.textContent = '◐ 花色 (9-15)';
    tag.classList.add('stripe-tag');
  } else {
    tag.textContent = '○ 未定花色';
  }
}

function updateUI() {
  const st = latestView;
  if (!st) return;

  const isOnline = currentMode === 'online';
  const mySide = st.localSide || 'p1';
  const p1 = st.sides.p1;
  const p2 = st.sides.p2;

  document.getElementById('peekAiBtn').style.display = st.mode === 'pve' ? 'inline-flex' : 'none';
  document.getElementById('emoteWrap').style.display = isOnline ? 'inline-flex' : 'none';
  const roomChip = document.getElementById('roomCodeChip');
  if (isOnline && onlineRoomInfo) {
    roomChip.style.display = 'inline-flex';
    roomChip.textContent = `🌐 ${onlineRoomInfo.code}`;
  } else {
    roomChip.style.display = 'none';
  }

  const restartBtn = document.getElementById('restartBtn');
  restartBtn.textContent = isOnline ? '🏳️' : '🔄';
  restartBtn.title = isOnline ? '主动认输' : '重开本局';

  if (isOnline) {
    const p1Seat = onlineRoomInfo?.players?.p1;
    const p2Seat = onlineRoomInfo?.players?.p2;
    const p1Dot = p1Seat ? (p1Seat.connected ? '🟢 ' : '🔴 ') : '';
    const p2Dot = p2Seat ? (p2Seat.connected ? '🟢 ' : '🔴 ') : '';
    setFactionPlate(
      'p1Badge', 'p1FactionTag',
      `${p1Dot}${sideLabel(st, 'p1')}${mySide === 'p1' ? ' (我)' : ''}`,
      p1.faction, st.turn === 'p1'
    );
    setFactionPlate(
      'p2Badge', 'p2FactionTag',
      `${p2Dot}${sideLabel(st, 'p2')}${mySide === 'p2' ? ' (我)' : ''}`,
      p2.faction, st.turn === 'p2'
    );
  } else {
    setFactionPlate('p1Badge', 'p1FactionTag', st.mode === 'pve' ? '🎯 玩家' : '🎯 P1', p1.faction, st.turn === 'p1');
    setFactionPlate('p2Badge', 'p2FactionTag', st.mode === 'pve' ? '🤖 AI' : '🔥 P2', p2.faction, st.turn === 'p2');
  }

  const turnBadge = document.getElementById('turnBadge');
  turnBadge.textContent = `${sideLabel(st, st.turn)} 回合`;
  turnBadge.className = `turn-pill ${st.turn}`;

  const shotBadge = document.getElementById('shotBadge');
  if (st.shotsRemaining > 0) {
    const nextNum = st.shotsTakenThisTurn + 1;
    if (nextNum === 1) {
      shotBadge.className = 'shot-pill';
      shotBadge.textContent = '首杆';
    } else if (nextNum === 2) {
      shotBadge.className = 'shot-pill';
      shotBadge.textContent = '第2杆 · 免费连打';
    } else if (nextNum === 3) {
      shotBadge.className = 'shot-pill hot';
      shotBadge.textContent = '🔥 第3杆(+1费)';
    } else {
      shotBadge.className = 'shot-pill overheat';
      shotBadge.textContent = `🔥🔥 第${nextNum}杆(+1费+1牌)`;
    }
  } else {
    shotBadge.className = 'shot-pill spent';
    shotBadge.textContent = `杆权 0 · 已打${st.shotsTakenThisTurn}杆`;
  }

  const opp = getOpponent(st.turn);
  const oppSide = st.sides[opp];
  document.getElementById('revengeBadge').textContent =
    `${sideLabel(st, opp)}复仇 +${oppSide.nextTurnBonusMana}费/+${oppSide.nextTurnBonusDraw}牌`;

  const endBtn = document.getElementById('endTurnBtn');
  const canEnd = activeTransport.isHumanTurn() && canEndTurnNow(st, st.turn);
  endBtn.disabled = !canEnd;
  endBtn.classList.toggle('pulse-ready', canEnd && st.shotsRemaining === 0);

  document.getElementById('p1ManaHud').textContent =
    `${p1.mana} / ${p1.effectiveMaxMana}${p1.turnCardDiscount ? ` (-${p1.turnCardDiscount})` : ''}`;
  document.getElementById('p1ManaPill').classList.toggle('overcharged', p1.mana > p1.effectiveMaxMana);
  document.getElementById('p2ManaHud').textContent =
    `${p2.mana} / ${p2.effectiveMaxMana}${p2.turnCardDiscount ? ` (-${p2.turnCardDiscount})` : ''}`;
  document.getElementById('p2ManaPill').classList.toggle('overcharged', p2.mana > p2.effectiveMaxMana);

  // Sync own mana crystal right next to the hand dock & mobile floating hand pill!
  const mySideData = st.sides[mySide];
  const myManaText = `${mySideData.mana} / ${mySideData.effectiveMaxMana}${mySideData.turnCardDiscount ? ` (-${mySideData.turnCardDiscount})` : ''}`;
  const handManaHud = document.getElementById('handManaHud');
  const handManaPill = document.getElementById('handManaPill');
  if (handManaHud) handManaHud.textContent = myManaText;
  if (handManaPill) handManaPill.classList.toggle('overcharged', mySideData.mana > mySideData.effectiveMaxMana);

  const mobileHandLabel = document.getElementById('mobileHandToggleLabel');
  const mobileHandMana = document.getElementById('mobileHandManaBadge');
  const mobileHandToggle = document.getElementById('mobileHandToggle');
  const myBonusList = Array.isArray(mySideData.freeBonusCards) ? mySideData.freeBonusCards : [];
  const myBonusCount = mySideData.freeBonusCount || myBonusList.length || 0;
  if (mobileHandLabel) {
    mobileHandLabel.textContent = `🃏 手牌 (${mySideData.handCount}${myBonusCount > 0 ? `+${myBonusCount}赠` : ''})`;
  }
  if (mobileHandMana) mobileHandMana.textContent = `💎 ${myManaText}`;
  if (mobileHandToggle) {
    const handPlayable = activeTransport.isHumanTurn() && Array.isArray(mySideData.hand)
      ? mySideData.hand.filter(cid => !getCardPlayBlockReason(st, mySide, cid)).length
      : 0;
    const bonusPlayable = activeTransport.isHumanTurn()
      ? myBonusList.filter(cid => !getCardPlayBlockReason(st, mySide, cid, { isBonus: true })).length
      : 0;
    const playableCount = handPlayable + bonusPlayable;
    mobileHandToggle.classList.toggle('has-playable', playableCount > 0 && st.phase !== 'simulating' && st.phase !== 'gameover');
    mobileHandToggle.classList.toggle('overcharged', mySideData.mana > mySideData.effectiveMaxMana);
  }

  document.getElementById('p1DeckHud').textContent = isOnline ? `手牌${p1.handCount} · 库${p1.deckCount}` : `牌库 ${p1.deckCount}`;
  document.getElementById('p2DeckHud').textContent = isOnline ? `手牌${p2.handCount} · 库${p2.deckCount}` : `手牌 ${p2.handCount}`;

  document.getElementById('handTitleText').textContent =
    `🃏 ${sideLabel(st, mySide)} 手牌 (${st.sides[mySide].handCount}/${CONST.HAND_LIMIT}${myBonusCount > 0 ? ` + ${myBonusCount} 张0费赠品` : ''}) · ${isMobileCompactLayout() ? '点卡看详情再打出' : '悬停查看详细说明'}`;
  document.getElementById('roundCountText').textContent =
    `第 ${st.roundNumber} 轮 · 场上 ${getActiveBallCount(st)}/${CONST.MAX_ON_TABLE_BALLS} 球`;

  const useQQGhostCursor =
    !isTouchControlActive() &&
    activeTransport.isHumanTurn() && st.phase === 'aiming' && canShootNow(st) && !targeting && !st.privacyCurtain;
  canvas.classList.toggle('show-cursor', !useQQGhostCursor);

  // Auto-center virtual aim cursor on each new human turn/shot or free-ball placement in touch mode!
  const aimKey = `${st.turn}|${st.phase}|${st.shotsTakenThisTurn}|${(st.pendingPhantomCues || []).length}|${st.placedCueThisTurn ? 1 : 0}`;
  if (aimKey !== lastAimResetKey) {
    lastAimResetKey = aimKey;
    if (activeTransport.isHumanTurn() && !st.privacyCurtain && isTouchControlActive()) {
      if (st.phase === 'aiming' && canShootNow(st) && !targeting) {
        qqControls.resetCursorToCenter(getActiveShooterBall(st));
      } else if (st.phase === 'placing' && !targeting) {
        initVirtualCursorForPlacing(st);
      }
    }
  }

  renderMiniBalls('p1BallsHud', 'p1');
  renderMiniBalls('p2BallsHud', 'p2');
  renderTrapSlots('p1');
  renderTrapSlots('p2');
  renderMobileTrapOverview();
  renderBanner();
  renderHand(mySide);
  renderLogs();
  syncMobileActionPad();
  syncRotateOverlay();
}

function renderMiniBalls(elId, side) {
  const st = latestView;
  const el = document.getElementById(elId);
  const fac = st.sides[side].faction;
  if (!fac) {
    el.innerHTML = '';
    return;
  }
  const remCount = getRemainingOwnCount(st, side);
  const balls = st.balls.filter(b => b.type === 'object' && b.faction === fac);
  balls.sort((a, b) => (a.pocketed === b.pocketed ? a.id - b.id : a.pocketed ? 1 : -1));
  const displayBalls = balls.slice(0, 7);
  let html = '';
  for (const b of displayBalls) {
    const label = b.isExtra ? '★' : String(b.num);
    const extraCls = b.isExtra ? 'extra-ball' : '';
    if (b.style === 'stripe') {
      html += `<span class="mini-ball stripe ${extraCls} ${b.pocketed ? 'pocketed' : ''}" style="--stripe-color:${b.color}"><span>${label}</span></span>`;
    } else {
      html += `<span class="mini-ball ${extraCls} ${b.pocketed ? 'pocketed' : ''}" style="background:${b.color}">${label}</span>`;
    }
  }
  if (remCount === 0) {
    html += `<span class="mini-ball eight-ready" title="黑 8 赛点！">8</span>`;
  } else {
    html += `<span class="mini-count-tag">剩${remCount}</span>`;
  }
  el.innerHTML = html;
}

function renderTrapSlots(side) {
  const st = latestView;
  const traps = st.sides[side].traps;
  document.getElementById(`${side}TrapTitle`).textContent = `${sideLabel(st, side)}暗谋 ${traps.length}/${CONST.MAX_SECRETS}`;
  for (let i = 0; i < CONST.MAX_SECRETS; i++) {
    const el = document.getElementById(`${side}Trap${i}`);
    const trap = traps[i];
    if (!trap) {
      el.className = 'trap-slot';
      el.innerHTML = '空';
    } else {
      el.className = `trap-slot filled ${side === 'p1' ? 'p1-trap' : ''}`;
      if (trap.revealed && trap.id && CARD_MAP[trap.id]) {
        const def = CARD_MAP[trap.id];
        el.innerHTML = `<div class="trap-icon">${def.icon}</div><div class="trap-name">${def.name}</div>`;
      } else {
        el.innerHTML = `<div class="trap-icon">❓</div><div class="trap-name">未知暗谋</div>`;
      }
    }
  }
}

function renderMobileTrapOverview() {
  const st = latestView;
  if (!st) return;
  const btn = document.getElementById('mobileTrapBtn');
  const body = document.getElementById('mobileTrapBody');
  const p1Traps = st.sides.p1.traps || [];
  const p2Traps = st.sides.p2.traps || [];
  if (btn) {
    btn.textContent = `🕵️ ${p1Traps.length}/${p2Traps.length}`;
    btn.classList.toggle('active', p1Traps.length + p2Traps.length > 0);
  }
  if (!body) return;
  const renderCol = (side, traps) => {
    const items = traps.length === 0
      ? `<div class="mt-empty">暂无暗谋</div>`
      : traps.map((t) => {
          if (t.revealed && t.id && CARD_MAP[t.id]) {
            const def = CARD_MAP[t.id];
            return `<div class="mt-item ${side === 'p1' ? 'p1' : 'p2'}"><span>${def.icon} ${def.name}</span><small>${def.shortDesc}</small></div>`;
          }
          return `<div class="mt-item ${side === 'p1' ? 'p1' : 'p2'}"><span>❓ 未知暗谋</span><small>触发条件保密</small></div>`;
        }).join('');
    return `<div class="mt-col"><div class="mt-col-title">${sideLabel(st, side)} (${traps.length}/${CONST.MAX_SECRETS})</div>${items}</div>`;
  };
  body.innerHTML = renderCol('p1', p1Traps) + renderCol('p2', p2Traps);
}

function renderMobileCardInspector() {
  const inspector = document.getElementById('mobileCardInspector');
  if (!inspector) return;
  const st = latestView;
  if (!isMobileCompactLayout() || !mobileHandOpen || inspectedHandIndex == null || !st || st.privacyCurtain) {
    inspector.classList.remove('open');
    return;
  }
  const viewSide = st.localSide || 'p1';
  const hand = st.sides[viewSide]?.hand;
  const bonusCards = Array.isArray(st.sides[viewSide]?.freeBonusCards) ? st.sides[viewSide].freeBonusCards : [];
  const totalCards = (hand ? hand.length : 0) + bonusCards.length;
  if (!hand || inspectedHandIndex >= totalCards) {
    inspectedHandIndex = null;
    inspector.classList.remove('open');
    return;
  }
  const isBonus = inspectedHandIndex >= hand.length;
  const cid = isBonus ? bonusCards[inspectedHandIndex - hand.length] : hand[inspectedHandIndex];
  const def = CARD_MAP[cid];
  const effCost = getEffectiveCardCost(st, viewSide, def, isBonus);
  const blockReason = !activeTransport.isHumanTurn()
    ? '等待己方回合'
    : getCardPlayBlockReason(st, viewSide, cid, { isBonus });
  const oppLastId = cid === 'copy_homework' ? st.sides[getOpponent(viewSide)]?.prevTurnLastCard : null;
  const copiedDef = oppLastId && CARD_MAP[oppLastId] ? CARD_MAP[oppLastId] : null;
  const effectiveDef = copiedDef || def;

  document.getElementById('mciTitle').innerHTML =
    `<span class="mci-cost">${effCost}💎</span> ${isBonus ? '🪞' : ''}${def.icon} ${def.name} ${isBonus ? '<span class="card-bonus-tag">0费赠</span>' : `<span class="card-cat cat-${def.category}">${def.catLabel}</span>`}`;
  document.getElementById('mciDesc').textContent =
    `${isBonus ? '【买一送一 0 费临时复制品 · 本回合结束消失】' : ''}${copiedDef ? `${def.fullDesc} ｜ 当前可抄：【${copiedDef.name}】${copiedDef.fullDesc}` : def.fullDesc}`;

  const playBtn = document.getElementById('mciPlayBtn');
  const reasonEl = document.getElementById('mciReason');
  if (blockReason) {
    playBtn.style.display = 'none';
    reasonEl.style.display = 'inline-flex';
    reasonEl.textContent = blockReason;
  } else {
    reasonEl.style.display = 'none';
    playBtn.style.display = 'inline-flex';
    playBtn.textContent = effectiveDef.target === 'none' ? '⚡ 立即打出' : '🎯 选目标释放';
  }
  inspector.classList.add('open');
}

function renderBanner() {
  const st = latestView;
  const banner = document.getElementById('promptBanner');
  const textEl = document.getElementById('promptText');
  const modsEl = document.getElementById('activeModsStrip');
  const actEl = document.getElementById('bannerActions');

  banner.className = `context-strip ${st.turn === 'p2' ? 'p2-banner' : ''}`;
  actEl.innerHTML = '';

  const chips = [];
  if (isFrenzyRound(st)) {
    chips.push(`<span class="mod-chip gold">🔥 狂热时刻(R${st.roundNumber}·+2费/抽2)</span>`);
  }
  if (st.doubleCastActive) {
    chips.push(`<span class="mod-chip cue">🪞 买一送一·下张送0费</span>`);
  }
  if (st.activeCueCard) {
    const def = CARD_MAP[st.activeCueCard];
    chips.push(`<span class="mod-chip cue">${def.icon} ${def.name}</span>`);
  }
  if (st.blackHolePartyTurn) chips.push(`<span class="mod-chip table">🌀 黑洞狂欢</span>`);
  if ((st.iceTableTurnsLeft || 0) > 0 || st.iceTableTurn) {
    chips.push(`<span class="mod-chip table">❄️ 冰雪(${st.iceTableTurnsLeft || 1}回合)</span>`);
  }
  if (st.superBounceTurn) chips.push(`<span class="mod-chip gold">🏀 弹力球狂欢</span>`);
  if (st.shrink) chips.push(`<span class="mod-chip table">📐 缩地(${st.shrink.roundsLeft}轮)</span>`);
  if (st.snookerTable) chips.push(`<span class="mod-chip table">🏟️ 丁俊晖主场(${st.snookerTable.roundsLeft}轮)</span>`);
  if (st.timidEight) chips.push(`<span class="mod-chip gold">😱 胆小黑8(${st.timidEight.roundsLeft}轮)</span>`);
  if (st.bloatDebuff) chips.push(`<span class="mod-chip curse">🎈 ${sideLabel(st, st.bloatDebuff.targetSide)}良子大胃袋</span>`);
  if (st.eggDebuff && st.eggDebuff.turnsLeft > 0) {
    chips.push(`<span class="mod-chip curse">🥚 ${sideLabel(st, st.eggDebuff.targetSide)}变鸡蛋(${st.eggDebuff.turnsLeft}回合)</span>`);
  }
  if (st.tethers && st.tethers.length > 0) chips.push(`<span class="mod-chip table">⛓️ 锁链×${st.tethers.length}</span>`);
  if (st.powderKegs && st.powderKegs.length > 0) chips.push(`<span class="mod-chip curse">🧨 火药桶×${st.powderKegs.length}</span>`);
  if (st.frozenBalls && st.frozenBalls.length > 0) chips.push(`<span class="mod-chip table">🧊 定身×${st.frozenBalls.length}</span>`);
  if (st.pendingPhantomCues && st.pendingPhantomCues.length > 0) {
    chips.push(`<span class="mod-chip cue">👥 幻影白送杆×${st.pendingPhantomCues.length}</span>`);
  }
  if (st.blindBox) chips.push(`<span class="mod-chip blind">🎁 盲盒(${st.blindBox.turnsLeft}回合)</span>`);
  if (st.callPocketBet && !st.callPocketBet.resolved) chips.push(`<span class="mod-chip gold">🎯 押${st.callPocketBet.pocketName}</span>`);
  const unpaidLoan = st.loanSharkDebts.filter(d => !d.cleared).length;
  if (unpaidLoan > 0) chips.push(`<span class="mod-chip curse">💸 欠高利贷×${unpaidLoan}</span>`);
  modsEl.innerHTML = chips.join('');

  // Online opponent disconnect grace notice (never steals control with AI!)
  if (currentMode === 'online' && onlineRoomInfo && onlineSession && st.phase !== 'gameover') {
    const oppSide = getOpponent(onlineSession.side);
    const peerSeat = onlineRoomInfo.players[oppSide];
    if (peerSeat && !peerSeat.connected) {
      banner.classList.add('targeting');
      const secLeft = peerSeat.graceRemainingSec ?? onlineRoomInfo.disconnectGraceSec;
      textEl.textContent = `⚠️ 对手（${peerSeat.nickname}）暂时断线，正在等待重连（剩余 ${secLeft} 秒，超时自动判负）…`;
      if (peerSeat.canClaimDisconnectWin) {
        actEl.innerHTML = `<button class="pill-btn danger-btn" id="claimDisconnectWinBtn">🏆 判定对手逃跑获胜</button>`;
        document.getElementById('claimDisconnectWinBtn').onclick = () => wsTransport.claimDisconnectWin();
      }
      return;
    }
  }

  if (st.phase === 'gameover') {
    textEl.textContent = `🏆 对局结束：${st.winReason}`;
    return;
  }
  if (!activeTransport.isHumanTurn()) {
    if (currentMode === 'online') {
      const oppName = sideLabel(st, st.turn);
      textEl.textContent = st.phase === 'simulating'
        ? `🎱 ${oppName} 物理碰撞结算中…`
        : `⏳ 等待 ${oppName} 思考出牌或瞄准出杆…`;
    } else {
      textEl.textContent = st.phase === 'simulating' ? '🤖 AI 物理结算中…' : '🤖 AI 正在思考并逐张出牌…';
    }
    return;
  }
  if (st.phase === 'simulating') {
    const simLabels = {
      snowball: '☃️ 暴走雪球冲撞中…',
      snowball_trio: '☃️ 雪崩三连：3 颗雪球齐发清场中…',
      wind_gust: '💨 仙气吹动中…',
      table_quake: '🌋 掀桌大地震倾斜滚冲中…',
      gravity_well: '🌌 地爆天星引力聚球中…',
      tornado_sweep: '🌪️ 龙卷风过境卷飞群球中…',
      cannon: '💣 台球加农炮高速轰射中…',
      meteor_shower: '☄️ 灭世陨石雨连环轰炸中…',
      lottery: st.lotteryQueue ? `🎰 疯癫大乐透开奖中（第 ${st.lotteryQueue.stepIndex || 1}/5 张）…` : '🎰 疯癫大乐透逐张开奖中…',
    };
    textEl.textContent = simLabels[st.simMode] || '🎱 物理碰撞结算中…';
    return;
  }

  if (targeting) {
    banner.classList.add('targeting');
    const cid = targeting.effectiveCardId || targeting.cardId;
    const opp = getOpponent(st.turn);
    const maxFreeze = cid === 'freeze_balls'
      ? Math.min(CONST.FREEZE_MAX_TARGETS, Math.max(0, getRemainingOwnBalls(st, opp).filter(b => !b.frozen && !isFrozenBall(st, b)).length - 1))
      : 0;
    const selFreezeCount = (targeting.selectedBallIds || []).length;
    const maxKegs = cid === 'powder_keg'
      ? Math.min(CONST.KEG_MAX_TARGETS, st.balls.filter(b => !b.pocketed && b.type === 'object' && !b.powderKeg && !isPowderKegBall(st, b)).length)
      : 0;
    const hints = {
      overpass: targeting.step === 1 ? '🛣️ 第 1 步：点击空位放高架入口（耐久3球）' : '🛣️ 第 2 步：点击任意球袋或地洞作为出口',
      portal_pockets: targeting.step === 1 ? '🚪 第 1 步：点击第 1 个球袋' : '🚪 第 2 步：点击另 1 个不同球袋',
      pinball_bumpers: targeting.step === 1
        ? '🟣 第 1 步：避开红色袋口禁区，点击立起第 1 根弹珠柱'
        : '🟣 第 2 步：避开红色袋口禁区，点击立起第 2 根弹珠柱',
      snowball: '☃️ 点击方向放出暴走雪球',
      snowball_trio: '☃️ 点击中心方向，扇形齐发 3 颗暴走雪球！',
      paint_bomb: '🎨 点击台面将圈内己方彩球永久刷漆变敌球',
      star_laser: '⚡ 从白球瞄准方向（自动显示库边折线反弹），左键发射！',
      call_pocket: '🎯 点击 1 个球袋押注：下杆进己球 +4💎+2🃏',
      gold_ball: '🌕 避开红色禁袋圈与白球圈，点击空位召唤财神金球',
      wind_gust: '💨 点击台面吹出一口气浪，轻推周边群球',
      gravity_well: '🌌 点击台面投放引力核：先吸拢聚球，再轰然炸散',
      table_quake: '🌋 点击方向倾斜震动整张球桌，全场球同步滚冲！',
      tornado_sweep: targeting.step === 1
        ? '🌪️ 第 1 步：点击台面选择龙卷风起点'
        : '🌪️ 第 2 步：点击方向放出大龙卷风（3.6秒卷球+散场甩飞）！',
      ball_cannon: targeting.step === 1
        ? '💣 第 1 步：点击台面任意 1 颗未冻结彩球装填炮弹'
        : '💣 第 2 步：点击发射方向高速轰出（炮弹自身不进袋）！',
      freeze_balls: `🧊 点击敌方彩球切换定身（已选 ${selFreezeCount}/${maxFreeze} 颗，至少留 1 颗给对手）`,
      fate_tether: targeting.step === 1
        ? '⛓️ 第 1 步：点击任意第 1 颗彩球或黑 8'
        : '⛓️ 第 2 步：点击另 1 颗球拴上高弹光链（持续 2 轮）！',
      powder_keg: `🧨 点击普通彩球装上火药桶（已选 ${selFreezeCount}/${maxKegs} 颗，撞击引爆并连爆）`,
      meteor_shower: '☄️ 点击轰炸中心区，连砸 4 颗陨石炸飞群球并砸出熔岩球坑！',
    };
    textEl.textContent = (targeting.cardId === 'copy_homework' ? '📋【抄作业】' : '') + (hints[cid] || '选择目标');
    let actHtml = '';
    if (cid === 'freeze_balls' && selFreezeCount > 0) {
      actHtml += `<button class="pill-btn" id="confirmFreezeBtn">✅ 确认定身 (${selFreezeCount}颗)</button>`;
    } else if (cid === 'powder_keg' && selFreezeCount > 0) {
      actHtml += `<button class="pill-btn" id="confirmKegBtn">🧨 确认装雷 (${selFreezeCount}颗)</button>`;
    }
    actHtml += `<button class="pill-btn danger-btn" id="cancelTargetBtn">✕ 取消</button>`;
    actEl.innerHTML = actHtml;
    const confirmBtn = document.getElementById('confirmFreezeBtn');
    if (confirmBtn) {
      confirmBtn.onclick = () => {
        const { cardIndex, selectedBallIds } = targeting;
        targeting = null;
        activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { ballIds: [...selectedBallIds] } });
        updateUI();
      };
    }
    const confirmKegBtn = document.getElementById('confirmKegBtn');
    if (confirmKegBtn) {
      confirmKegBtn.onclick = () => {
        const { cardIndex, selectedBallIds } = targeting;
        targeting = null;
        activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { ballIds: [...selectedBallIds] } });
        updateUI();
      };
    }
    document.getElementById('cancelTargetBtn').onclick = () => { targeting = null; updateUI(); };
    return;
  }

  if (st.phase === 'placing') {
    banner.classList.add('targeting');
    if (st.kitchenOnlyPlacement) {
      textEl.textContent = isTouchControlActive()
        ? '🎱 开球自由球：拖屏移动白球后点右侧【放白球】'
        : '🎱 开球自由球：点击左侧绿色开球区内任意位置摆放白球（也可直接点右侧确认默认位）';
      actEl.innerHTML = `<button class="pill-btn" id="defaultBreakBtn">✅ 使用默认开球位</button>`;
      document.getElementById('defaultBreakBtn').onclick = () => {
        const b = getPlayBounds(latestView);
        activeTransport.sendCommand({ type: 'place_cue', x: b.left + b.width * 0.25, y: CONST.TABLE_CY });
      };
    } else {
      textEl.textContent = isTouchControlActive()
        ? '🧲 自由球：拖动台面调整白球位置，点右侧【放白球】确认'
        : '🧲 自由球模式：点击台面任意合法空位摆放白球（也可先出牌）。';
    }
    return;
  }

  const open = isOpenTable(st);
  const ownLeft = getRemainingOwnCount(st, st.turn);
  const goalStr = open
    ? (st.totalShots === 0 ? '开球杆（开放台面，不锁花色）' : '开放台面（首个合法进袋球定花色）')
    : ownLeft > 0
      ? `剩余${factionLabel(st.sides[st.turn].faction)} ${ownLeft} 颗 · 黑8护盾保护中`
      : '⚡ 黑 8 绝杀赛点！合法打进即获胜';

  const phantomLeft = (st.pendingPhantomCues && st.pendingPhantomCues.length) || 0;
  textEl.textContent = phantomLeft > 0
    ? `👥 影分身免费追加杆（剩余 ${phantomLeft} 颗）｜ ${isTouchControlActive() ? '拖屏瞄准后点右侧【锁线】' : '左键锁线出杆'}`
    : st.shotsRemaining > 0
      ? `${goalStr} ｜ ${isTouchControlActive() ? '单指拖屏移瞄准点（慢拖微调），点右侧【锁线/出杆】' : '左键锁线启动弧形力度条，再点左键/空格出杆（右键取消）'}`
      : `出杆权已用完（${goalStr}）｜ 可继续出牌，完成后点【结束回合】`;

  if (st.placedCueThisTurn && st.shotsRemaining > 0) {
    actEl.innerHTML = `<button class="pill-btn" id="repositionCueBtn">🧲 重摆白球</button>`;
    document.getElementById('repositionCueBtn').onclick = () => {
      qqControls.unlockAim();
      activeTransport.sendCommand({ type: 'reposition_cue' });
    };
  }
}

function renderHand(viewSide) {
  const st = latestView;
  const container = document.getElementById('handCards');
  container.innerHTML = '';

  if (st.privacyCurtain || !st.sides[viewSide].hand) {
    container.innerHTML = `<div class="hand-hidden-mask">🛡️ 隐私保护遮罩开启中，手牌已隐藏</div>`;
    return;
  }

  const hand = st.sides[viewSide].hand;
  const bonusCards = Array.isArray(st.sides[viewSide].freeBonusCards) ? st.sides[viewSide].freeBonusCards : [];
  const totalSlots = hand.length + bonusCards.length;
  if (inspectedHandIndex != null && inspectedHandIndex >= totalSlots) {
    inspectedHandIndex = null;
  }
  const compactMode = isMobileCompactLayout();

  const renderCardSlot = (cid, idx, isBonus) => {
    const def = CARD_MAP[cid];
    const effCost = getEffectiveCardCost(st, viewSide, def, isBonus);
    const isDiscounted = !isBonus && effCost < def.cost;
    const blockReason = !activeTransport.isHumanTurn()
      ? '等待回合'
      : getCardPlayBlockReason(st, viewSide, cid, { isBonus });
    const isSelected = (targeting && targeting.cardIndex === idx) || (compactMode && inspectedHandIndex === idx);
    const oppLastId = cid === 'copy_homework' ? st.sides[getOpponent(viewSide)]?.prevTurnLastCard : null;
    const copiedDef = oppLastId && CARD_MAP[oppLastId] ? CARD_MAP[oppLastId] : null;
    const shortDisplay = copiedDef ? `抄:${copiedDef.icon}${copiedDef.name}` : def.shortDesc;

    const cardEl = document.createElement('div');
    cardEl.className = `card ${isBonus ? 'bonus-card' : ''} ${blockReason ? 'disabled' : ''} ${isSelected ? 'selected' : ''}`;
    cardEl.innerHTML = `
      <div class="card-top">
        <span class="card-cost ${isBonus ? 'bonus' : isDiscounted ? 'discounted' : effCost === 0 ? 'zero' : ''}">${effCost}</span>
        ${isBonus ? '<span class="card-bonus-tag">🪞0费赠</span>' : `<span class="card-cat cat-${def.category}">${def.catLabel}</span>`}
      </div>
      <div class="card-icon">${def.icon}</div>
      <div class="card-title">${def.name}</div>
      <div class="card-short">${shortDisplay}</div>
      ${blockReason ? `<div class="card-reason">${blockReason}</div>` : ''}
      <div class="card-tooltip"><strong>${isBonus ? '🪞' : ''}${def.icon} ${def.name}（${isBonus ? '0费临时赠品' : `${def.cost}费`}）</strong><br/>${isBonus ? '买一送一赠送 · 本回合结束消失。<br/>' : ''}${def.fullDesc}${copiedDef ? `<br/><br/>当前可抄：<strong>${copiedDef.icon} ${copiedDef.name}</strong> — ${copiedDef.fullDesc}` : ''}</div>
    `;
    if (compactMode) {
      // Mobile drawer: 1st tap inspects full rules (even disabled cards!), 2nd tap or [打出] button plays!
      cardEl.onclick = (e) => {
        e.stopPropagation();
        if (inspectedHandIndex === idx && !blockReason) {
          onHumanCardClick(viewSide, idx);
        } else {
          inspectedHandIndex = idx;
          renderHand(viewSide);
        }
      };
    } else if (!blockReason) {
      cardEl.onclick = () => onHumanCardClick(viewSide, idx);
    }
    container.appendChild(cardEl);
  };

  hand.forEach((cid, idx) => renderCardSlot(cid, idx, false));
  bonusCards.forEach((cid, bIdx) => renderCardSlot(cid, hand.length + bIdx, true));

  renderMobileCardInspector();
}

function renderLogs() {
  const list = document.getElementById('logList');
  if (!list || !latestView) return;
  list.innerHTML = latestView.logs.map(l => `<div class="log-item ${l.cls}">${l.text}</div>`).join('');
}

// =========================================================================
// CANVAS POINTER & TARGETING INTERACTIONS
// =========================================================================
function onHumanCardClick(side, handIndex) {
  sfx.ensure();
  if (!activeTransport.isHumanTurn() || !latestView || presentationQueue.isBusy()) return;
  const hand = latestView.sides[side]?.hand;
  const bonusCards = Array.isArray(latestView.sides[side]?.freeBonusCards) ? latestView.sides[side].freeBonusCards : [];
  if (!hand) return;
  const isBonus = handIndex >= hand.length;
  const cid = isBonus ? bonusCards[handIndex - hand.length] : hand[handIndex];
  if (!cid) return;
  const def = CARD_MAP[cid];
  if (getCardPlayBlockReason(latestView, side, cid, { isBonus })) return;

  if (targeting && targeting.cardIndex === handIndex) {
    targeting = null;
    updateUI();
    return;
  }

  qqControls.unlockAim();
  const effectiveCardId =
    cid === 'copy_homework'
      ? latestView.sides[getOpponent(side)]?.prevTurnLastCard || cid
      : cid;
  const effectiveDef = CARD_MAP[effectiveCardId] || def;

  if (effectiveDef.target === 'none') {
    targeting = null;
    if (mobileHandOpen) setMobileHandOpen(false);
    activeTransport.sendCommand({ type: 'play_card', handIndex, payload: {} });
  } else {
    targeting = {
      side,
      cardIndex: handIndex,
      cardId: cid,
      effectiveCardId,
      step: 1,
      entryPos: null,
      firstPocketUid: null,
      bumperSpots: [],
      cannonBallId: null,
      selectedBallIds: [],
      hoverAngle: 0,
    };
    if (mobileHandOpen) setMobileHandOpen(false);
    if (isTouchControlActive()) {
      initVirtualCursorForTargeting(targeting);
    }
    updateUI();
  }
}

function getCanvasCoords(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (CONST.CANVAS_W / rect.width),
    y: (e.clientY - rect.top) * (CONST.CANVAS_H / rect.height),
  };
}

function findClickedPocket(x, y, touchPad = 0) {
  let best = null;
  let bestD = Infinity;
  for (const p of getAllPockets(latestView)) {
    const d = Math.hypot(x - p.x, y - p.y);
    const hitR = getPocketCaptureRadius(latestView, p) + 22 + touchPad;
    if (d <= hitR && d < bestD) { bestD = d; best = p; }
  }
  return best;
}

function handleTargetingMouseDown(x, y, isTouchTap = false) {
  const tg = targeting;
  const cid = tg.effectiveCardId || tg.cardId;
  const ballTouchPad = isTouchTap ? 16 : 0;
  const pocketTouchPad = isTouchTap ? 16 : 0;

  if (cid === 'star_laser') {
    const cue = getCueBall(latestView);
    if (!cue || cue.pocketed) return;
    const dx = x - cue.x;
    const dy = y - cue.y;
    if (Math.hypot(dx, dy) < 4) return;
    const { cardIndex } = tg;
    targeting = null;
    activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { dirX: dx, dirY: dy } });
    return;
  }

  if (cid === 'gold_ball') {
    const ok = isLegalCircleSpot(latestView, x, y, getEffectiveBaseBallRadius(latestView), {
      minCueDist: CONST.GOLD_BALL_MIN_CUE_DIST,
      minPocketDist: CONST.GOLD_BALL_MIN_POCKET_DIST,
      pocketPadding: 18,
      ballPadding: 5,
    });
    if (!ok) {
      presentationQueue.enqueue({ title: '需避开所有袋口红圈与白球虚线圈！', color: '#fb7185', duration: 1.0 });
      return;
    }
    const { cardIndex } = tg;
    targeting = null;
    activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { x, y } });
  } else if (cid === 'pinball_bumpers') {
    const picked = tg.bumperSpots || [];
    const ok = isLegalCircleSpot(latestView, x, y, CONST.BUMPER_R, {
      minPocketDist: CONST.BUMPER_MIN_POCKET_DIST,
      pocketPadding: 18,
      ballPadding: 12,
      extraCircles: picked.map(sp => ({ x: sp.x, y: sp.y, r: CONST.BUMPER_R })),
    });
    if (!ok) {
      presentationQueue.enqueue({ title: '弹珠柱需避开红色袋口禁区与球体！', color: '#fb7185', duration: 1.0 });
      return;
    }
    picked.push({ x, y });
    tg.bumperSpots = picked;
    if (picked.length < 2) {
      tg.step = 2;
      updateUI();
    } else {
      const { cardIndex } = tg;
      targeting = null;
      activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { spots: picked } });
    }
  } else if (cid === 'overpass') {
    if (tg.step === 1) {
      if (!isLegalCircleSpot(latestView, x, y, CONST.OVERPASS_ENTRY_R, { pocketPadding: 14, ballPadding: 6 })) {
        presentationQueue.enqueue({ title: '高架入口需放在合法空位！', color: '#fb7185', duration: 0.9 });
        return;
      }
      tg.entryPos = { x, y };
      tg.step = 2;
      updateUI();
    } else {
      const p = findClickedPocket(x, y, pocketTouchPad);
      if (!p) return;
      const { cardIndex, entryPos } = tg;
      targeting = null;
      activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { entryX: entryPos.x, entryY: entryPos.y, exitUid: p.uid } });
    }
  } else if (cid === 'portal_pockets') {
    const p = findClickedPocket(x, y, pocketTouchPad);
    if (!p) return;
    if (tg.step === 1) {
      tg.firstPocketUid = p.uid;
      tg.step = 2;
      updateUI();
    } else {
      if (p.uid === tg.firstPocketUid) return;
      const { cardIndex, firstPocketUid } = tg;
      targeting = null;
      activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { uidA: firstPocketUid, uidB: p.uid } });
    }
  } else if (cid === 'call_pocket') {
    const p = findClickedPocket(x, y, pocketTouchPad);
    if (!p) return;
    const { cardIndex } = tg;
    targeting = null;
    activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { pocketUid: p.uid } });
  } else if (cid === 'snowball' || cid === 'snowball_trio') {
    const cue = getCueBall(latestView);
    if (!cue || cue.pocketed) return;
    const dx = x - cue.x;
    const dy = y - cue.y;
    if (Math.hypot(dx, dy) < 5) return;
    const { cardIndex } = tg;
    targeting = null;
    activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { dirX: dx, dirY: dy } });
  } else if (cid === 'tornado_sweep') {
    if (tg.step === 1) {
      tg.entryPos = { x, y };
      tg.step = 2;
      if (isTouchControlActive()) initVirtualCursorForTargeting(tg);
      updateUI();
    } else {
      const dx = x - tg.entryPos.x;
      const dy = y - tg.entryPos.y;
      if (Math.hypot(dx, dy) < 5) return;
      const { cardIndex, entryPos } = tg;
      targeting = null;
      activeTransport.sendCommand({
        type: 'play_card',
        handIndex: cardIndex,
        payload: { x: entryPos.x, y: entryPos.y, dirX: dx, dirY: dy },
      });
    }
  } else if (cid === 'ball_cannon') {
    if (tg.step === 1) {
      let best = null;
      let bestD = Infinity;
      for (const b of latestView.balls) {
        if (b.pocketed || b.type !== 'object' || b.frozen || isFrozenBall(latestView, b)) continue;
        const d = Math.hypot(x - b.x, y - b.y);
        if (d <= b.r + 16 + ballTouchPad && d < bestD) { bestD = d; best = b; }
      }
      if (!best) {
        presentationQueue.enqueue({ title: '请点击 1 颗未冻结的普通彩球！', color: '#fb7185', duration: 0.9 });
        return;
      }
      tg.cannonBallId = best.id;
      tg.step = 2;
      if (isTouchControlActive()) initVirtualCursorForTargeting(tg);
      updateUI();
    } else {
      const cb = latestView.balls.find(b => b.id === tg.cannonBallId && !b.pocketed);
      if (!cb) { targeting = null; updateUI(); return; }
      const dx = x - cb.x;
      const dy = y - cb.y;
      if (Math.hypot(dx, dy) < 5) return;
      const { cardIndex, cannonBallId } = tg;
      targeting = null;
      activeTransport.sendCommand({
        type: 'play_card',
        handIndex: cardIndex,
        payload: { ballId: cannonBallId, dirX: dx, dirY: dy },
      });
    }
  } else if (cid === 'freeze_balls') {
    const opp = getOpponent(latestView.turn);
    const oppUnfrozen = getRemainingOwnBalls(latestView, opp).filter(b => !b.frozen && !isFrozenBall(latestView, b));
    const maxFreeze = Math.min(CONST.FREEZE_MAX_TARGETS, Math.max(0, oppUnfrozen.length - 1));
    let best = null;
    let bestD = Infinity;
    for (const b of oppUnfrozen) {
      const d = Math.hypot(x - b.x, y - b.y);
      if (d <= b.r + 16 + ballTouchPad && d < bestD) { bestD = d; best = b; }
    }
    if (!best) return;
    const sel = tg.selectedBallIds || [];
    const idx = sel.indexOf(best.id);
    if (idx !== -1) {
      sel.splice(idx, 1);
    } else if (sel.length < maxFreeze) {
      sel.push(best.id);
    } else {
      presentationQueue.enqueue({ title: `最多定身 ${maxFreeze} 颗敌球（至少留 1 颗给对手）！`, color: '#fbbf24', duration: 0.95 });
    }
    tg.selectedBallIds = sel;
    updateUI();
  } else if (cid === 'fate_tether') {
    let best = null;
    let bestD = Infinity;
    for (const b of latestView.balls) {
      if (b.pocketed || (b.type !== 'object' && b.type !== 'eight')) continue;
      const d = Math.hypot(x - b.x, y - b.y);
      if (d <= b.r + 16 + ballTouchPad && d < bestD) { bestD = d; best = b; }
    }
    if (!best) return;
    if (tg.step === 1) {
      tg.selectedBallIds = [best.id];
      tg.step = 2;
      updateUI();
    } else {
      const firstId = tg.selectedBallIds[0];
      if (best.id === firstId) return;
      const { cardIndex } = tg;
      targeting = null;
      activeTransport.sendCommand({
        type: 'play_card',
        handIndex: cardIndex,
        payload: { ballIdA: firstId, ballIdB: best.id },
      });
    }
  } else if (cid === 'powder_keg') {
    const candidates = latestView.balls.filter(
      b => !b.pocketed && b.type === 'object' && !b.powderKeg && !isPowderKegBall(latestView, b)
    );
    const maxKegs = Math.min(CONST.KEG_MAX_TARGETS, candidates.length);
    let best = null;
    let bestD = Infinity;
    for (const b of candidates) {
      const d = Math.hypot(x - b.x, y - b.y);
      if (d <= b.r + 16 + ballTouchPad && d < bestD) { bestD = d; best = b; }
    }
    if (!best) return;
    const sel = tg.selectedBallIds || [];
    const idx = sel.indexOf(best.id);
    if (idx !== -1) {
      sel.splice(idx, 1);
    } else if (sel.length < maxKegs) {
      sel.push(best.id);
    } else {
      presentationQueue.enqueue({ title: `最多点选 ${maxKegs} 颗彩球装雷！`, color: '#fbbf24', duration: 0.9 });
    }
    tg.selectedBallIds = sel;
    updateUI();
  } else if (cid === 'meteor_shower') {
    const { cardIndex } = tg;
    targeting = null;
    activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { x, y } });
  } else if (cid === 'paint_bomb') {
    const { cardIndex } = tg;
    targeting = null;
    activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { x, y } });
  } else if (cid === 'wind_gust' || cid === 'gravity_well') {
    const { cardIndex } = tg;
    targeting = null;
    activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { x, y } });
  } else if (cid === 'table_quake') {
    const dx = x - CONST.TABLE_CX;
    const dy = y - CONST.TABLE_CY;
    if (Math.hypot(dx, dy) < 8) return;
    const { cardIndex } = tg;
    targeting = null;
    activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { dirX: dx, dirY: dy } });
  }
}

canvas.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (qqControls.onCanvasRightClick()) return;
  if (targeting) { targeting = null; updateUI(); }
});

canvas.addEventListener('wheel', (e) => {
  if (targeting && targeting.cardId === 'star_laser') {
    e.preventDefault();
    targeting.hoverAngle += (e.deltaY > 0 ? 1 : -1) * (Math.PI / 18);
  }
}, { passive: false });

canvas.addEventListener('pointerenter', (e) => {
  if (e.pointerType === 'mouse') {
    qqControls.setInputMode('mouse');
    qqControls.onCanvasMouseEnter();
  }
});
canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'mouse') {
    qqControls.onCanvasMouseLeave();
  }
});

window.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'mouse') {
    if (qqControls.state.inputMode !== 'mouse') {
      qqControls.setInputMode('mouse');
    }
    const pt = getCanvasCoords(e);
    qqControls.onCanvasMouseMove(pt.x, pt.y);
    return;
  }
  if (activeDragPointerId !== e.pointerId) return;
  if (!latestView || !activeTransport.isHumanTurn() || latestView.phase === 'simulating' || latestView.phase === 'gameover') return;
  e.preventDefault();

  const now = performance.now();
  const dxCss = e.clientX - lastDragClientX;
  const dyCss = e.clientY - lastDragClientY;
  const dtMs = Math.max(8, now - lastDragTs);
  lastDragClientX = e.clientX;
  lastDragClientY = e.clientY;
  lastDragTs = now;

  const rect = canvas.getBoundingClientRect();
  if (targeting) {
    const kind = getTargetingInputKind(targeting);
    if (kind !== 'tap') {
      const bounds = kind === 'drag_pos' ? getPlayBounds(latestView) : null;
      qqControls.applyRelativeDrag(dxCss, dyCss, dtMs, rect, { updateAngle: false, clampBounds: bounds });
    }
  } else if (latestView.phase === 'placing') {
    const b = getPlayBounds(latestView);
    const clampBounds = latestView.kitchenOnlyPlacement
      ? { left: b.left + 8, right: b.left + b.width * 0.25, top: b.top + 8, bottom: b.bottom - 8 }
      : { left: b.left + 8, right: b.right - 8, top: b.top + 8, bottom: b.bottom - 8 };
    qqControls.applyRelativeDrag(dxCss, dyCss, dtMs, rect, { updateAngle: false, clampBounds });
    syncMobileActionPad();
  } else if (latestView.phase === 'aiming' && canShootNow(latestView) && !qqControls.state.locked) {
    qqControls.applyRelativeDrag(dxCss, dyCss, dtMs, rect, { updateAngle: true });
  }
}, { passive: false });

function releaseTouchDrag(e) {
  if (activeDragPointerId !== e.pointerId) return;
  activeDragPointerId = null;
  try { canvas.releasePointerCapture(e.pointerId); } catch {}
}
window.addEventListener('pointerup', releaseTouchDrag);
window.addEventListener('pointercancel', releaseTouchDrag);

canvas.addEventListener('pointerdown', (e) => {
  sfx.ensure();
  if (e.pointerType === 'mouse') {
    qqControls.setInputMode('mouse');
    if (e.button === 2) {
      if (!qqControls.onCanvasRightClick() && targeting) {
        targeting = null;
        updateUI();
      }
      return;
    }
    if (e.button !== 0) return;
    if (!latestView || !activeTransport.isHumanTurn() || latestView.phase === 'simulating' || latestView.phase === 'gameover') return;
    if (presentationQueue.isBusy()) return;

    const pt = getCanvasCoords(e);
    if (targeting) {
      handleTargetingMouseDown(pt.x, pt.y, false);
      return;
    }
    if (latestView.phase === 'placing') {
      const res = activeTransport.sendCommand({ type: 'place_cue', x: pt.x, y: pt.y });
      if (!res.ok && res.error) {
        presentationQueue.enqueue({ title: res.error, color: '#fb7185', duration: 0.95 });
      }
      return;
    }
    if (latestView.phase === 'aiming') {
      if (!canShootNow(latestView)) {
        presentationQueue.enqueue({ title: '本回合出杆权已用完！可出牌或点【结束回合】', color: '#fbbf24', duration: 0.95 });
        return;
      }
      qqControls.onCanvasLeftClick(pt.x, pt.y);
    }
    return;
  }

  // Touch / Pen input: single-finger relative drag (never occluded by finger!) + direct tap for ball/pocket targets
  e.preventDefault();
  qqControls.setInputMode('touch');
  closeAllMobilePopovers();

  if (!latestView || !activeTransport.isHumanTurn() || latestView.phase === 'simulating' || latestView.phase === 'gameover') return;
  if (presentationQueue.isBusy()) return;

  if (targeting && getTargetingInputKind(targeting) === 'tap') {
    const pt = getCanvasCoords(e);
    handleTargetingMouseDown(pt.x, pt.y, true);
    return;
  }

  // Ignore secondary palm/thumb touches while a primary drag finger is active
  if (activeDragPointerId !== null) return;
  activeDragPointerId = e.pointerId;
  lastDragClientX = e.clientX;
  lastDragClientY = e.clientY;
  lastDragTs = performance.now();
  try { canvas.setPointerCapture(e.pointerId); } catch {}
});

window.addEventListener('keydown', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  if (e.key === 'Escape') {
    if (targeting) { targeting = null; updateUI(); }
    closeModal('rulesModal');
    closeModal('iosFullscreenModal');
    document.getElementById('emotePopover').classList.remove('open');
  }
});

// =========================================================================
// LOBBY, ONLINE ROOM, EMOTES, TOOLBAR & GALLERY WIRING
// =========================================================================
function startLocalMode(mode) {
  if (currentMode === 'online') {
    wsTransport.leaveRoom();
    updateUrlRoomParam(null);
  }
  currentMode = mode;
  activeTransport = localTransport;
  onlineRoomInfo = null;
  onlineSession = null;
  targeting = null;
  remoteAimPreview = null;
  qqControls.unlockAim();
  qqControls.resetSpinAndElev();
  renderer.clearVFX();
  closeModal('onlineModal');
  closeModal('gameOverModal');
  closeModal('privacyCurtain');
  document.getElementById('lobbyOverlay').classList.add('hidden');
  lastAimResetKey = '';
  closeAllMobilePopovers();
  syncRotateOverlay();
  localTransport.startNewGame(mode);
}

function openOnlineLobby(prefillCode = '') {
  currentMode = 'online';
  activeTransport = wsTransport;
  const nickInput = document.getElementById('onlineNickInput');
  if (!nickInput.value) {
    try {
      nickInput.value = localStorage.getItem(NICK_STORAGE_KEY) || '';
    } catch {}
  }
  if (prefillCode) {
    document.getElementById('joinCodeInput').value = prefillCode;
  }
  renderOnlineModal();
  openModal('onlineModal');
  wsTransport.connect();
}

function readAndSaveNickname() {
  const val = (document.getElementById('onlineNickInput').value || '').trim().slice(0, 12);
  if (val) {
    try { localStorage.setItem(NICK_STORAGE_KEY, val); } catch {}
  }
  return val;
}

document.getElementById('lobbyPveBtn').onclick = () => startLocalMode('pve');
document.getElementById('lobbyPvpBtn').onclick = () => startLocalMode('pvp');
document.getElementById('lobbyOnlineBtn').onclick = () => openOnlineLobby();
document.getElementById('lobbyGalleryBtn').onclick = () => openModal('rulesModal');
document.getElementById('lobbyFeltBtn').onclick = () => {
  const name = renderer.toggleFeltTheme();
  document.getElementById('lobbyFeltBtn').textContent = `🎨 台呢主题：${name}`;
};
document.getElementById('feltBtn').onclick = () => {
  const name = renderer.toggleFeltTheme();
  document.getElementById('lobbyFeltBtn').textContent = `🎨 台呢主题：${name}`;
};

// Online modal controls
document.getElementById('closeOnlineBtn').onclick = () => {
  if (onlineSession && onlineRoomInfo?.status === 'waiting') {
    wsTransport.leaveRoom();
  }
  closeModal('onlineModal');
  if (!onlineRoomInfo || onlineRoomInfo.status !== 'playing') {
    currentMode = 'pve';
    activeTransport = localTransport;
  }
};

document.getElementById('createRoomBtn').onclick = () => {
  sfx.ensure();
  const nick = readAndSaveNickname();
  wsTransport.createRoom(nick);
};

document.getElementById('joinRoomBtn').onclick = () => {
  sfx.ensure();
  const nick = readAndSaveNickname();
  const code = normalizeRoomCode(document.getElementById('joinCodeInput').value);
  if (code.length !== 6) {
    setOnlineStatus('⚠️ 请输入 6 位房间码或直接粘贴完整邀请链接', 'err');
    return;
  }
  document.getElementById('joinCodeInput').value = code;
  wsTransport.joinRoom(code, nick);
};

document.getElementById('joinCodeInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') document.getElementById('joinRoomBtn').click();
});

document.getElementById('readyToggleBtn').onclick = () => {
  if (!onlineRoomInfo || !onlineSession) return;
  const me = onlineRoomInfo.players[onlineSession.side];
  wsTransport.setReady(!(me && me.ready));
};

document.getElementById('leaveRoomBtn').onclick = () => {
  wsTransport.leaveRoom();
  updateUrlRoomParam(null);
  renderOnlineModal();
};

document.getElementById('copyInviteBtn').onclick = async function () {
  if (!onlineRoomInfo) return;
  const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${onlineRoomInfo.code}`;
  const ok = await copyTextToClipboard(inviteUrl);
  this.textContent = ok ? '✅ 已复制邀请链接！' : '⚠️ 请手动复制地址栏';
  setTimeout(() => { this.textContent = '📋 复制邀请链接'; }, 1800);
};

document.getElementById('copyCodeBtn').onclick = async function () {
  if (!onlineRoomInfo) return;
  const ok = await copyTextToClipboard(onlineRoomInfo.code);
  this.textContent = ok ? '✅ 已复制房间码！' : '⚠️ 复制失败';
  setTimeout(() => { this.textContent = '🔢 仅复制房间码'; }, 1600);
};

document.getElementById('roomCodeChip').onclick = async () => {
  if (!onlineRoomInfo) return;
  const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${onlineRoomInfo.code}`;
  await copyTextToClipboard(inviteUrl);
  presentationQueue.enqueue({ title: `已复制房间 ${onlineRoomInfo.code} 邀请链接！`, color: '#38bdf8', duration: 1.0 });
};

// Emote popover
const emotePopover = document.getElementById('emotePopover');
emotePopover.innerHTML = EMOTES.map(
  (em) => `<button class="emote-item-btn" data-emote="${em.id}">${em.label}</button>`
).join('');
emotePopover.addEventListener('click', (e) => {
  const btn = e.target.closest('.emote-item-btn');
  if (!btn) return;
  wsTransport.sendEmote(btn.dataset.emote);
  emotePopover.classList.remove('open');
});
document.getElementById('emoteToggleBtn').onclick = (e) => {
  e.stopPropagation();
  emotePopover.classList.toggle('open');
};
window.addEventListener('click', (e) => {
  if (!e.target.closest('#emoteWrap')) {
    emotePopover.classList.remove('open');
  }
  if (!e.target.closest('#mobileMenuBtn') && !e.target.closest('#miniToolsBar')) {
    document.getElementById('miniToolsBar')?.classList.remove('mobile-menu-open');
  }
  if (!e.target.closest('#mobileTrapBtn') && !e.target.closest('#mobileTrapPopover')) {
    document.getElementById('mobileTrapPopover')?.classList.remove('open');
  }
  if (!e.target.closest('#mobileSpinToggle') && !e.target.closest('#qqSpinPopover')) {
    document.getElementById('qqSpinPopover')?.classList.remove('open');
  }
});

// Mobile Drawer, Right Action Rail, Spin Popover, Trap Popover & Fullscreen Wiring
document.getElementById('mobileHandToggle')?.addEventListener('click', (e) => {
  e.stopPropagation();
  sfx.ensure();
  setMobileHandOpen(!mobileHandOpen);
});
document.getElementById('mobileHandCloseBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  setMobileHandOpen(false);
});
document.getElementById('mciCloseBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  inspectedHandIndex = null;
  if (latestView) renderHand(latestView.localSide || 'p1');
});
document.getElementById('mciPlayBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  sfx.ensure();
  if (!latestView || inspectedHandIndex == null) return;
  const viewSide = latestView.localSide || 'p1';
  onHumanCardClick(viewSide, inspectedHandIndex);
});

document.getElementById('mobilePrimaryBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  sfx.ensure();
  qqControls.setInputMode('touch');
  closeAllMobilePopovers();
  if (!latestView || !activeTransport.isHumanTurn() || latestView.phase === 'simulating' || latestView.phase === 'gameover') return;
  if (presentationQueue.isBusy()) return;

  if (targeting) {
    const cid = targeting.effectiveCardId || targeting.cardId;
    if (cid === 'freeze_balls' || cid === 'powder_keg') {
      const sel = targeting.selectedBallIds || [];
      if (sel.length === 0) return;
      const { cardIndex } = targeting;
      targeting = null;
      activeTransport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { ballIds: [...sel] } });
      updateUI();
      return;
    }
    if (getTargetingInputKind(targeting) !== 'tap') {
      handleTargetingMouseDown(qqControls.state.mouseX, qqControls.state.mouseY, true);
    }
    return;
  }

  if (latestView.phase === 'placing') {
    const res = activeTransport.sendCommand({
      type: 'place_cue',
      x: qqControls.state.mouseX,
      y: qqControls.state.mouseY,
    });
    if (!res.ok && res.error) {
      presentationQueue.enqueue({ title: res.error, color: '#fb7185', duration: 0.95 });
    }
    return;
  }

  if (latestView.phase === 'aiming' && canShootNow(latestView)) {
    if (!qqControls.state.locked) {
      qqControls.lockAim();
    } else {
      qqControls.fireLockedShot();
    }
    syncMobileActionPad();
  }
});

document.getElementById('mobileCancelBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  sfx.ensure();
  if (targeting) {
    targeting = null;
    updateUI();
    return;
  }
  if (qqControls.state.locked) {
    qqControls.unlockAim();
    syncMobileActionPad();
  }
});

document.getElementById('mobileSpinToggle')?.addEventListener('click', (e) => {
  e.stopPropagation();
  sfx.ensure();
  const pop = document.getElementById('qqSpinPopover');
  if (!pop) return;
  const willOpen = !pop.classList.contains('open');
  closeAllMobilePopovers();
  if (willOpen) pop.classList.add('open');
});
document.getElementById('mobileSpinCloseBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  document.getElementById('qqSpinPopover')?.classList.remove('open');
});

document.getElementById('mobileTrapBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const pop = document.getElementById('mobileTrapPopover');
  if (!pop) return;
  const willOpen = !pop.classList.contains('open');
  closeAllMobilePopovers();
  if (willOpen) {
    renderMobileTrapOverview();
    pop.classList.add('open');
  }
});
document.getElementById('closeMobileTrapBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  document.getElementById('mobileTrapPopover')?.classList.remove('open');
});

document.getElementById('mobileMenuBtn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const bar = document.getElementById('miniToolsBar');
  if (!bar) return;
  const willOpen = !bar.classList.contains('mobile-menu-open');
  closeAllMobilePopovers();
  if (willOpen) bar.classList.add('mobile-menu-open');
});

// Dynamic visualViewport height sync (prevents mobile browser top/bottom bars from clipping pockets!)
function syncViewportHeight() {
  const h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
  if (h && h > 100) {
    document.documentElement.style.setProperty('--app-h', `${Math.round(h)}px`);
  }
}
syncViewportHeight();
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', syncViewportHeight);
}

// Cross-platform Fullscreen + Landscape Lock (native API on Android/PC, honest guide on iOS Safari/WeChat)
const fullscreenBtn = document.getElementById('fullscreenBtn');
const lobbyFullscreenBtn = document.getElementById('lobbyFullscreenBtn');

function getFullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement || null;
}

function isStandalonePwa() {
  return !!(window.matchMedia('(display-mode: fullscreen), (display-mode: standalone)').matches || window.navigator.standalone);
}

function canUseNativeFullscreen() {
  const el = document.documentElement;
  if (document.fullscreenEnabled === false && !document.webkitFullscreenEnabled) return false;
  return !!(
    (document.fullscreenEnabled && el.requestFullscreen) ||
    (document.webkitFullscreenEnabled && el.webkitRequestFullscreen) ||
    (document.fullscreenEnabled === undefined && el.requestFullscreen) ||
    (document.webkitFullscreenEnabled === undefined && el.webkitRequestFullscreen)
  );
}

function syncFullscreenButtons() {
  const isFs = !!getFullscreenElement() || isStandalonePwa();
  if (fullscreenBtn) {
    fullscreenBtn.classList.toggle('active', isFs);
    fullscreenBtn.textContent = isFs ? '🗗' : '⛶';
    fullscreenBtn.title = isFs ? '退出全屏' : '进入全屏';
  }
  if (lobbyFullscreenBtn) {
    lobbyFullscreenBtn.classList.toggle('active', isFs);
    lobbyFullscreenBtn.textContent = isFs ? '🗗 退出全屏' : '⛶ 全屏游玩';
  }
  syncViewportHeight();
  syncRotateOverlay();
}

async function handleFullscreenToggle() {
  sfx.ensure();
  if (isStandalonePwa() && !getFullscreenElement()) {
    presentationQueue.enqueue({ title: '当前已处于全屏无工具栏模式！', color: '#34d399', duration: 1.0 });
    return;
  }

  const fsEl = getFullscreenElement();
  if (fsEl) {
    try {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } catch {
      // Ignore exit rejections
    }
    syncFullscreenButtons();
    return;
  }

  if (!canUseNativeFullscreen()) {
    openModal('iosFullscreenModal');
    return;
  }

  const rootEl = document.documentElement;
  try {
    if (rootEl.requestFullscreen) {
      try {
        await rootEl.requestFullscreen({ navigationUI: 'hide' });
      } catch {
        await rootEl.requestFullscreen();
      }
    } else if (rootEl.webkitRequestFullscreen) {
      rootEl.webkitRequestFullscreen();
    }
    if ((coarsePointerMql.matches || mobileCompactMql.matches) && screen.orientation && screen.orientation.lock) {
      screen.orientation.lock('landscape').catch(() => {});
    }
  } catch {
    // Fallback guide when browser refuses fullscreen (e.g., iOS Safari / in-app WebViews)
    openModal('iosFullscreenModal');
  }
  syncFullscreenButtons();
}

fullscreenBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  handleFullscreenToggle();
});
lobbyFullscreenBtn?.addEventListener('click', (e) => {
  e.stopPropagation();
  handleFullscreenToggle();
});
document.getElementById('closeIosFsBtn')?.addEventListener('click', () => closeModal('iosFullscreenModal'));
document.getElementById('iosFullscreenModal')?.addEventListener('click', (e) => {
  if (e.target.id === 'iosFullscreenModal') closeModal('iosFullscreenModal');
});
document.addEventListener('fullscreenchange', syncFullscreenButtons);
document.addEventListener('webkitfullscreenchange', syncFullscreenButtons);
syncFullscreenButtons();

mobileCompactMql.addEventListener('change', () => {
  if (mobileCompactMql.matches) qqControls.setInputMode('touch');
  if (!mobileCompactMql.matches && mobileHandOpen) setMobileHandOpen(false);
  syncViewportHeight();
  updateUI();
});
mobilePortraitMql.addEventListener('change', () => {
  syncViewportHeight();
  syncRotateOverlay();
});
window.addEventListener('resize', () => {
  syncViewportHeight();
  syncRotateOverlay();
});
window.addEventListener('orientationchange', () => {
  setTimeout(syncViewportHeight, 120);
  syncRotateOverlay();
});

// Toolbar & Game Over actions
document.getElementById('endTurnBtn').onclick = () => {
  targeting = null;
  qqControls.unlockAim();
  activeTransport.sendCommand({ type: 'end_turn' });
};
document.getElementById('peekAiBtn').onclick = function () {
  peekAiTraps = !peekAiTraps;
  this.classList.toggle('active', peekAiTraps);
  localTransport.setRevealAiTraps(peekAiTraps);
};
document.getElementById('soundBtn').onclick = function () {
  sfx.enabled = !sfx.enabled;
  this.textContent = sfx.enabled ? '🔊' : '🔇';
};
document.getElementById('logDrawerBtn').onclick = () => {
  document.getElementById('logDrawer').classList.toggle('open');
};
document.getElementById('closeLogBtn').onclick = () => {
  document.getElementById('logDrawer').classList.remove('open');
};
document.getElementById('rulesBtn').onclick = () => openModal('rulesModal');
document.getElementById('closeRulesBtn').onclick = () => closeModal('rulesModal');
document.getElementById('rulesModal').onclick = (e) => { if (e.target.id === 'rulesModal') closeModal('rulesModal'); };

document.getElementById('restartBtn').onclick = () => {
  if (currentMode === 'online') {
    if (latestView && latestView.phase !== 'gameover') {
      if (window.confirm('确定主动认输并结束本局吗？')) {
        wsTransport.forfeit();
      }
    }
    return;
  }
  startLocalMode(currentMode);
};

document.getElementById('gameOverRestartBtn').onclick = () => {
  if (currentMode === 'online') {
    wsTransport.requestRematch();
    return;
  }
  startLocalMode(currentMode);
};

function returnToMainLobby() {
  if (currentMode === 'online') {
    if (latestView && latestView.phase !== 'gameover' && onlineRoomInfo?.status === 'playing') {
      if (!window.confirm('对局尚未结束，离开房间将判负，确定返回大厅吗？')) return;
    }
    wsTransport.leaveRoom();
    updateUrlRoomParam(null);
    currentMode = 'pve';
    activeTransport = localTransport;
  }
  closeModal('gameOverModal');
  closeModal('onlineModal');
  closeAllMobilePopovers();
  document.getElementById('lobbyOverlay').classList.remove('hidden');
  syncRotateOverlay();
}

document.getElementById('gameOverLobbyBtn').onclick = returnToMainLobby;
document.getElementById('backLobbyBtn').onclick = returnToMainLobby;
document.getElementById('curtainContinueBtn').onclick = () => {
  closeModal('privacyCurtain');
  localTransport.dismissPrivacyCurtain();
};

document.getElementById('rulesCardGrid').innerHTML = CARD_DEFS.map((c, idx) => `
  <div class="rule-card-item">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;">
      <strong style="color:#fef3c7;">${idx + 1}. ${c.icon} ${c.name}</strong>
      <span class="card-cat cat-${c.category}">${c.catLabel} · ${c.cost}费</span>
    </div>
    <div style="color:#d6c5b3;font-size:12.5px;line-height:1.48;">${c.fullDesc}</div>
  </div>
`).join('');

// Boot: initialize local preview table behind lobby, then inspect URL ?room= or saved session!
localTransport.startNewGame('pve');

(function bootstrapOnlineEntry() {
  const urlCode = normalizeRoomCode(new URLSearchParams(window.location.search).get('room') || '');
  const saved = loadSavedOnlineSession();
  if (saved && (!urlCode || urlCode === saved.roomCode)) {
    openOnlineLobby(saved.roomCode);
    setOnlineStatus(`🟡 检测到未结束的房间 ${saved.roomCode}，正在自动断点重连…`, 'warn');
    wsTransport.tryReconnectSession(saved);
  } else if (urlCode.length === 6) {
    openOnlineLobby(urlCode);
    setOnlineStatus(`🔗 已识别邀请房间号 ${urlCode}，填写昵称后点击「加入」即可进房！`, 'ok');
  }
})();

let lastTs = performance.now();
let lastMobilePadSig = '';
function getMobilePadStateSig() {
  const st = latestView;
  if (!st) return 'none';
  const tgSig = targeting
    ? `${targeting.effectiveCardId || targeting.cardId}:${targeting.step}:${(targeting.selectedBallIds || []).length}`
    : '';
  return `${st.phase}|${st.turn}|${st.privacyCurtain ? 1 : 0}|${activeTransport.isHumanTurn() ? 1 : 0}|${presentationQueue.isBusy() ? 1 : 0}|${qqControls.state.locked ? 1 : 0}|${canShootNow(st) ? 1 : 0}|${tgSig}`;
}
function loop(ts) {
  const dtSec = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
  lastTs = ts;

  presentationQueue.update(dtSec);
  qqControls.update(dtSec);
  activeTransport.tick(dtSec);
  renderer.update(dtSec, latestView, presentationQueue.isSimFrozen());

  const mobilePadSig = getMobilePadStateSig();
  if (mobilePadSig !== lastMobilePadSig) {
    lastMobilePadSig = mobilePadSig;
    syncMobileActionPad();
  }

  // 12Hz live opponent aim preview broadcast during online aiming phase
  if (currentMode === 'online' && activeTransport === wsTransport && latestView) {
    const canSendAim =
      wsTransport.isHumanTurn() &&
      latestView.phase === 'aiming' &&
      canShootNow(latestView) &&
      !targeting &&
      !presentationQueue.isBusy();
    if (canSendAim && (qqControls.state.mouseInside || qqControls.state.virtualAimActive || qqControls.state.locked)) {
      const shooter = getActiveShooterBall(latestView);
      if (shooter && !shooter.pocketed) {
        const ghostDist = qqControls.state.locked
          ? qqControls.state.lockedDist
          : Math.max(shooter.r * 2.2, Math.hypot(qqControls.state.mouseX - shooter.x, qqControls.state.mouseY - shooter.y));
        wsTransport.sendAimPreview({
          active: true,
          angle: qqControls.state.angle,
          power: qqControls.state.power,
          locked: qqControls.state.locked,
          ghostDist,
        });
      }
    } else if (wsTransport.isHumanTurn() && latestView.phase === 'aiming') {
      wsTransport.sendAimPreview({ active: false });
    }
  }

  if (latestView) {
    renderer.render(latestView, {
      qqState: qqControls.state,
      targeting,
      isHumanTurn: activeTransport.isHumanTurn(),
      remoteAimPreview,
    });
  }

  requestAnimationFrame(loop);
}

requestAnimationFrame(loop);
