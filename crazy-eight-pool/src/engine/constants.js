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

  // Shot power & physics
  MAX_SHOT_POWER: 50.0,
  MIN_SHOT_POWER: 2.4,
  MAX_BALL_SPEED: 62.0,
  MIN_STOP_SPEED: 0.085,
  BASE_SUBSTEPS: 18,
  MAX_SUBSTEPS: 40,
  BALL_RESTITUTION: 0.985,
  RAIL_RESTITUTION: 0.89,
  FRICTION_MUL: 0.9925,
  FRICTION_LIN: 0.014,

  // 2D Spin & Massé (QQ Billiards style — tuned centrally for rapid feel iteration)
  SPIN: {
    FOLLOW_STRENGTH: 0.24,        // Follow/Draw total conserved velocity ratio vs initial speed (medium shot ~260px draw/follow)
    FOLLOW_PREHIT_DECAY: 0.992,   // Gentle decay before hitting first ball
    FOLLOW_TRANSFER_RATE: 0.16,   // Fraction of remaining follow/draw spin converted to velocity per tick (exact sum = 1.0!)
    SIDE_CUSHION_FACTOR: 0.44,    // Sidespin tangential velocity kick on cushion contact
    SIDE_DECAY: 0.986,            // Per-frame sidespin decay
    SIDE_CUSHION_LOSS: 0.55,      // Sidespin retention after hitting cushion
    SIDE_FLAT_SWERVE: 0.016,      // Subtle swerve at 0° elevation with extreme English
    MAX_ELEVATION_DEG: 70,        // Max cue elevation for Massé curve shots
    ELEVATION_SPEED_FLOOR: 0.34,  // Minimum horizontal speed multiplier at max elevation
    MASSE_CURVE_ACCEL: 0.088,     // Lateral curve acceleration from elevated sidespin (smooth controllable banana curve)
    MASSE_DECAY: 0.968,           // Per-frame massé curve decay
    MASSE_COLLISION_LOSS: 0.25,   // Massé curve retained after striking ball/rail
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

  // Skill geometry
  MOLE_HOLE_R: 21,
  OVERPASS_ENTRY_R: 22,
  PAINT_BOMB_R: 128,
  LASER_HALF_W: 40,
  SHOVEL_FAN_REACH: 168,
  SHOVEL_FAN_HALF_ANGLE: Math.PI * 0.32, // ~57.6 deg each side
  TIMID_SENSE_R: 155,
  GOLD_BALL_MIN_CUE_DIST: 240,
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
