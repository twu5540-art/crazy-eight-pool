// 50 Skill Cards (1 copy each = 50-card singleton deck) + Pure State Query Helpers
import { CONST } from './constants.js';

export const CARD_DEFS = [
  // 【一、物理玩具与改桌系（17张）】
  {
    id: 'ice_table', name: '冰雪大世界', cost: 1, category: 'toy', catLabel: '物理改桌',
    target: 'none', icon: '❄️', requiresFaction: false,
    shortDesc: '结冰极滑2回合 + 抽1牌',
    fullDesc: '抽1张牌；台呢结冰极滑，滚阻骤降70%，持续本回合及对手下一回合！',
  },
  {
    id: 'wind_gust', name: '仙气吹一口', cost: 1, category: 'toy', catLabel: '物理玩具',
    target: 'wind_gust', icon: '💨', requiresFaction: false,
    shortDesc: '轻吹推开附近球 + 抽1牌',
    fullDesc: '抽1张牌；选点吹出一股气浪，轻轻推开周围125px内的球（可解贴库或吹歪袋口球）。',
  },
  {
    id: 'overpass', name: '高架快车道', cost: 3, category: 'toy', catLabel: '物理改桌',
    target: 'overpass', icon: '🛣️', requiresFaction: false,
    shortDesc: '架单向高架直通球袋（3耐久）',
    fullDesc: '选空位入口与1个球袋出口架设高架（耐久3球，上限2条）：球滚入入口无视障碍直冲出口袋！',
  },
  {
    id: 'shrink_table', name: '缩地成寸', cost: 3, category: 'toy', catLabel: '物理改桌',
    target: 'none', icon: '📐', requiresFaction: false,
    shortDesc: '球桌缩小22%（3轮 · 抵消斯诺克）',
    fullDesc: '有效库边与6袋向内骤缩22%（持续3轮），越界球自动平滑推入新边界。若场上存在【丁俊晖的主场】则互相抵消！',
  },
  {
    id: 'snooker_table', name: '丁俊晖的主场', cost: 3, category: 'toy', catLabel: '物理改桌',
    target: 'none', icon: '🏟️', requiresFaction: false,
    shortDesc: '斯诺克大球台3轮（与缩地抵消）',
    fullDesc: '切换为斯诺克大球台（持续3轮）：球与袋口等比微缩、球距拉远、远台极难进袋！若场上存在【缩地成寸】则互相抵消。',
  },
  {
    id: 'portal_pockets', name: '传送球袋', cost: 3, category: 'toy', catLabel: '物理玩具',
    target: 'portal', icon: '🚪', requiresFaction: false,
    shortDesc: '连通2袋双向喷出（3轮）',
    fullDesc: '连通2个不同球袋（持续3轮）：进袋不计进袋，而是避开其他袋口安全喷回台面。',
  },
  {
    id: 'pinball_bumpers', name: '三维弹珠柱', cost: 3, category: 'toy', catLabel: '物理改桌',
    target: 'pinball_bumpers', icon: '🟣', requiresFaction: false,
    shortDesc: '手动立2根弹珠柱（5耐久）',
    fullDesc: '在远离所有袋口/地洞(≥110px)的空位手动点选2处立起高弹街机弹珠柱（各耐撞5次，全场上限6根），球撞上瞬间强力弹飞！',
  },
  {
    id: 'ball_cannon', name: '台球加农炮', cost: 3, category: 'toy', catLabel: '物理玩具',
    target: 'ball_cannon', icon: '💣', requiresFaction: false,
    shortDesc: '选彩球高速发射（炮弹不进袋）',
    fullDesc: '选择台面任意1颗未冻结普通彩球并指定方向高速发射（不耗出杆权）：炮弹球自身撞袋会弹回不进袋，被它撞飞的其他球可正常进袋！',
  },
  {
    id: 'table_sweep', name: '保安大扫除', cost: 3, category: 'toy', catLabel: '拆迁反制',
    target: 'none', icon: '🧹', requiresFaction: false,
    shortDesc: '清场所有机关异常 + 抽牌',
    fullDesc: '拆光全场所有地洞、高架、传送袋、弹珠柱与缩地/斯诺克/胆小黑8/大胃袋/黑洞/冰面/定身（不拆暗谋），每清1项抽1牌（保底1张，上限3张）。',
  },
  {
    id: 'super_bounce', name: '弹力球狂欢', cost: 3, category: 'toy', catLabel: '物理狂欢',
    target: 'none', icon: '🏀', requiresFaction: false,
    shortDesc: '本杆全桌超弹乱撞',
    fullDesc: '需有出杆权：本杆前4.5秒全桌库边与球体弹性暴增、阻力减半，满桌乒乓疯狂弹射！',
  },
  {
    id: 'mole_holes', name: '老鼠打洞', cost: 4, category: 'toy', catLabel: '物理改桌',
    target: 'none', icon: '🐹', requiresFaction: false,
    shortDesc: '空位钻3个合法地洞（各2耐久）',
    fullDesc: '在空位钻出3个临时地洞（每洞吞2球填平，上限4洞），视作完全合法球袋。',
  },
  {
    id: 'black_hole_party', name: '黑洞狂欢', cost: 4, category: 'toy', catLabel: '物理改桌',
    target: 'none', icon: '🌀', requiresFaction: false,
    shortDesc: '本回合全袋翻倍强吸',
    fullDesc: '本回合所有球袋（含地洞）捕获半径翻倍并产生强力吸力（白球/黑8/金球/膨胀球全吸）。',
  },
  {
    id: 'snowball', name: '暴走雪球', cost: 5, category: 'toy', catLabel: '物理玩具',
    target: 'snowball', icon: '☃️', requiresFaction: false,
    shortDesc: '滚出越撞越大的雪球',
    fullDesc: '从白球放出自动弹射雪球，越撞越大暴力散堆约3秒融化（雪球进袋不算洗袋）。',
  },
  {
    id: 'table_quake', name: '掀桌大地震', cost: 6, category: 'toy', catLabel: '物理大招',
    target: 'table_quake', icon: '🌋', requiresFaction: false,
    shortDesc: '选方向倾斜震动全桌',
    fullDesc: '选择倾斜方向，全桌剧烈震动倾斜约1.5秒，全场所有球同步朝该方向滚冲碰撞！',
  },
  {
    id: 'gravity_well', name: '地爆天星', cost: 6, category: 'toy', catLabel: '物理大招',
    target: 'gravity_well', icon: '🌌', requiresFaction: false,
    shortDesc: '先强吸聚球，再炸散四周',
    fullDesc: '选点生成引力核心：先0.85秒强力吸拢周围265px群球成团，随后轰然星爆高速炸向四周！',
  },
  {
    id: 'tornado_sweep', name: '龙卷风过境', cost: 6, category: 'toy', catLabel: '物理大招',
    target: 'tornado_sweep', icon: '🌪️', requiresFaction: false,
    shortDesc: '大龙卷游走卷球 · 散场猛甩',
    fullDesc: '选起点与方向放出狂暴大龙卷风：游走3.6秒强力卷起沿途群球随风公转，消散瞬间将风圈内群球猛烈离心甩飞！',
  },
  {
    id: 'snowball_trio', name: '雪崩三连', cost: 8, category: 'toy', catLabel: '物理大招',
    target: 'snowball', icon: '☃️', requiresFaction: false,
    shortDesc: '白球扇形同时放出3颗暴走雪球',
    fullDesc: '从白球朝选定方向呈±25°扇形一口气放出3颗巨型暴走雪球！雪球互撞弹射越滚越大暴力清场（免洗袋）。',
  },
  {
    id: 'fate_tether', name: '命运锁链', cost: 3, category: 'toy', catLabel: '物理玩具',
    target: 'fate_tether', icon: '⛓️', requiresFaction: false,
    shortDesc: '光链拴2球（2轮 · 弹性互拽）',
    fullDesc: '点选任意2颗彩球或黑8用高弹光链拴一起（持续2轮，上限2条）：一动双拽甩飞、一杆双响、拴冰球防进袋，任一进袋临终拖拽后断开！',
  },
  {
    id: 'powder_keg', name: '连环火药桶', cost: 4, category: 'toy', catLabel: '物理玩具',
    target: 'powder_keg', icon: '🧨', requiresFaction: false,
    shortDesc: '选≤2彩球装雷 · 撞击连锁引爆',
    fullDesc: '点选台面最多2颗普通彩球装上火药桶（上限4颗）：任意球撞击即爆185px超强冲击波炸飞群球（火药球留存不帮敌清球），邻雷可触发连环爆！',
  },
  {
    id: 'meteor_shower', name: '灭世陨石雨', cost: 9, category: 'toy', catLabel: '物理大招',
    target: 'meteor_shower', icon: '☄️', requiresFaction: false,
    shortDesc: '连砸4颗陨石轰飞群球并砸出球坑',
    fullDesc: '9费天灾大招！选定轰炸中心区，连续砸落4颗炽热陨石（避开白球正脸）：每颗炸飞175px群球并砸出1个1耐久熔岩陨石坑（合法球袋）！',
  },

  // 【二、球数暴走与规则掀桌系（6张）】
  {
    id: 'blind_box', name: '盲盒赌局', cost: 4, category: 'chaos', catLabel: '规则掀桌',
    target: 'none', icon: '🎁', requiresFaction: false,
    shortDesc: '全场彩球套?壳洗牌（2回合）',
    fullDesc: '所有彩球与黑8套?黑壳并随机换位（2回合免首碰错球犯规），进袋瞬间揭晓真身！',
  },
  {
    id: 'airdrop_balls', name: '空投球雨', cost: 5, category: 'chaos', catLabel: '球数暴走',
    target: 'none', icon: '🪂', requiresFaction: true,
    shortDesc: '天降5颗敌方★球',
    fullDesc: '定花色后可用：在桌心空投5颗敌方★彩球，强行打断对手赛点！',
  },
  {
    id: 'paint_bomb', name: '油漆炸弹', cost: 5, category: 'chaos', catLabel: '规则掀桌',
    target: 'paint_bomb', icon: '🎨', requiresFaction: true,
    shortDesc: '圈内己球永久刷成敌球',
    fullDesc: '定花色后可用：投掷大油漆弹，将圈内所有己方彩球永久刷漆变为敌球（忽略黑8/白球/金球）。',
  },
  {
    id: 'swap_factions', name: '乾坤大挪移', cost: 8, category: 'chaos', catLabel: '规则掀桌',
    target: 'none', icon: '☯️', requiresFaction: true,
    shortDesc: '永久互换双方花色',
    fullDesc: '定花色后可用：永久互换你与对手的阵营归属（纯色 ⇄ 花色）。',
  },
  {
    id: 'wash_hands', name: '金盆洗手', cost: 8, category: 'chaos', catLabel: '终极掀桌',
    target: 'none', icon: '🧼', requiresFaction: true,
    shortDesc: '全己球刷敌进赛点 · 补偿对手',
    fullDesc: '定花色且本回合未击球时可用：失去出杆权，全部己球刷成敌球进赛点！送对手自由球+抽2牌+下轮全牌-2费。',
  },
  {
    id: 'chaos_lottery', name: '疯癫大乐透', cost: 10, category: 'chaos', catLabel: '神话狂欢',
    target: 'none', icon: '🎰', requiresFaction: false,
    shortDesc: '逐张翻开并释放5张随机牌',
    fullDesc: '10费终极狂欢！像炉石尤格萨隆一样逐张翻开并免费释放5张不重复随机卡牌（物理大招不限数量，前一张停球再翻下一张）！',
  },

  // 【三、万宁离谱杆法与搞心态系（11张）】
  {
    id: 'cue_brake', name: '科目二急刹', cost: 1, category: 'cue', catLabel: '母球形态',
    target: 'none', icon: '🛑', requiresFaction: false,
    shortDesc: '母球撞球刹车 + 抽1牌',
    fullDesc: '抽1张牌；本杆白球首撞第一颗球传完动量后，原地瞬间刹死清零速度与自旋，防洗袋神技！',
  },
  {
    id: 'pickpocket', name: '空手套白狼', cost: 2, category: 'troll', catLabel: '搞心态',
    target: 'none', icon: '🦝', requiresFaction: false,
    shortDesc: '偷对手随机1张手牌',
    fullDesc: '对手手牌不为空时可用：直接从对手手中偷走1张随机手牌塞进自己手里！',
  },
  {
    id: 'copy_homework', name: '抄作业', cost: 2, category: 'troll', catLabel: '搞心态',
    target: 'dynamic', icon: '📋', requiresFaction: false,
    shortDesc: '免费复制敌方上回合末张明牌',
    fullDesc: '当对手上回合打出过非暗谋牌（不含大乐透/抄作业）时可用：仅需2费直接复制并释放该张卡牌（需选点则由你自选）！',
  },
  {
    id: 'freeze_balls', name: '定身术', cost: 2, category: 'troll', catLabel: '搞心态',
    target: 'freeze_balls', icon: '🧊', requiresFaction: true,
    shortDesc: '冻住≤3敌球1回合（至少留1球）',
    fullDesc: '定花色且非盲盒期间可用：点选最多3颗敌方彩球冻住至对手下回合结束（至少留1颗未冻敌球），冻球钉死不动且无法进袋！',
  },
  {
    id: 'cue_bowling', name: '巨人保龄球', cost: 3, category: 'cue', catLabel: '母球形态',
    target: 'none', icon: '🎳', requiresFaction: false,
    shortDesc: '母球变巨无霸碾压 · 免普通洗袋',
    fullDesc: '本杆白球膨胀2.2倍巨型重球碾压前行，且无法掉入普通球袋和地洞（黑洞仍吸）。',
  },
  {
    id: 'timid_eight', name: '胆小黑 8', cost: 3, category: 'troll', catLabel: '搞心态',
    target: 'none', icon: '😱', requiresFaction: false,
    shortDesc: '黑8见球就逃避袋（2轮）',
    fullDesc: '持续2轮：黑8受惊，有球靠近时自动逃跑避袋（双方同入黑8赛点时自动解除且禁打）。',
  },
  {
    id: 'bloat_enemy', name: '良子大胃袋', cost: 3, category: 'troll', catLabel: '搞心态',
    target: 'none', icon: '🎈', requiresFaction: true,
    shortDesc: '敌球吃撑1.4倍卡住袋口',
    fullDesc: '定花色后可用，持续至对手下回合结束：敌方彩球吃成良子大胃袋膨胀1.4倍，撞普通袋口/地洞弹回（黑洞仍吸）。',
  },
  {
    id: 'cue_twin', name: '影分身之术', cost: 5, category: 'cue', catLabel: '母球形态',
    target: 'none', icon: '👥', requiresFaction: false,
    shortDesc: '分裂2幻影 · 未进袋各白送1杆',
    fullDesc: '本杆白球首撞分裂出2颗幻影白球冲撞；停球后未掉袋的幻影留在桌上，当回合各免费追加击打1杆（免洗袋、不算过热、遵守首碰规则）！',
  },
  {
    id: 'cue_magnet', name: '爱的魔力吸', cost: 4, category: 'cue', catLabel: '母球形态',
    target: 'none', icon: '🧲', requiresFaction: false,
    shortDesc: '首撞吸周围己球奔向近袋',
    fullDesc: '本杆白球首撞瞬间引爆0.68秒强磁脉冲，将周围225px内己方彩球与金球强行拉向最近开放球袋！',
  },
  {
    id: 'cue_shovel', name: '万宁大铁锹', cost: 6, category: 'cue', catLabel: '母球形态',
    target: 'none', icon: '🪓', requiresFaction: false,
    shortDesc: '首撞拍碎≤3己球 + 暴力铲飞',
    fullDesc: '本杆白球首撞瞬间沿入射方向炸开超强冲击扇形：扇内最多3颗己球当场拍碎算进球，其余群球被猛烈轰飞！',
  },
  {
    id: 'star_laser', name: '歼星激光', cost: 7, category: 'troll', catLabel: '离谱大招',
    target: 'star_laser', icon: '⚡', requiresFaction: true,
    shortDesc: '白球射细激光·3折反弹收割≤4',
    fullDesc: '定花色后可用：从白球选方向射出细激光，撞库边反射3次！光束内最多4颗己球合法进袋，敌球向两侧炸飞（绕过黑8/白球/金球）。',
  },
  {
    id: 'double_cast', name: '买一送一', cost: 4, category: 'troll', catLabel: '联动增幅',
    target: 'none', icon: '🪞', requiresFaction: false,
    shortDesc: '下张牌打出后送0费复制品',
    fullDesc: '激活买一送一：本回合你打出的下一张手牌生效后，立刻送你1张本回合0费临时复制品（可重选目标/打完一杆再用，回合结束消失）！',
  },
  {
    id: 'egg_enemy', name: '滚蛋吧！', cost: 3, category: 'troll', catLabel: '搞心态',
    target: 'none', icon: '🥚', requiresFaction: true,
    shortDesc: '敌球变摇摆鸡蛋（2个敌回合）',
    fullDesc: '定花色且非盲盒可用，持续2个敌方回合：对手全部彩球变成鸡蛋！撞击蛋侧偏折、滚动S型蛇皮扭动、横撞普通袋口易磕弹（黑洞无视）。',
  },
  {
    id: 'cue_gatling', name: '加特林母球', cost: 7, category: 'cue', catLabel: '母球形态',
    target: 'none', icon: '🔫', requiresFaction: false,
    shortDesc: '出杆连射5发幽灵弹丸扫射开路',
    fullDesc: '本杆出杆瞬间，除白球正常行进外，从发射点沿瞄准线哒哒哒连射5发高速幽灵弹丸扫障补刀（免洗袋、不计过热、弹2次消散）！',
  },

  // 【四、赌场豪赌与公共争夺系（4张）】
  {
    id: 'loan_shark', name: '高利贷', cost: 0, category: 'gamble', catLabel: '赌场豪赌',
    target: 'none', icon: '💸', requiresFaction: false,
    shortDesc: '+3💎 +1🃏 · 未进球塞3己球',
    fullDesc: '立刻+3临时费并抽1牌；若本回合结束前未再打进≥1颗合法目标球，桌心塞入3颗己球！',
  },
  {
    id: 'roulette_coin', name: '轮盘硬币', cost: 1, category: 'gamble', catLabel: '赌场豪赌',
    target: 'none', icon: '🪙', requiresFaction: false,
    shortDesc: '50%+4💎+1🃏 / 50%塞2己球',
    fullDesc: '抛硬币：正面+4临时费抽1牌；反面桌心立刻刷出2颗己方彩球！',
  },
  {
    id: 'gold_ball', name: '财神金球', cost: 1, category: 'gamble', catLabel: '公共争夺',
    target: 'gold_ball', icon: '🌕', requiresFaction: false,
    shortDesc: '召中立金球 · 进袋+3💎+2🃏',
    fullDesc: '在远离袋口(≥145px)与白球(≥180px)空位召1颗中立金球（合法目标不计清台）：谁打进袋立刻+3费+2牌并连杆！',
  },
  {
    id: 'call_pocket', name: '叫袋梭哈', cost: 2, category: 'gamble', catLabel: '赌场豪赌',
    target: 'call_pocket', icon: '🎯', requiresFaction: false,
    shortDesc: '押袋中+4💎+2🃏 / 失送敌+2💎+1🃏',
    fullDesc: '选1个袋押注，下杆进合法目标球入该袋+4费+2牌，落空则对手下轮+2费+1牌。',
  },

  // 【五、统一 2 费「暗谋（奥秘）」系（6张）】
  {
    id: 'secret_counter', name: '截胡反制', cost: 2, category: 'secret', catLabel: '暗谋·牌面',
    target: 'none', icon: '🚫', requiresFaction: false, secretKind: 'card', priority: 1,
    shortDesc: '暗谋：抵消对手下张牌',
    fullDesc: '暗谋：抵消对手打出的下一张技能卡（含暗谋），对手照常扣费。',
  },
  {
    id: 'secret_watch', name: '坐山观虎', cost: 2, category: 'secret', catLabel: '暗谋·牌面',
    target: 'none', icon: '🐯', requiresFaction: false, secretKind: 'card', priority: 2,
    shortDesc: '暗谋：敌出≥4费牌 → 抽2+下轮2💎',
    fullDesc: '暗谋：对手打出≥4费卡牌时，布雷方立刻抽2牌且下回合+2临时费。',
  },
  {
    id: 'secret_swap', name: '移花接木', cost: 2, category: 'secret', catLabel: '暗谋·桌面',
    target: 'none', icon: '🎭', requiresFaction: true, secretKind: 'table', priority: 3,
    shortDesc: '暗谋：敌首撞己球 → 调包换位',
    fullDesc: '定花色后可用暗谋：对手白球首撞其真实己球瞬间，与布雷方随机彩球互换坐标（保动量、免首碰犯规）。',
  },
  {
    id: 'secret_weld', name: '临时焊袋', cost: 2, category: 'secret', catLabel: '暗谋·桌面',
    target: 'none', icon: '🔒', requiresFaction: false, secretKind: 'table', priority: 4,
    shortDesc: '暗谋：铁板弹回敌将进的球',
    fullDesc: '暗谋：对手己球、黑8或金球即将落袋瞬间弹出铁板，按安全方向弹回台面！',
  },
  {
    id: 'secret_matryoshka', name: '套娃诅咒', cost: 2, category: 'secret', catLabel: '暗谋·桌面',
    target: 'none', icon: '🪆', requiresFaction: true, secretKind: 'table', priority: 5,
    shortDesc: '暗谋：敌进己球 → 桌心爆2敌球',
    fullDesc: '定花色后可用暗谋：对手打进其己方彩球时触发，桌心立刻爆出2颗全新敌方★球！',
  },
  {
    id: 'secret_interrupt', name: '顺水推舟', cost: 2, category: 'secret', catLabel: '暗谋·桌面',
    target: 'none', icon: '🛑', requiresFaction: false, secretKind: 'table', priority: 6,
    shortDesc: '暗谋：打断对手连杆 + 抽1牌',
    fullDesc: '暗谋：对手进球即将返还出杆权连杆时，强行打断连杆，布雷方抽1牌！',
  },
];

export const CARD_MAP = Object.fromEntries(CARD_DEFS.map(c => [c.id, c]));

// =========================================================================
// PURE STATE QUERIES (NO GLOBAL STATE)
// =========================================================================
export function getOpponent(side) {
  return side === 'p1' ? 'p2' : 'p1';
}

export function isOpenTable(state) {
  return !state.sides.p1.faction || !state.sides.p2.faction;
}

export function factionLabel(faction) {
  if (faction === 'solid') return '纯色';
  if (faction === 'stripe') return '花色';
  return '未定';
}

export function sideLabel(state, side) {
  if (state.playerNames && state.playerNames[side]) return state.playerNames[side];
  if (state.mode === 'pve') return side === 'p1' ? '玩家' : 'AI';
  return side === 'p1' ? 'P1' : 'P2';
}

export function getPlayBounds(state) {
  if (state && state.shrink && state.shrink.roundsLeft > 0) {
    const insetX = Math.round(CONST.BASE_WIDTH * 0.11);
    const insetY = Math.round(CONST.BASE_HEIGHT * 0.11);
    return {
      left: CONST.BASE_LEFT + insetX,
      right: CONST.BASE_RIGHT - insetX,
      top: CONST.BASE_TOP + insetY,
      bottom: CONST.BASE_BOTTOM - insetY,
      width: CONST.BASE_WIDTH - insetX * 2,
      height: CONST.BASE_HEIGHT - insetY * 2,
      shrunk: true,
    };
  }
  return {
    left: CONST.BASE_LEFT,
    right: CONST.BASE_RIGHT,
    top: CONST.BASE_TOP,
    bottom: CONST.BASE_BOTTOM,
    width: CONST.BASE_WIDTH,
    height: CONST.BASE_HEIGHT,
    shrunk: false,
  };
}

export function getStandardPockets(state) {
  const b = getPlayBounds(state);
  const cx = CONST.TABLE_CX;
  const cr = CONST.CORNER_POCKET_R;
  const sr = CONST.SIDE_POCKET_R;
  return [
    { uid: 'p0', id: 0, isHole: false, name: '左上袋', x: b.left + 3, y: b.top + 3, r: cr, corner: true },
    { uid: 'p1', id: 1, isHole: false, name: '中上袋', x: cx, y: b.top - 2, r: sr, corner: false },
    { uid: 'p2', id: 2, isHole: false, name: '右上袋', x: b.right - 3, y: b.top + 3, r: cr, corner: true },
    { uid: 'p3', id: 3, isHole: false, name: '左下袋', x: b.left + 3, y: b.bottom - 3, r: cr, corner: true },
    { uid: 'p4', id: 4, isHole: false, name: '中下袋', x: cx, y: b.bottom + 2, r: sr, corner: false },
    { uid: 'p5', id: 5, isHole: false, name: '右下袋', x: b.right - 3, y: b.bottom - 3, r: cr, corner: true },
  ];
}

export function getAllPockets(state) {
  const std = getStandardPockets(state);
  if (!state || !state.moleHoles || state.moleHoles.length === 0) return std;
  const holes = state.moleHoles.map((h, idx) => ({
    uid: `h${h.id}`,
    id: h.id,
    isHole: true,
    kind: h.kind || 'mole',
    name: h.kind === 'crater' ? `陨石坑#${idx + 1}` : `地洞#${idx + 1}`,
    x: h.x,
    y: h.y,
    r: h.r,
    usesLeft: h.usesLeft,
    maxUses: h.maxUses,
    owner: h.owner,
  }));
  return std.concat(holes);
}

export function findPocketByUid(state, uid) {
  return getAllPockets(state).find(p => p.uid === uid) || null;
}

export function isSnookerActive(state) {
  return !!(state && state.snookerTable && state.snookerTable.roundsLeft > 0);
}

export function getEffectiveBaseBallRadius(state) {
  return isSnookerActive(state) ? CONST.BALL_R * CONST.SNOOKER_BALL_SCALE : CONST.BALL_R;
}

export function getPocketCaptureRadius(state, pocket) {
  const snookerScale = isSnookerActive(state) ? CONST.SNOOKER_POCKET_SCALE : 1;
  const base = pocket.r * snookerScale;
  return (state && state.blackHolePartyTurn) ? base * 1.95 : base;
}

export function isFrozenBall(state, ball) {
  if (!ball || !state || !state.frozenBalls || state.frozenBalls.length === 0) return false;
  return state.frozenBalls.some(f => f.ballId === ball.id);
}

export function getActiveShooterBall(state) {
  if (!state) return null;
  if (state.pendingPhantomCues && state.pendingPhantomCues.length > 0) {
    return state.pendingPhantomCues[0];
  }
  return getCueBall(state);
}

export function canShootNow(state) {
  if (!state) return false;
  return state.shotsRemaining > 0 || (Array.isArray(state.pendingPhantomCues) && state.pendingPhantomCues.length > 0);
}

export function getBallOwner(state, ball) {
  if (!ball || ball.type !== 'object' || !state) return ball ? ball.type : null;
  if (isOpenTable(state)) return null;
  return state.sides.p1.faction === ball.faction ? 'p1' : 'p2';
}

export function getCueBall(state) {
  return state ? state.balls.find(b => b.type === 'cue') : null;
}

export function getEightBall(state) {
  return state ? state.balls.find(b => b.type === 'eight') : null;
}

export function getGoldBall(state) {
  return state ? state.balls.find(b => b.type === 'gold_ball' && !b.pocketed) : null;
}

export function getRemainingOwnBalls(state, side) {
  if (!state) return [];
  const fac = state.sides[side].faction;
  if (!fac) return state.balls.filter(b => !b.pocketed && b.type === 'object');
  return state.balls.filter(b => !b.pocketed && b.type === 'object' && b.faction === fac);
}

export function getRemainingOwnCount(state, side) {
  if (!state) return 0;
  const s = state.sides && state.sides[side];
  if (s && typeof s.remainingOwnCount === 'number') return s.remainingOwnCount;
  return getRemainingOwnBalls(state, side).length;
}

export function isMatchPoint(state, side) {
  if (!state || isOpenTable(state)) return false;
  return getRemainingOwnCount(state, side) === 0;
}

export function isBothMatchPoint(state) {
  return isMatchPoint(state, 'p1') && isMatchPoint(state, 'p2');
}

export function getActiveBallCount(state) {
  if (!state) return 0;
  return state.balls.filter(b => !b.pocketed).length;
}

export function getEffectiveCardCost(state, side, cardDef, isBonus = false) {
  if (isBonus) return 0;
  if (!state) return cardDef.cost;
  const s = state.sides[side];
  return Math.max(0, cardDef.cost - (s.turnCardDiscount || 0));
}

export function isBloatedBall(state, ball) {
  if (!state || !state.bloatDebuff || ball.type !== 'object') return false;
  return getBallOwner(state, ball) === state.bloatDebuff.targetSide;
}

export function isEggBall(state, ball) {
  if (!state || !state.eggDebuff || state.eggDebuff.turnsLeft <= 0) return false;
  if (!ball || ball.pocketed || ball.type !== 'object') return false;
  // Blind Box privacy redline: never reveal egg identity while masked!
  if (isMaskedBall(state, ball)) return false;
  return getBallOwner(state, ball) === state.eggDebuff.targetSide;
}

export function isPowderKegBall(state, ball) {
  if (!ball || !state || !state.powderKegs || state.powderKegs.length === 0) return false;
  return state.powderKegs.some(k => k.ballId === ball.id);
}

export function isFrenzyRound(state) {
  return !!(state && (state.roundNumber || 1) >= CONST.FRENZY_START_ROUND);
}

export function isMaskedBall(state, ball) {
  return !!(state && state.blindBox && state.blindBox.turnsLeft > 0 && ball && ball.masked && !ball.pocketed);
}

export function getBallMass(state, ball) {
  if (ball.type === 'cue' && state && state.activeCueCard === 'cue_bowling') {
    return 8.5;
  }
  if (isBloatedBall(state, ball)) return 1.5;
  return 1.0;
}
