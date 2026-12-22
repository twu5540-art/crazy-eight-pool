(() => {
  'use strict';

  const RB = (window.RB = window.RB || {});

  // =========================================================================
  // CORE CONSTANTS & PHYSICS TUNING (HIGH-POWER BREAK + ANTI-TUNNEL)
  // =========================================================================
  RB.CONST = {
    CANVAS_W: 1040,
    CANVAS_H: 560,
    BASE_LEFT: 80,
    BASE_TOP: 64,
    BASE_WIDTH: 880,
    BASE_HEIGHT: 432,
    BASE_RIGHT: 960,
    BASE_BOTTOM: 496,
    TABLE_CX: 520,
    TABLE_CY: 280,

    BALL_R: 12.5,
    BLOAT_SCALE: 1.4,
    BOWLING_SCALE: 2.2,
    MAX_ON_TABLE_BALLS: 30,

    // Upgraded high-power break & momentum transfer
    MAX_SHOT_POWER: 50.0,
    MIN_SHOT_POWER: 2.2,
    MAX_BALL_SPEED: 62.0,
    MIN_STOP_SPEED: 0.085,
    BASE_SUBSTEPS: 18,
    MAX_SUBSTEPS: 40,
    BALL_RESTITUTION: 0.985,
    RAIL_RESTITUTION: 0.89,
    FRICTION_MUL: 0.9925,
    FRICTION_LIN: 0.014,

    // Comfortable pull range to reach 100% power easily
    MAX_PULL_DIST: 138,
    CANCEL_DEADZONE: 12,

    HAND_LIMIT: 8,
    MAX_SECRETS: 3,
    MAX_MANA_CAP: 10,
    START_MANA: 3,

    CHIP_R: 16,
    MOLE_HOLE_R: 21,
    OVERPASS_ENTRY_R: 22,
    PAINT_BOMB_R: 128,
    LASER_HALF_W: 40,
    SHOVEL_WIDTH: 112,
    SHOVEL_REACH: 54,
    TIMID_SENSE_R: 155,
  };

  RB.SOLID_COLORS = {
    1: '#facc15', // yellow
    2: '#3b82f6', // blue
    3: '#ef4444', // red
    4: '#a855f7', // purple
    5: '#f97316', // orange
    6: '#10b981', // emerald
    7: '#b91c1c', // maroon
  };
  RB.STRIPE_COLORS = {
    9:  '#facc15',
    10: '#3b82f6',
    11: '#ef4444',
    12: '#a855f7',
    13: '#f97316',
    14: '#10b981',
    15: '#b91c1c',
  };
  RB.EXTRA_PALETTE = ['#facc15', '#3b82f6', '#ef4444', '#a855f7', '#f97316', '#10b981', '#ec4899'];

  // =========================================================================
  // 26 NEW CRAZY SKILL CARDS (2 COPIES EACH = 52-CARD DECK PER SIDE)
  // =========================================================================
  RB.CARD_DEFS = [
    // 【一、物理玩具与改桌系（6张）】
    {
      id: 'overpass', name: '高架快车道', cost: 4, category: 'toy', catLabel: '物理改桌',
      target: 'overpass', icon: '🛣️',
      desc: '选空位(入口)与1个球袋(出口)架设单向高架轨(2轮)：球入入口无视障碍加速直冲出口球袋！'
    },
    {
      id: 'mole_holes', name: '老鼠打洞', cost: 4, category: 'toy', catLabel: '物理改桌',
      target: 'none', icon: '🐹',
      desc: '钻地鼠在远离现有球的空位钻出3个临时地洞(2轮)，视作完全合法球袋（白球黑8也会掉入）。'
    },
    {
      id: 'snowball', name: '暴走雪球', cost: 5, category: 'toy', catLabel: '物理玩具',
      target: 'snowball', icon: '☃️',
      desc: '不耗出杆权！从白球滚出自动弹射大雪球，越撞越大暴力散堆约3秒融化（雪球进袋不算洗袋）。'
    },
    {
      id: 'shrink_table', name: '缩地成寸', cost: 3, category: 'toy', catLabel: '物理改桌',
      target: 'none', icon: '📐',
      desc: '有效库边与6袋向内骤缩22%(2轮)，越界球平滑推入新边界解重叠，不误判进袋。'
    },
    {
      id: 'black_hole_party', name: '黑洞狂欢', cost: 4, category: 'toy', catLabel: '物理改桌',
      target: 'none', icon: '🌀',
      desc: '本回合所有球袋(含地洞)判定半径翻倍并产生强力吸力（白球、黑8、膨胀球均会被吸）。'
    },
    {
      id: 'portal_pockets', name: '传送球袋', cost: 3, category: 'toy', catLabel: '物理玩具',
      target: 'portal', icon: '🚪',
      desc: '选2个不同球袋建双向传送门(2轮)：进袋不计进袋，而是1.4倍超速从另一袋口喷向桌心。'
    },

    // 【二、球数暴走与规则掀桌系（6张）】
    {
      id: 'airdrop_balls', name: '空投球雨', cost: 4, category: 'chaos', catLabel: '球数暴走',
      target: 'none', icon: '🪂',
      desc: '无视进袋数，直接在桌心附近空位空投3颗全新敌方彩球(标注★)，强行打断对手赛点！'
    },
    {
      id: 'matryoshka_curse', name: '套娃诅咒', cost: 3, category: 'chaos', catLabel: '球数暴走',
      target: 'none', icon: '🪆',
      desc: '持续至对手下回合结束：对手每打进1颗其己方彩球，桌心立刻凭空爆出2颗全新敌方彩球！'
    },
    {
      id: 'paint_bomb', name: '油漆炸弹', cost: 5, category: 'chaos', catLabel: '规则掀桌',
      target: 'paint_bomb', icon: '🎨',
      desc: '点击台面投掷大半径油漆弹，将圈内所有己方彩球永久刷漆转为敌方彩球（忽略黑8与白球）。'
    },
    {
      id: 'blind_box', name: '盲盒赌局', cost: 4, category: 'chaos', catLabel: '规则掀桌',
      target: 'none', icon: '🎁',
      desc: '所有彩球与黑8套上?黑壳并随机换位(持续2回合，免首碰错球犯规)，进袋瞬间先翻开真身！'
    },
    {
      id: 'swap_factions', name: '乾坤大挪移', cost: 8, category: 'chaos', catLabel: '规则掀桌',
      target: 'none', icon: '☯️',
      desc: '永久互换你与对手的阵营归属（纯色 ⇄ 花色），界面标识与剩余彩球实时对调！'
    },
    {
      id: 'wash_hands', name: '金盆洗手', cost: 9, category: 'chaos', catLabel: '终极掀桌',
      target: 'none', icon: '🧼',
      desc: '限本回合未击球用：失去出杆权并解锁结束回合，全部己方球刷漆变敌球！送对手自由球+抽2牌+下轮手牌-2费。'
    },

    // 【三、万宁离谱杆法与搞心态系（5张）】
    {
      id: 'cue_shovel', name: '万宁大铁锹', cost: 4, category: 'cue', catLabel: '母球形态',
      target: 'none', icon: '🪓',
      desc: '母球形态：本杆白球前方附带宽大铁锹气浪，冲出时把前方宽幅扇形内所有球暴力向前铲飞！'
    },
    {
      id: 'cue_bowling', name: '巨人保龄球', cost: 3, category: 'cue', catLabel: '母球形态',
      target: 'none', icon: '🎳',
      desc: '母球形态：本杆白球膨胀2.2倍巨型重球碾压前行，且无法掉入普通球袋和地洞（黑洞仍吸）。'
    },
    {
      id: 'timid_eight', name: '胆小黑 8', cost: 3, category: 'troll', catLabel: '搞心态',
      target: 'none', icon: '😱',
      desc: '持续2轮：黑8受惊，有球靠近时自动加速逃离并智能避开所有球袋与地洞，绝不自杀进洞！'
    },
    {
      id: 'bloat_enemy', name: '暴食膨胀', cost: 3, category: 'troll', catLabel: '搞心态',
      target: 'none', icon: '🎈',
      desc: '持续至对手下回合结束：敌方彩球膨胀1.4倍，撞到普通球袋/地洞会卡住弹回（仅黑洞可吞）。'
    },
    {
      id: 'star_laser', name: '歼星激光', cost: 7, category: 'troll', catLabel: '离谱大招',
      target: 'star_laser', icon: '⚡',
      desc: '在台面自由拖动定角度与位置的粗激光带：带内最多4颗己方球合法进袋，敌球炸飞（绕过黑8白球）。'
    },

    // 【四、赌场豪赌与资源系（4张）】
    {
      id: 'loan_shark', name: '高利贷', cost: 0, category: 'gamble', catLabel: '赌场豪赌',
      target: 'none', icon: '💸',
      desc: '立刻+3临时费并抽1牌；若此后至本回合结束未能再打进≥1颗己方球，回合结束桌心塞入3颗己方球！'
    },
    {
      id: 'roulette_coin', name: '轮盘硬币', cost: 1, category: 'gamble', catLabel: '赌场豪赌',
      target: 'none', icon: '🪙',
      desc: '抛硬币：正面立刻+4临时费并抽1张牌；反面立刻在桌心凭空刷出2颗己方彩球！'
    },
    {
      id: 'call_pocket', name: '叫袋梭哈', cost: 1, category: 'gamble', catLabel: '赌场豪赌',
      target: 'call_pocket', icon: '🎯',
      desc: '需有出杆权：选1个袋押注，下一杆有己方彩球落入该袋立刻+5临时费+抽2牌，否则对手下轮+2费。'
    },
    {
      id: 'gold_chip', name: '财神筹码', cost: 2, category: 'gamble', catLabel: '公共争夺',
      target: 'gold_chip', icon: '💰',
      desc: '在空位刷1枚黄金筹码(场上限1枚)：任意球最先撞到时，当前出杆方立刻+3临时费并抽2牌。'
    },

    // 【五、统一 2 费「暗谋（奥秘）」系（5张）】
    {
      id: 'secret_counter', name: '截胡反制', cost: 2, category: 'secret', catLabel: '暗谋·牌面',
      target: 'none', icon: '🚫', secretKind: 'card', priority: 1,
      desc: '暗谋：抵消对手打出的下一张技能卡（含暗谋），对手照常扣费。'
    },
    {
      id: 'secret_watch', name: '坐山观虎', cost: 2, category: 'secret', catLabel: '暗谋·牌面',
      target: 'none', icon: '🐯', secretKind: 'card', priority: 2,
      desc: '暗谋：对手打出≥4费卡牌时，布雷方立刻抽2张牌且下回合+2临时费。'
    },
    {
      id: 'secret_swap', name: '移花接木', cost: 2, category: 'secret', catLabel: '暗谋·桌面',
      target: 'none', icon: '🎭', secretKind: 'table', priority: 3,
      desc: '暗谋：对手白球首撞其真实己方球瞬间，与布雷方随机彩球互换坐标（保动量、免首碰犯规）。'
    },
    {
      id: 'secret_weld', name: '临时焊袋', cost: 2, category: 'secret', catLabel: '暗谋·桌面',
      target: 'none', icon: '🔒', secretKind: 'table', priority: 4,
      desc: '暗谋：对手真实己方球或黑8即将落袋(含地洞/高架)瞬间弹出铁板取消进袋并弹回台面！'
    },
    {
      id: 'secret_interrupt', name: '顺水推舟', cost: 2, category: 'secret', catLabel: '暗谋·桌面',
      target: 'none', icon: '🛑', secretKind: 'table', priority: 5,
      desc: '暗谋：对手合法进球即将返还出杆权连杆时，强行剥夺其出杆权（打断连杆），布雷方抽1牌！'
    },
  ];

  RB.CARD_MAP = Object.fromEntries(RB.CARD_DEFS.map(c => [c.id, c]));

  // =========================================================================
  // DYNAMIC TABLE GEOMETRY & POCKETS / HOLES HELPERS
  // =========================================================================
  RB.getPlayBounds = function () {
    const C = RB.CONST;
    const st = RB.state;
    if (st && st.shrink && st.shrink.roundsLeft > 0) {
      const insetX = Math.round(C.BASE_WIDTH * 0.11);  // ~22% total width shrink
      const insetY = Math.round(C.BASE_HEIGHT * 0.11); // ~22% total height shrink
      return {
        left: C.BASE_LEFT + insetX,
        right: C.BASE_RIGHT - insetX,
        top: C.BASE_TOP + insetY,
        bottom: C.BASE_BOTTOM - insetY,
        width: C.BASE_WIDTH - insetX * 2,
        height: C.BASE_HEIGHT - insetY * 2,
        shrunk: true,
      };
    }
    return {
      left: C.BASE_LEFT,
      right: C.BASE_RIGHT,
      top: C.BASE_TOP,
      bottom: C.BASE_BOTTOM,
      width: C.BASE_WIDTH,
      height: C.BASE_HEIGHT,
      shrunk: false,
    };
  };

  RB.getStandardPockets = function () {
    const b = RB.getPlayBounds();
    const cx = RB.CONST.TABLE_CX;
    return [
      { uid: 'p0', id: 0, isHole: false, name: '左上袋', x: b.left + 4,  y: b.top + 4,    r: 23, corner: true  },
      { uid: 'p1', id: 1, isHole: false, name: '中上袋', x: cx,          y: b.top - 2,    r: 21, corner: false },
      { uid: 'p2', id: 2, isHole: false, name: '右上袋', x: b.right - 4, y: b.top + 4,    r: 23, corner: true  },
      { uid: 'p3', id: 3, isHole: false, name: '左下袋', x: b.left + 4,  y: b.bottom - 4, r: 23, corner: true  },
      { uid: 'p4', id: 4, isHole: false, name: '中下袋', x: cx,          y: b.bottom + 2, r: 21, corner: false },
      { uid: 'p5', id: 5, isHole: false, name: '右下袋', x: b.right - 4, y: b.bottom - 4, r: 23, corner: true  },
    ];
  };

  // All active pockets = 6 standard pockets + any temporary mole holes
  RB.getAllPockets = function () {
    const std = RB.getStandardPockets();
    const st = RB.state;
    if (!st || !st.moleHoles || st.moleHoles.length === 0) return std;
    const holes = st.moleHoles.map((h, idx) => ({
      uid: `h${h.id}`,
      id: h.id,
      isHole: true,
      name: `地洞#${idx + 1}`,
      x: h.x,
      y: h.y,
      r: h.r,
      roundsLeft: h.roundsLeft,
      owner: h.owner,
    }));
    return std.concat(holes);
  };

  RB.findPocketByUid = function (uid) {
    return RB.getAllPockets().find(p => p.uid === uid) || null;
  };

  RB.getPocketCaptureRadius = function (pocket) {
    const st = RB.state;
    return (st && st.blackHolePartyTurn) ? pocket.r * 1.95 : pocket.r;
  };

  // =========================================================================
  // SIDE / BALL / FACTION QUERIES (SUPPORTS 乾坤大挪移 DYNAMIC FACTION SWAP)
  // =========================================================================
  RB.getOpponent = function (side) {
    return side === 'p1' ? 'p2' : 'p1';
  };

  RB.sideLabel = function (side) {
    if (!RB.state) return side === 'p1' ? 'P1' : 'AI';
    if (RB.state.mode === 'pve') return side === 'p1' ? '玩家' : 'AI';
    return side === 'p1' ? 'P1' : 'P2';
  };

  RB.factionLabel = function (faction) {
    return faction === 'solid' ? '纯色' : '花色';
  };

  RB.getBallOwner = function (ball) {
    if (!ball || ball.type !== 'object' || !RB.state) return ball ? ball.type : null;
    return RB.state.sides.p1.faction === ball.faction ? 'p1' : 'p2';
  };

  RB.getCueBall = function () {
    return RB.state ? RB.state.balls.find(b => b.type === 'cue') : null;
  };

  RB.getEightBall = function () {
    return RB.state ? RB.state.balls.find(b => b.type === 'eight') : null;
  };

  RB.getRemainingOwnBalls = function (side) {
    if (!RB.state) return [];
    const fac = RB.state.sides[side].faction;
    return RB.state.balls.filter(b => !b.pocketed && b.type === 'object' && b.faction === fac);
  };

  RB.getActiveBallCount = function () {
    if (!RB.state) return 0;
    return RB.state.balls.filter(b => !b.pocketed).length;
  };

  RB.getEffectiveCardCost = function (side, cardDef) {
    if (!RB.state) return cardDef.cost;
    const s = RB.state.sides[side];
    return Math.max(0, cardDef.cost - (s.turnCardDiscount || 0));
  };

  RB.isBloatedBall = function (ball) {
    const st = RB.state;
    if (!st || !st.bloatDebuff || ball.type !== 'object') return false;
    return RB.getBallOwner(ball) === st.bloatDebuff.targetSide;
  };

  RB.isMaskedBall = function (ball) {
    const st = RB.state;
    return !!(st && st.blindBox && st.blindBox.turnsLeft > 0 && ball && ball.masked && !ball.pocketed);
  };

  RB.getBallMass = function (ball) {
    if (ball.type === 'cue' && RB.state && RB.state.activeCueCard === 'cue_bowling') {
      return 8.5;
    }
    if (RB.isBloatedBall(ball)) return 1.5;
    return 1.0;
  };

  // =========================================================================
  // WEB AUDIO SYNTHESIZER (100% OFFLINE, ZERO EXTERNAL ASSETS)
  // =========================================================================
  RB.SFX = {
    ctx: null,
    enabled: true,
    ensure() {
      if (!this.enabled) return null;
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ctx = new AC();
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    },
    playCueHit(power = 0.7) {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(175 + power * 185, now);
      osc.frequency.exponentialRampToValueAtTime(48, now + 0.085);
      gain.gain.setValueAtTime(0.32 * Math.max(0.28, power), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.1);
    },
    playBallClack(intensity = 0.5) {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      const v = Math.min(1, Math.max(0.08, intensity));
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1850 + Math.random() * 750, now);
      osc.frequency.exponentialRampToValueAtTime(600, now + 0.032);
      gain.gain.setValueAtTime(0.2 * v, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.038);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.04);
    },
    playRail(boing = false) {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = boing ? 'sine' : 'triangle';
      if (boing) {
        osc.frequency.setValueAtTime(210, now);
        osc.frequency.exponentialRampToValueAtTime(660, now + 0.11);
      } else {
        osc.frequency.setValueAtTime(130, now);
        osc.frequency.exponentialRampToValueAtTime(46, now + 0.065);
      }
      gain.gain.setValueAtTime(boing ? 0.22 : 0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (boing ? 0.12 : 0.07));
      osc.connect(gain).connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.13);
    },
    playPocket() {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      [520, 660, 880].forEach((f, idx) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, now + idx * 0.045);
        gain.gain.setValueAtTime(0.14, now + idx * 0.045);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.045 + 0.16);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + idx * 0.045); osc.stop(now + idx * 0.045 + 0.17);
      });
    },
    playCard() {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(820, now + 0.09);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.13);
    },
    playCoin() {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      [987, 1318, 1760].forEach((f, i) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, now + i * 0.055);
        gain.gain.setValueAtTime(0.16, now + i * 0.055);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.055 + 0.18);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + i * 0.055); osc.stop(now + i * 0.055 + 0.19);
      });
    },
    playLaser() {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(1040, now);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.38);
      gain.gain.setValueAtTime(0.26, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.42);
    },
    playSnowball() {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.exponentialRampToValueAtTime(120, now + 0.24);
      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.28);
    },
    playInflate() {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(160, now);
      osc.frequency.exponentialRampToValueAtTime(520, now + 0.22);
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.27);
    },
    playPortal() {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      [340, 680, 1020].forEach((f, i) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, now + i * 0.04);
        osc.frequency.exponentialRampToValueAtTime(f * 1.4, now + i * 0.04 + 0.14);
        gain.gain.setValueAtTime(0.15, now + i * 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.04 + 0.16);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + i * 0.04); osc.stop(now + i * 0.04 + 0.18);
      });
    },
    playBurrow() {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      [140, 185, 130, 220].forEach((f, i) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(f, now + i * 0.06);
        gain.gain.setValueAtTime(0.11, now + i * 0.06);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.06 + 0.07);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + i * 0.06); osc.stop(now + i * 0.06 + 0.08);
      });
    },
    playExplosion() {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(150, now);
      osc.frequency.exponentialRampToValueAtTime(28, now + 0.36);
      gain.gain.setValueAtTime(0.32, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.39);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.41);
    },
    playTrap() {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      [620, 440, 880].forEach((f, i) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(f, now + i * 0.07);
        gain.gain.setValueAtTime(0.15, now + i * 0.07);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.07 + 0.16);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + i * 0.07); osc.stop(now + i * 0.07 + 0.17);
      });
    },
    playEnd(win) {
      const ctx = this.ensure(); if (!ctx) return;
      const now = ctx.currentTime;
      const notes = win ? [523, 659, 784, 1046] : [440, 392, 349, 261];
      notes.forEach((f, i) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, now + i * 0.11);
        gain.gain.setValueAtTime(0.18, now + i * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.11 + 0.26);
        osc.connect(gain).connect(ctx.destination);
        osc.start(now + i * 0.11); osc.stop(now + i * 0.11 + 0.28);
      });
    }
  };
})();
