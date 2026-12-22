// Procedural Web Audio Synthesizer (Zero External Assets, Crisp Billiards + Card Tavern Audio)

export function createSfx() {
  let ctx = null;
  let enabled = true;
  let lastClackAt = 0;
  let lastRailAt = 0;

  function ensure() {
    if (!enabled) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) ctx = new AC();
    }
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  return {
    get enabled() { return enabled; },
    set enabled(v) { enabled = !!v; },
    ensure,

    playCueHit(power = 0.7) {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(165 + power * 195, now);
      osc.frequency.exponentialRampToValueAtTime(46, now + 0.08);
      gain.gain.setValueAtTime(0.32 * Math.max(0.26, power), now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.095);
    },

    playBallClack(intensity = 0.5) {
      const t = performance.now();
      if (t - lastClackAt < 22) return;
      lastClackAt = t;
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const v = Math.min(1, Math.max(0.08, intensity));
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1950 + Math.random() * 650, now);
      osc.frequency.exponentialRampToValueAtTime(640, now + 0.03);
      gain.gain.setValueAtTime(0.2 * v, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.036);
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.04);
    },

    playRail(boing = false) {
      const t = performance.now();
      if (!boing && t - lastRailAt < 30) return;
      lastRailAt = t;
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = boing ? 'sine' : 'triangle';
      if (boing) {
        osc.frequency.setValueAtTime(220, now);
        osc.frequency.exponentialRampToValueAtTime(680, now + 0.11);
      } else {
        osc.frequency.setValueAtTime(125, now);
        osc.frequency.exponentialRampToValueAtTime(44, now + 0.06);
      }
      gain.gain.setValueAtTime(boing ? 0.22 : 0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (boing ? 0.12 : 0.07));
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.13);
    },

    playPocket() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      [480, 620, 840].forEach((f, idx) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, now + idx * 0.042);
        gain.gain.setValueAtTime(0.14, now + idx * 0.042);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.042 + 0.15);
        osc.connect(gain).connect(c.destination);
        osc.start(now + idx * 0.042); osc.stop(now + idx * 0.042 + 0.16);
      });
    },

    playShieldBounce() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      [330, 520, 780].forEach((f, i) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, now + i * 0.035);
        osc.frequency.exponentialRampToValueAtTime(f * 1.25, now + i * 0.035 + 0.16);
        gain.gain.setValueAtTime(0.18, now + i * 0.035);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.035 + 0.18);
        osc.connect(gain).connect(c.destination);
        osc.start(now + i * 0.035); osc.stop(now + i * 0.035 + 0.2);
      });
    },

    playCard() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(420, now);
      osc.frequency.exponentialRampToValueAtTime(840, now + 0.09);
      gain.gain.setValueAtTime(0.15, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.13);
    },

    playCoin() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      [987, 1318, 1760].forEach((f, i) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, now + i * 0.055);
        gain.gain.setValueAtTime(0.16, now + i * 0.055);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.055 + 0.18);
        osc.connect(gain).connect(c.destination);
        osc.start(now + i * 0.055); osc.stop(now + i * 0.055 + 0.19);
      });
    },

    playLaser() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(1040, now);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.36);
      gain.gain.setValueAtTime(0.24, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.4);
    },

    playSnowball() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(320, now);
      osc.frequency.exponentialRampToValueAtTime(120, now + 0.22);
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.26);
    },

    playInflate() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(160, now);
      osc.frequency.exponentialRampToValueAtTime(520, now + 0.22);
      gain.gain.setValueAtTime(0.2, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.26);
    },

    playPortal() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      [340, 680, 1020].forEach((f, i) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, now + i * 0.04);
        osc.frequency.exponentialRampToValueAtTime(f * 1.4, now + i * 0.04 + 0.14);
        gain.gain.setValueAtTime(0.15, now + i * 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.04 + 0.16);
        osc.connect(gain).connect(c.destination);
        osc.start(now + i * 0.04); osc.stop(now + i * 0.04 + 0.18);
      });
    },

    playBurrow() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      [140, 185, 130, 220].forEach((f, i) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(f, now + i * 0.055);
        gain.gain.setValueAtTime(0.1, now + i * 0.055);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.055 + 0.065);
        osc.connect(gain).connect(c.destination);
        osc.start(now + i * 0.055); osc.stop(now + i * 0.055 + 0.075);
      });
    },

    playExplosion() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(150, now);
      osc.frequency.exponentialRampToValueAtTime(28, now + 0.36);
      gain.gain.setValueAtTime(0.3, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.4);
    },

    playTrap() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      [620, 440, 880].forEach((f, i) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(f, now + i * 0.065);
        gain.gain.setValueAtTime(0.16, now + i * 0.065);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.065 + 0.16);
        osc.connect(gain).connect(c.destination);
        osc.start(now + i * 0.065); osc.stop(now + i * 0.065 + 0.17);
      });
    },

    playEnd(win) {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const notes = win ? [523, 659, 784, 1046] : [440, 392, 349, 261];
      notes.forEach((f, i) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, now + i * 0.11);
        gain.gain.setValueAtTime(0.18, now + i * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.11 + 0.25);
        osc.connect(gain).connect(c.destination);
        osc.start(now + i * 0.11); osc.stop(now + i * 0.11 + 0.27);
      });
    },

    playShatter() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      [1280, 920, 1650, 640].forEach((f, i) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, now + i * 0.022);
        osc.frequency.exponentialRampToValueAtTime(f * 0.45, now + i * 0.022 + 0.09);
        gain.gain.setValueAtTime(0.18, now + i * 0.022);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.022 + 0.1);
        osc.connect(gain).connect(c.destination);
        osc.start(now + i * 0.022); osc.stop(now + i * 0.022 + 0.11);
      });
    },

    playTornado() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(110, now);
      osc.frequency.exponentialRampToValueAtTime(340, now + 0.28);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.55);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.58);
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.6);
    },

    playFreeze() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      [1180, 1560, 2090].forEach((f, i) => {
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(f, now + i * 0.04);
        gain.gain.setValueAtTime(0.14, now + i * 0.04);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.04 + 0.18);
        osc.connect(gain).connect(c.destination);
        osc.start(now + i * 0.04); osc.stop(now + i * 0.04 + 0.19);
      });
    },

    playGatling() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(520 + Math.random() * 140, now);
      osc.frequency.exponentialRampToValueAtTime(110, now + 0.045);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.055);
    },

    playMeteor() {
      const c = ensure(); if (!c) return;
      const now = c.currentTime;
      const osc = c.createOscillator();
      const gain = c.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(210, now);
      osc.frequency.exponentialRampToValueAtTime(24, now + 0.42);
      gain.gain.setValueAtTime(0.32, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);
      osc.connect(gain).connect(c.destination);
      osc.start(now); osc.stop(now + 0.46);
    },

    playByName(name) {
      if (!name) return;
      const map = {
        coin: () => this.playCoin(),
        inflate: () => this.playInflate(),
        portal: () => this.playPortal(),
        explosion: () => this.playExplosion(),
        laser: () => this.playLaser(),
        trap: () => this.playTrap(),
        card: () => this.playCard(),
        shield: () => this.playShieldBounce(),
        snowball: () => this.playSnowball(),
        shatter: () => this.playShatter(),
        tornado: () => this.playTornado(),
        freeze: () => this.playFreeze(),
        gatling: () => this.playGatling(),
        meteor: () => this.playMeteor(),
      };
      if (map[name]) map[name]();
    },
  };
}
