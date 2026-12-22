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

  // 2D Spin & Massé (QQ Billiards style — unmistakable English, Follow/Draw & Banana Massé)
  SPIN: {
    FOLLOW_STRENGTH: 0.44,        // Follow/Draw total conserved velocity ratio vs initial speed
    FOLLOW_PREHIT_DECAY: 0.993,   // Gentle decay before hitting first ball
    FOLLOW_TRANSFER_RATE: 0.17,   // Fraction of remaining follow/draw spin converted per tick (exact sum = 1.0)
    SIDE_CUSHION_FACTOR: 1.08,    // Bold 35-48° sidespin tangential kick on cushion contact!
    SIDE_DECAY: 0.988,            // Per-frame sidespin decay
    SIDE_CUSHION_LOSS: 0.58,      // Sidespin retention after hitting cushion
    SIDE_FLAT_SWERVE: 0.028,      // Subtle swerve at 0° elevation with full English
    MAX_ELEVATION_DEG: 70,        // Max cue elevation for Massé curve shots
    ELEVATION_SPEED_FLOOR: 0.38,  // Minimum horizontal speed multiplier at max elevation
    MASSE_CURVE_ACCEL: 0.25,      // Dramatic controllable banana curve around obstacle balls!
    MASSE_DECAY: 0.958,           // Per-frame massé curve decay
    MASSE_COLLISION_LOSS: 0.22,   // Massé curve retained after striking ball/rail
  },

  // Deck, mana, secrets, overheat
  HAND_LIMIT: 8,
  MAX_SECRETS: 3,
  MAX_MANA_CAP: 10,
  START_MANA: 3,
  OVERHEAT_START_SHOT: 3,      // Shots 1-2 completely free!
  OVERHEAT_DRAW_START_SHOT: 4, // Shot 4+ also grants opponent +1 card
  OVERHEAT_MAX_MANA: 4,
  OVERHEAT_MAX_DRAW: 2,

  // Terrain durability & caps
  OVERPASS_MAX_USES: 3,
  MAX_OVERPASSES: 2,
  MOLE_HOLE_MAX_USES: 2,
  MAX_MOLE_HOLES: 4,
  TERRAIN_ROUNDS: 3,

  // Safe eject anti-snipe guard (prevents portal/weld from sniping opposite pocket)
  SAFE_EJECT_GUARD_RAD: (16 * Math.PI) / 180,

  // Skill geometry & tighter realistic pockets
  CORNER_POCKET_R: 18.5,
  SIDE_POCKET_R: 17.5,
  MOLE_HOLE_R: 17.5,
  OVERPASS_ENTRY_R: 22,
  PAINT_BOMB_R: 128,
  LASER_HALF_W: 40,
  SHOVEL_FAN_REACH: 168,
  SHOVEL_FAN_HALF_ANGLE: Math.PI * 0.32, // ~57.6 deg each side
  TIMID_SENSE_R: 155,
  GOLD_BALL_MIN_CUE_DIST: 180,
  GOLD_BALL_MIN_POCKET_DIST: 145,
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
  { id: 'nice', label: '👏 好球！' },
  { id: 'troll', label: '😈 搞心态？' },
  { id: 'sweat', label: '😅 差点洗袋' },
  { id: 'greedy', label: '🔥 别贪刀了！' },
  { id: 'gg', label: '🤝 承让了' },
];
