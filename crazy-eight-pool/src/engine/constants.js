// Core Engine Constants & Physics / Spin / Rules Tuning (100% pure JS)

export const CONST = {
  // Logical table coordinates (16:9 friendly interior)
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

  // Fixed timestep (60 Hz deterministic simulation)
  FIXED_DT: 1 / 60,

  // Balls & table cap
  BALL_R: 12.5,
  BLOAT_SCALE: 1.4,
  BOWLING_SCALE: 2.2,
  MAX_ON_TABLE_BALLS: 45,

  // Shot power & physics (weighty woolen cloth feel + readable collision pace)
  MAX_SHOT_POWER: 33.5,
  MIN_SHOT_POWER: 2.0,
  MAX_BALL_SPEED: 44.0,
  MIN_STOP_SPEED: 0.08,
  BASE_SUBSTEPS: 16,
  MAX_SUBSTEPS: 36,
  BALL_RESTITUTION: 0.975,
  RAIL_RESTITUTION: 0.86,
  FRICTION_MUL: 0.9885,
  FRICTION_LIN: 0.020,

  // Han (2005) 3D Rigid-Body Sliding/Rolling Spin & Massé (strict Right-Handed X=right, Y=up, Z=out)
  SPIN: {
    SLIDE_FRICTION_A: 0.24,       // Sliding cloth friction accel (px/tick^2) — grips draw/follow/massé cleanly
    ROLL_EPS: 0.14,               // Slip velocity threshold to lock into pure rolling
    TIP_FOLLOW_GAIN: 2.8,         // High-spin overspin multiplier (spinY > 0 -> crisp follow-through)
    TIP_DRAW_GAIN: 3.0,           // Low-spin backspin multiplier (spinY < 0 -> snappy draw-back)
    TIP_MASSE_GAIN: 3.1,          // Elevated massé roll-spin multiplier (Right English -> curves RIGHT!)
    TIP_FLAT_SWERVE: 0.08,        // Subtle swerve at 0° elevation with extreme English
    TIP_SIDE_GAIN: 2.2,           // Z-axis sidespin multiplier for bold cushion English
    SIDE_CUSHION_FACTOR: 0.24,    // Rail tangential friction factor (~32-40° crisp bold cushion English!)
    SIDE_DECAY: 0.988,            // Per-tick Z-axis sidespin decay
    SIDE_CUSHION_LOSS: 0.55,      // Sidespin retention after hitting cushion
    MAX_ELEVATION_DEG: 70,        // Max cue elevation for Massé curve shots
    ELEVATION_SPEED_FLOOR: 0.36,  // Minimum horizontal speed multiplier at max elevation
  },

  // Deck, mana, secrets, overheat, comeback, M5 Frenzy Phase
  HAND_LIMIT: 8,
  MAX_SECRETS: 3,
  MAX_MANA_CAP: 10,
  START_MANA: 4,
  FRENZY_START_ROUND: 4,       // Round 4+: +2 maxMana/round (R4=8, R5=10) & base draw 2/turn!
  FRENZY_MANA_STEP: 2,
  FRENZY_BASE_DRAW: 2,
  COMEBACK_BALL_DIFF: 3,       // If own remaining balls >= opp + 3 at turn start -> +1 mana +1 card
  OVERHEAT_START_SHOT: 3,      // Shots 1-2 completely free!
  OVERHEAT_DRAW_START_SHOT: 4, // Shot 4+ also grants opponent +1 card
  OVERHEAT_MAX_MANA: 4,
  OVERHEAT_MAX_DRAW: 2,

  // Terrain durability & caps
  OVERPASS_MAX_USES: 3,
  MAX_OVERPASSES: 2,
  MOLE_HOLE_MAX_USES: 2,
  MAX_MOLE_HOLES: 6,
  BUMPER_R: 16,
  BUMPER_MAX_USES: 5,
  MAX_BUMPERS: 6,
  BUMPER_BOUNCE_MUL: 1.35,
  BUMPER_MIN_SPEED: 13.5,
  BUMPER_MIN_POCKET_DIST: 110, // Manual pinball placement forbidden near pockets/holes
  TERRAIN_ROUNDS: 3,
  SNOOKER_ROUNDS: 3,
  SNOOKER_BALL_SCALE: 0.82,
  SNOOKER_POCKET_SCALE: 0.82,
  TIMID_EIGHT_ROUNDS: 2,
  ICE_TABLE_TURNS: 2,          // Lasts caster's turn + opponent's next turn

  // Safe eject anti-snipe guard (prevents portal/weld from sniping opposite pocket)
  SAFE_EJECT_GUARD_RAD: (16 * Math.PI) / 180,

  // Skill geometry & tighter realistic pockets
  CORNER_POCKET_R: 18.5,
  SIDE_POCKET_R: 17.5,
  MOLE_HOLE_R: 17.5,
  OVERPASS_ENTRY_R: 22,
  PAINT_BOMB_R: 128,
  LASER_HALF_W: 20,            // Slimmed bouncing laser (half of old 40)
  LASER_MAX_BOUNCES: 3,        // Reflects off cushions 3 times (4 segments)
  SHOVEL_FAN_REACH: 205,       // Bigger & punchier blast cone
  SHOVEL_FAN_HALF_ANGLE: Math.PI * 0.34, // ~61 deg each side
  SHOVEL_MAX_SHATTER: 3,       // Shatters up to 3 own balls as legal pots
  TIMID_SENSE_R: 155,
  GOLD_BALL_MIN_CUE_DIST: 180,
  GOLD_BALL_MIN_POCKET_DIST: 145,

  // M3 & M4 physics skills tuning
  WIND_GUST_R: 125,
  WIND_GUST_POWER: 7.4,
  MAGNET_PULSE_R: 225,
  MAGNET_PULSE_DURATION: 0.68,
  MAGNET_ACCEL: 0.62,
  QUAKE_DURATION: 1.45,
  QUAKE_ACCEL: 0.34,
  GRAVITY_PULL_DURATION: 0.85,
  GRAVITY_PULL_R: 265,
  GRAVITY_PULL_ACCEL: 0.68,
  GRAVITY_BURST_POWER: 24.0,
  TORNADO_R: 108,
  TORNADO_SPEED: 7.4,
  TORNADO_DURATION: 3.6,
  TORNADO_SWIRL_ACCEL: 1.55,
  TORNADO_PULL_ACCEL: 1.05,
  TORNADO_FLING_SPEED: 23.5,
  CANNON_SPEED: 31.0,
  FREEZE_MAX_TARGETS: 3,
  LOTTERY_SUBSIM_MAX_TICKS: 480, // 8s max per sub-sim inside sequential lottery
  SUPER_BOUNCE_ACTIVE_SEC: 4.5,
  SUPER_BALL_RESTITUTION: 1.07,
  SUPER_RAIL_RESTITUTION: 1.12,
  ICE_FRICTION_MUL: 0.9965,
  ICE_FRICTION_LIN: 0.005,

  // M5 new mechanics tuning (Egg, Double Cast, Fate Tether, Powder Keg, Gatling Cue, Meteor Shower)
  EGG_TURNS: 2,
  EGG_DEFLECT_MAX_RAD: (16 * Math.PI) / 180,
  EGG_WOBBLE_ACCEL: 0.24,
  EGG_POCKET_JAM_COS: 0.44,
  EGG_POCKET_JAM_MAX_SPEED: 22.0,
  TETHER_ROUNDS: 2,
  MAX_TETHERS: 2,
  TETHER_SPRING_K: 0.015,
  TETHER_DAMP: 0.08,
  TETHER_SNAP_YANK: 8.5,
  KEG_MAX_TARGETS: 2,
  MAX_POWDER_KEGS: 4,
  KEG_BLAST_R: 185,
  KEG_BLAST_POWER: 24.5,
  KEG_TRIGGER_SPEED: 1.8,
  GATLING_BULLETS: 5,
  GATLING_INTERVAL: 0.10,
  GATLING_SPEED: 31.0,
  GATLING_SPREAD_RAD: (2.4 * Math.PI) / 180,
  GATLING_BULLET_SCALE: 0.62,
  GATLING_MAX_BOUNCES: 2,
  METEOR_COUNT: 4,
  METEOR_INTERVAL: 0.38,
  METEOR_BLAST_R: 175,
  METEOR_BLAST_POWER: 25.0,
  METEOR_MIN_CUE_DIST: 55,
};

export const SOLID_COLORS = {
  1: '#facc15',
  2: '#3b82f6',
  3: '#ef4444',
  4: '#a855f7',
  5: '#f97316',
  6: '#10b981',
  7: '#b91c1c',
};

export const STRIPE_COLORS = {
  9: '#facc15',
  10: '#3b82f6',
  11: '#ef4444',
  12: '#a855f7',
  13: '#f97316',
  14: '#10b981',
  15: '#b91c1c',
};

export const EXTRA_PALETTE = [
  '#facc15',
  '#3b82f6',
  '#ef4444',
  '#a855f7',
  '#f97316',
  '#10b981',
  '#ec4899',
];

export const EMOTES = [
  { id: 'rush', label: '🐔 肉蛋葱鸡！' },
  { id: 'hook', label: '🔥 回手掏！' },
  { id: 'nice', label: '🚀 这波在大气层' },
  { id: 'troll', label: '🙈 捞的不谈！' },
  { id: 'calm', label: '😎 问题不大' },
  { id: 'cook', label: '🍳 下饭操作！' },
  { id: 'lucky', label: '🍀 纯属蒙的！' },
  { id: 'unfair', label: '🤯 瓜皮，不讲武德！' },
];

export const HITSTOP_DURATIONS = {
  card_played: 1.25,
  chaos_lottery: 1.05,
  lottery_step: 1.20,
  secret_triggered: 1.45,
  eight_shield_bounce: 1.40,
  gold_ball_pocketed: 1.35,
};

export function computeHitstopSeconds(events, simActive = true) {
  if (!events || events.length === 0) return 0;
  let total = 0;
  for (const ev of events) {
    if (ev.type === 'card_played') {
      if (simActive) {
        total += ev.cardId === 'chaos_lottery'
          ? HITSTOP_DURATIONS.chaos_lottery
          : HITSTOP_DURATIONS.card_played;
      }
    } else if (HITSTOP_DURATIONS[ev.type]) {
      total += HITSTOP_DURATIONS[ev.type];
    }
  }
  return total;
}
