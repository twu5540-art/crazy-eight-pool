// Client Entry Point — Wires Lobby, Parlor Renderer, QQ Controls, Hit-Stop PresentationQueue & LocalTransport
import { CONST } from '../engine/constants.js';
import {
  CARD_DEFS,
  CARD_MAP,
  factionLabel,
  getActiveBallCount,
  getAllPockets,
  getCueBall,
  getEffectiveCardCost,
  getOpponent,
  getPlayBounds,
  getPocketCaptureRadius,
  getRemainingOwnBalls,
  isOpenTable,
  sideLabel,
} from '../engine/cards.js';
import { canEndTurnNow, getCardPlayBlockReason } from '../engine/engine.js';
import { isLegalCircleSpot } from '../engine/helpers.js';
import { createSfx } from './audio/sfx.js';
import { createPresentationQueue } from './fx/presentation-queue.js';
import { createTableRenderer } from './render/table-renderer.js';
import { createQQControls } from './input/qq-controls.js';
import { createLocalTransport } from './net/local-transport.js';

const canvas = document.getElementById('tableCanvas');
const sfx = createSfx();
const presentationQueue = createPresentationQueue(
  document.getElementById('centerSplash'),
  document.getElementById('tableStage')
);
const renderer = createTableRenderer(canvas);

let latestView = null;
let latestRaw = null;
let currentMode = 'pve';
let peekAiTraps = false;
let targeting = null;
let aiAimPreview = null;

function openModal(id) { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

const transport = createLocalTransport({
  presentationQueue,
  onState(view, raw) {
    latestView = view;
    latestRaw = raw;
    updateUI();
  },
  onAiAimPreview(preview) {
    aiAimPreview = preview;
  },
  onPrivacyCurtain(raw, ev) {
    const s = raw.sides[ev.side];
    const fac = factionLabel(s.faction);
    document.getElementById('curtainTitle').textContent = `轮到 ${sideLabel(raw, ev.side)}（${fac}）行动`;
    document.getElementById('curtainMeta').textContent =
      `费用：${s.mana} / ${s.effectiveMaxMana} ${ev.noteStr || ''} ｜ 手牌：${s.hand.length} 张 ｜ 剩余彩球：${getRemainingOwnBalls(raw, ev.side).length} 颗`;
    openModal('privacyCurtain');
  },
  onEvents(events) {
    processEventBatch(events);
  },
});

const qqControls = createQQControls({
  canvas,
  spinCanvas: document.getElementById('qqSpinCanvas'),
  elevCanvas: document.getElementById('qqElevCanvas'),
  powerCanvas: document.getElementById('qqPowerCanvas'),
  spinLabelEl: document.getElementById('qqSpinLabel'),
  elevLabelEl: document.getElementById('qqElevLabel'),
  powerLabelEl: document.getElementById('qqPowerLabel'),
  resetSpinBtn: document.getElementById('qqResetBtn'),
  getCueBall: () => (latestView ? getCueBall(latestView) : null),
  canAimNow: () =>
    !!(
      latestView &&
      !targeting &&
      !latestView.privacyCurtain &&
      transport.isHumanTurn() &&
      latestView.phase === 'aiming' &&
      latestView.shotsRemaining > 0 &&
      !presentationQueue.isBusy()
    ),
  onShoot(payload) {
    sfx.ensure();
    const res = transport.sendCommand({ type: 'shoot', ...payload });
    if (!res.ok && res.error) {
      presentationQueue.enqueue({ title: res.error, color: '#fb7185', duration: 1.0 });
    }
  },
});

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
      renderer.addShake(12);
      renderer.spawnShovelFan(ev.x, ev.y, ev.ux, ev.uy, ev.reach, ev.halfAngle);
      renderer.spawnSparks(ev.x, ev.y, '#fde047', 26);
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
      renderer.spawnLaser(ev.x1, ev.y1, ev.x2, ev.y2, ev.color);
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
]);

function processEventBatch(events) {
  const cardPlayEv = events.find(e => e.type === 'card_played');
  const deferredForCard = cardPlayEv ? events.filter(e => DEFERRED_CARD_VFX.has(e.type)) : [];

  for (const ev of events) {
    if (cardPlayEv && DEFERRED_CARD_VFX.has(ev.type)) continue; // Fired cleanly inside card splash onEnd!

    if (ev.type === 'card_played') {
      presentationQueue.enqueue({
        badge: ev.isSecret ? '暗谋部署' : '技能发动',
        title: ev.title,
        subtitle: ev.subtitle,
        color: ev.color,
        kind: ev.isSecret ? 'secret' : 'card',
        duration: 1.25,
        freezeSim: true, // Freezes snowball / laser knockback until banner fades so nothing is blocked!
        onStart: () => sfx.playCard(),
        onEnd: () => {
          for (const vfxEv of deferredForCard) runVisualEventNow(vfxEv);
        },
      });
    } else if (ev.type === 'secret_triggered') {
      // HIT-STOP FREEZE-FRAME! Pause all moving balls, announce Secret dramatically, then resume exact momentum!
      presentationQueue.enqueue({
        badge: '⚡ 暗谋触发！',
        title: ev.title,
        subtitle: ev.subtitle,
        color: ev.color || '#fb7185',
        kind: 'secret',
        duration: 1.45,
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
      // HIT-STOP FREEZE-FRAME for Black 8 Unsealed Shield!
      presentationQueue.enqueue({
        badge: '🛡️ 黑 8 护盾触发',
        title: '黑 8 尚未解封 · 弹回桌心！',
        subtitle: '不直接判负 · 记犯规（换手送自由球）',
        color: '#fbbf24',
        kind: 'shield',
        duration: 1.4,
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
        duration: 1.35,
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
      const st = latestRaw || latestView;
      const win = currentMode === 'pvp' || ev.winner === 'p1';
      sfx.playEnd(win);
      const titleEl = document.getElementById('gameOverTitle');
      if (currentMode === 'pve') {
        titleEl.textContent = ev.winner === 'p1' ? '🎉 胜利！疯癫中八台球之王！' : '💀 败北！AI 赢下了这局';
        titleEl.style.color = ev.winner === 'p1' ? '#34d399' : '#fb7185';
      } else {
        titleEl.textContent = `🏆 ${sideLabel(st, ev.winner)} 获胜！`;
        titleEl.style.color = ev.winner === 'p1' ? '#38bdf8' : '#fb7185';
      }
      document.getElementById('gameOverReason').textContent = ev.reason;
      openModal('gameOverModal');
    } else {
      runVisualEventNow(ev);
    }
  }
}

// =========================================================================
// UI RENDERING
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

  const p1 = st.sides.p1;
  const p2 = st.sides.p2;

  document.getElementById('peekAiBtn').style.display = st.mode === 'pve' ? 'inline-flex' : 'none';

  setFactionPlate('p1Badge', 'p1FactionTag', st.mode === 'pve' ? '🎯 玩家' : '🎯 P1', p1.faction, st.turn === 'p1');
  setFactionPlate('p2Badge', 'p2FactionTag', st.mode === 'pve' ? '🤖 AI' : '🔥 P2', p2.faction, st.turn === 'p2');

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
  const canEnd = transport.isHumanTurn() && canEndTurnNow(latestRaw, st.turn);
  endBtn.disabled = !canEnd;
  endBtn.classList.toggle('pulse-ready', canEnd && st.shotsRemaining === 0);

  document.getElementById('p1ManaHud').textContent =
    `${p1.mana} / ${p1.effectiveMaxMana}${p1.turnCardDiscount ? ` (-${p1.turnCardDiscount})` : ''}`;
  document.getElementById('p1ManaPill').classList.toggle('overcharged', p1.mana > p1.effectiveMaxMana);
  document.getElementById('p2ManaHud').textContent =
    `${p2.mana} / ${p2.effectiveMaxMana}${p2.turnCardDiscount ? ` (-${p2.turnCardDiscount})` : ''}`;
  document.getElementById('p2ManaPill').classList.toggle('overcharged', p2.mana > p2.effectiveMaxMana);

  document.getElementById('p1DeckHud').textContent = `牌库 ${p1.deckCount}`;
  document.getElementById('p2DeckHud').textContent = `手牌 ${p2.handCount}`;

  const viewSide = st.localSide || 'p1';
  document.getElementById('handTitleText').textContent =
    `🃏 ${sideLabel(st, viewSide)} 手牌 (${st.sides[viewSide].handCount}/${CONST.HAND_LIMIT}) · 悬停查看详细说明`;
  document.getElementById('roundCountText').textContent =
    `第 ${st.roundNumber} 轮 · 场上 ${getActiveBallCount(st)}/${CONST.MAX_ON_TABLE_BALLS} 球`;

  const useQQGhostCursor =
    transport.isHumanTurn() && st.phase === 'aiming' && st.shotsRemaining > 0 && !targeting && !st.privacyCurtain;
  canvas.classList.toggle('show-cursor', !useQQGhostCursor);

  renderMiniBalls('p1BallsHud', 'p1');
  renderMiniBalls('p2BallsHud', 'p2');
  renderTrapSlots('p1');
  renderTrapSlots('p2');
  renderBanner();
  renderHand(viewSide);
  renderLogs();
}

function renderMiniBalls(elId, side) {
  const st = latestView;
  const el = document.getElementById(elId);
  const fac = st.sides[side].faction;
  if (!fac) {
    el.innerHTML = '';
    return;
  }
  const balls = st.balls.filter(b => b.type === 'object' && b.faction === fac);
  const remaining = balls.filter(b => !b.pocketed);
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
  if (remaining.length === 0) {
    html += `<span class="mini-ball eight-ready" title="黑 8 赛点！">8</span>`;
  } else {
    html += `<span class="mini-count-tag">剩${remaining.length}</span>`;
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

function renderBanner() {
  const st = latestView;
  const banner = document.getElementById('promptBanner');
  const textEl = document.getElementById('promptText');
  const modsEl = document.getElementById('activeModsStrip');
  const actEl = document.getElementById('bannerActions');

  banner.className = `context-strip ${st.turn === 'p2' ? 'p2-banner' : ''}`;
  actEl.innerHTML = '';

  const chips = [];
  if (st.activeCueCard) {
    const def = CARD_MAP[st.activeCueCard];
    chips.push(`<span class="mod-chip cue">${def.icon} ${def.name}</span>`);
  }
  if (st.blackHolePartyTurn) chips.push(`<span class="mod-chip table">🌀 黑洞狂欢</span>`);
  if (st.shrink) chips.push(`<span class="mod-chip table">📐 缩地(${st.shrink.roundsLeft}轮)</span>`);
  if (st.timidEight) chips.push(`<span class="mod-chip gold">😱 胆小黑8(${st.timidEight.roundsLeft}轮)</span>`);
  if (st.bloatDebuff) chips.push(`<span class="mod-chip curse">🎈 ${sideLabel(st, st.bloatDebuff.targetSide)}球膨胀</span>`);
  if (st.blindBox) chips.push(`<span class="mod-chip blind">🎁 盲盒(${st.blindBox.turnsLeft}回合)</span>`);
  if (st.callPocketBet && !st.callPocketBet.resolved) chips.push(`<span class="mod-chip gold">🎯 押${st.callPocketBet.pocketName}</span>`);
  const unpaidLoan = st.loanSharkDebts.filter(d => !d.cleared).length;
  if (unpaidLoan > 0) chips.push(`<span class="mod-chip curse">💸 欠高利贷×${unpaidLoan}</span>`);
  modsEl.innerHTML = chips.join('');

  if (st.phase === 'gameover') {
    textEl.textContent = `🏆 对局结束：${st.winReason}`;
    return;
  }
  if (!transport.isHumanTurn()) {
    textEl.textContent = st.phase === 'simulating' ? '🤖 AI 物理结算中…' : '🤖 AI 正在思考并逐张出牌…';
    return;
  }
  if (st.phase === 'simulating') {
    textEl.textContent = st.simMode === 'snowball' ? '☃️ 暴走雪球冲撞中…' : '🎱 物理碰撞结算中…';
    return;
  }

  if (targeting) {
    banner.classList.add('targeting');
    const cid = targeting.cardId;
    const hints = {
      overpass: targeting.step === 1 ? '🛣️ 第 1 步：点击空位放高架入口（耐久3球）' : '🛣️ 第 2 步：点击任意球袋或地洞作为出口',
      portal_pockets: targeting.step === 1 ? '🚪 第 1 步：点击第 1 个球袋' : '🚪 第 2 步：点击另 1 个不同球袋',
      snowball: '☃️ 点击方向放出暴走雪球（不耗出杆权）',
      paint_bomb: '🎨 点击台面将圈内己方彩球永久刷漆变敌球',
      star_laser: '⚡ 拖拽两点定激光角度与位置（滚轮/R键旋转），松手发射',
      call_pocket: '🎯 点击 1 个球袋押注：下杆进己球 +4💎+2🃏',
      gold_ball: '🌕 避开红色禁袋圈与白球圈，点击空位（可贴库中段）召唤 1 费财神金球',
    };
    textEl.textContent = hints[cid] || '选择目标';
    actEl.innerHTML = `<button class="pill-btn danger-btn" id="cancelTargetBtn">✕ 取消</button>`;
    document.getElementById('cancelTargetBtn').onclick = () => { targeting = null; updateUI(); };
    return;
  }

  if (st.phase === 'placing') {
    banner.classList.add('targeting');
    if (st.kitchenOnlyPlacement) {
      textEl.textContent = '🎱 开球自由球：点击左侧绿色开球区内任意位置摆放白球（也可直接点右侧确认默认位）';
      actEl.innerHTML = `<button class="pill-btn" id="defaultBreakBtn">✅ 使用默认开球位</button>`;
      document.getElementById('defaultBreakBtn').onclick = () => {
        const b = getPlayBounds(latestRaw);
        transport.sendCommand({ type: 'place_cue', x: b.left + b.width * 0.25, y: CONST.TABLE_CY });
      };
    } else {
      textEl.textContent = '🧲 自由球模式：点击台面任意合法空位摆放白球（也可先出牌）。';
    }
    return;
  }

  const open = isOpenTable(st);
  const ownLeft = getRemainingOwnBalls(st, st.turn).length;
  const goalStr = open
    ? (st.totalShots === 0 ? '开球杆（开放台面，不锁花色）' : '开放台面（首个合法进袋球定花色）')
    : ownLeft > 0
      ? `剩余${factionLabel(st.sides[st.turn].faction)} ${ownLeft} 颗 · 黑8护盾保护中`
      : '⚡ 黑 8 绝杀赛点！合法打进即获胜';

  textEl.textContent = st.shotsRemaining > 0
    ? `${goalStr} ｜ 左键锁线启动弧形力度条，再点左键/空格出杆（右键取消）`
    : `出杆权已用完（${goalStr}）｜ 可继续出牌，完成后点【结束回合】`;

  if (st.placedCueThisTurn && st.shotsRemaining > 0) {
    actEl.innerHTML = `<button class="pill-btn" id="repositionCueBtn">🧲 重摆白球</button>`;
    document.getElementById('repositionCueBtn').onclick = () => {
      qqControls.unlockAim();
      transport.sendCommand({ type: 'reposition_cue' });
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
  hand.forEach((cid, idx) => {
    const def = CARD_MAP[cid];
    const effCost = getEffectiveCardCost(st, viewSide, def);
    const isDiscounted = effCost < def.cost;
    const blockReason = !transport.isHumanTurn()
      ? '等待回合'
      : getCardPlayBlockReason(latestRaw, viewSide, cid);
    const isSelected = targeting && targeting.cardIndex === idx;

    const cardEl = document.createElement('div');
    cardEl.className = `card ${blockReason ? 'disabled' : ''} ${isSelected ? 'selected' : ''}`;
    cardEl.innerHTML = `
      <div class="card-top">
        <span class="card-cost ${isDiscounted ? 'discounted' : effCost === 0 ? 'zero' : ''}">${effCost}</span>
        <span class="card-cat cat-${def.category}">${def.catLabel}</span>
      </div>
      <div class="card-icon">${def.icon}</div>
      <div class="card-title">${def.name}</div>
      <div class="card-short">${def.shortDesc}</div>
      ${blockReason ? `<div class="card-reason">${blockReason}</div>` : ''}
      <div class="card-tooltip"><strong>${def.icon} ${def.name}（${def.cost}费）</strong><br/>${def.fullDesc}</div>
    `;
    if (!blockReason) {
      cardEl.onclick = () => onHumanCardClick(viewSide, idx);
    }
    container.appendChild(cardEl);
  });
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
  if (!transport.isHumanTurn() || !latestRaw || presentationQueue.isBusy()) return;
  const cid = latestRaw.sides[side].hand[handIndex];
  const def = CARD_MAP[cid];
  if (getCardPlayBlockReason(latestRaw, side, cid)) return;

  if (targeting && targeting.cardIndex === handIndex) {
    targeting = null;
    updateUI();
    return;
  }

  qqControls.unlockAim();
  if (def.target === 'none') {
    targeting = null;
    transport.sendCommand({ type: 'play_card', handIndex, payload: {} });
  } else {
    targeting = {
      side,
      cardIndex: handIndex,
      cardId: cid,
      step: 1,
      entryPos: null,
      firstPocketUid: null,
      hoverAngle: 0,
      laserDrag: { active: false, x1: 0, y1: 0, x2: 0, y2: 0 },
    };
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

function findClickedPocket(x, y) {
  let best = null;
  let bestD = Infinity;
  for (const p of getAllPockets(latestView)) {
    const d = Math.hypot(x - p.x, y - p.y);
    const hitR = getPocketCaptureRadius(latestView, p) + 22;
    if (d <= hitR && d < bestD) { bestD = d; best = p; }
  }
  return best;
}

function handleTargetingMouseDown(x, y) {
  const tg = targeting;
  const cid = tg.cardId;

  if (cid === 'star_laser') {
    tg.laserDrag = {
      active: true, x1: x, y1: y,
      x2: x + Math.cos(tg.hoverAngle) * 100,
      y2: y + Math.sin(tg.hoverAngle) * 100,
    };
    return;
  }

  if (cid === 'gold_ball') {
    const ok = isLegalCircleSpot(latestRaw, x, y, CONST.BALL_R, {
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
    transport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { x, y } });
  } else if (cid === 'overpass') {
    if (tg.step === 1) {
      if (!isLegalCircleSpot(latestRaw, x, y, CONST.OVERPASS_ENTRY_R, { pocketPadding: 14, ballPadding: 6 })) {
        presentationQueue.enqueue({ title: '高架入口需放在合法空位！', color: '#fb7185', duration: 0.9 });
        return;
      }
      tg.entryPos = { x, y };
      tg.step = 2;
      updateUI();
    } else {
      const p = findClickedPocket(x, y);
      if (!p) return;
      const { cardIndex, entryPos } = tg;
      targeting = null;
      transport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { entryX: entryPos.x, entryY: entryPos.y, exitUid: p.uid } });
    }
  } else if (cid === 'portal_pockets') {
    const p = findClickedPocket(x, y);
    if (!p) return;
    if (tg.step === 1) {
      tg.firstPocketUid = p.uid;
      tg.step = 2;
      updateUI();
    } else {
      if (p.uid === tg.firstPocketUid) return;
      const { cardIndex, firstPocketUid } = tg;
      targeting = null;
      transport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { uidA: firstPocketUid, uidB: p.uid } });
    }
  } else if (cid === 'call_pocket') {
    const p = findClickedPocket(x, y);
    if (!p) return;
    const { cardIndex } = tg;
    targeting = null;
    transport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { pocketUid: p.uid } });
  } else if (cid === 'snowball') {
    const cue = getCueBall(latestView);
    if (!cue || cue.pocketed) return;
    const dx = x - cue.x;
    const dy = y - cue.y;
    if (Math.hypot(dx, dy) < 5) return;
    const { cardIndex } = tg;
    targeting = null;
    transport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { dirX: dx, dirY: dy } });
  } else if (cid === 'paint_bomb') {
    const { cardIndex } = tg;
    targeting = null;
    transport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { x, y } });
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

canvas.addEventListener('mouseenter', () => qqControls.onCanvasMouseEnter());
canvas.addEventListener('mouseleave', () => qqControls.onCanvasMouseLeave());

window.addEventListener('mousemove', (e) => {
  const pt = getCanvasCoords(e);
  qqControls.onCanvasMouseMove(pt.x, pt.y);
  if (targeting && targeting.cardId === 'star_laser' && targeting.laserDrag.active) {
    targeting.laserDrag.x2 = pt.x;
    targeting.laserDrag.y2 = pt.y;
  }
});

canvas.addEventListener('mousedown', (e) => {
  sfx.ensure();
  if (e.button === 2) {
    if (!qqControls.onCanvasRightClick() && targeting) {
      targeting = null;
      updateUI();
    }
    return;
  }
  if (e.button !== 0) return;
  if (!latestView || !transport.isHumanTurn() || latestView.phase === 'simulating' || latestView.phase === 'gameover') return;
  if (presentationQueue.isBusy()) return;

  const pt = getCanvasCoords(e);
  if (targeting) {
    handleTargetingMouseDown(pt.x, pt.y);
    return;
  }
  if (latestView.phase === 'placing') {
    const res = transport.sendCommand({ type: 'place_cue', x: pt.x, y: pt.y });
    if (!res.ok && res.error) {
      presentationQueue.enqueue({ title: res.error, color: '#fb7185', duration: 0.95 });
    }
    return;
  }
  if (latestView.phase === 'aiming') {
    if (latestView.shotsRemaining <= 0) {
      presentationQueue.enqueue({ title: '本回合出杆权已用完！可出牌或点【结束回合】', color: '#fbbf24', duration: 0.95 });
      return;
    }
    qqControls.onCanvasLeftClick(pt.x, pt.y);
  }
});

window.addEventListener('mouseup', (e) => {
  if (e.button !== 0) return;
  if (targeting && targeting.cardId === 'star_laser' && targeting.laserDrag.active) {
    const tg = targeting;
    const d = tg.laserDrag;
    d.active = false;
    let x1 = d.x1, y1 = d.y1, x2 = d.x2, y2 = d.y2;
    if (Math.hypot(x2 - x1, y2 - y1) < 8) {
      x2 = x1 + Math.cos(tg.hoverAngle) * 120;
      y2 = y1 + Math.sin(tg.hoverAngle) * 120;
    }
    const { cardIndex } = tg;
    targeting = null;
    transport.sendCommand({ type: 'play_card', handIndex: cardIndex, payload: { x1, y1, x2, y2 } });
  }
});

window.addEventListener('keydown', (e) => {
  if ((e.key === 'r' || e.key === 'R') && targeting && targeting.cardId === 'star_laser') {
    targeting.hoverAngle += Math.PI / 12;
  } else if (e.key === 'Escape') {
    if (targeting) { targeting = null; updateUI(); }
    closeModal('rulesModal');
  }
});

// =========================================================================
// LOBBY, TOOLBAR & GALLERY WIRING
// =========================================================================
function startMode(mode) {
  currentMode = mode;
  targeting = null;
  qqControls.unlockAim();
  qqControls.resetSpinAndElev();
  renderer.clearVFX();
  closeModal('gameOverModal');
  closeModal('privacyCurtain');
  document.getElementById('lobbyOverlay').classList.add('hidden');
  transport.startNewGame(mode);
}

document.getElementById('lobbyPveBtn').onclick = () => startMode('pve');
document.getElementById('lobbyPvpBtn').onclick = () => startMode('pvp');
document.getElementById('lobbyGalleryBtn').onclick = () => openModal('rulesModal');
document.getElementById('lobbyFeltBtn').onclick = () => {
  const name = renderer.toggleFeltTheme();
  document.getElementById('lobbyFeltBtn').textContent = `🎨 台呢主题：${name}`;
};
document.getElementById('feltBtn').onclick = () => {
  const name = renderer.toggleFeltTheme();
  document.getElementById('lobbyFeltBtn').textContent = `🎨 台呢主题：${name}`;
};

document.getElementById('endTurnBtn').onclick = () => {
  targeting = null;
  qqControls.unlockAim();
  transport.sendCommand({ type: 'end_turn' });
};
document.getElementById('peekAiBtn').onclick = function () {
  peekAiTraps = !peekAiTraps;
  this.classList.toggle('active', peekAiTraps);
  transport.setRevealAiTraps(peekAiTraps);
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
document.getElementById('restartBtn').onclick = () => startMode(currentMode);
document.getElementById('gameOverRestartBtn').onclick = () => startMode(currentMode);
document.getElementById('gameOverLobbyBtn').onclick = () => {
  closeModal('gameOverModal');
  document.getElementById('lobbyOverlay').classList.remove('hidden');
};
document.getElementById('backLobbyBtn').onclick = () => {
  document.getElementById('lobbyOverlay').classList.remove('hidden');
};
document.getElementById('curtainContinueBtn').onclick = () => {
  closeModal('privacyCurtain');
  transport.dismissPrivacyCurtain();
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

transport.startNewGame('pve');

let lastTs = performance.now();
function loop(ts) {
  const dtSec = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
  lastTs = ts;

  presentationQueue.update(dtSec);
  qqControls.update(dtSec);
  transport.tick(dtSec);
  renderer.update(dtSec, latestView, presentationQueue.isSimFrozen());

  if (latestView) {
    renderer.render(latestView, {
      qqState: qqControls.state,
      targeting,
      isHumanTurn: transport.isHumanTurn(),
      aiAimPreview,
    });
  }

  requestAnimationFrame(loop);
}

requestAnimationFrame(loop);
