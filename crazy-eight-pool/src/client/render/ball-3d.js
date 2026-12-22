// Canvas 2D Quaternion 3D Rolling Sphere Renderer (Classic 2D QQ Billiards Pro-Cup Ball Feel!)
// Uses strict Right-Handed coordinates (X=right, Y=screen-up, Z=out of screen toward camera).

export function quatNormalize(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  q[0] /= l; q[1] /= l; q[2] /= l; q[3] /= l;
  return q;
}

export function quatMul(a, b) {
  return [
    a[0] * b[0] - a[1] * b[1] - a[2] * b[2] - a[3] * b[3],
    a[0] * b[1] + a[1] * b[0] + a[2] * b[3] - a[3] * b[2],
    a[0] * b[2] - a[1] * b[3] + a[2] * b[0] + a[3] * b[1],
    a[0] * b[3] + a[1] * b[2] - a[2] * b[1] + a[3] * b[0],
  ];
}

// Integrate unit quaternion by Right-Handed angular velocity (wx, wy, wz) over dtTicks
export function quatStepOmega(q, wx, wy, wz, dtTicks) {
  const wMag = Math.hypot(wx, wy, wz);
  if (wMag < 1e-5) return q;
  const halfAngle = 0.5 * wMag * dtTicks;
  const s = Math.sin(halfAngle) / wMag;
  const dq = [Math.cos(halfAngle), wx * s, wy * s, wz * s];
  return quatNormalize(quatMul(dq, q));
}

export function quatRotateVec(q, v) {
  const [w, x, y, z] = q;
  const [vx, vy, vz] = v;
  // t = 2 * (q_xyz × v)
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

// Deterministic initial orientation per ball id so rack looks organic yet crisp
function makeInitialQuat(ball) {
  if (ball.type === 'cue' || ball.type === 'eight' || ball.type === 'gold_ball') {
    return [1, 0, 0, 0];
  }
  const s = (ball.id * 2.399963) % (Math.PI * 2);
  const a1 = s * 0.45;
  const a2 = ((ball.id * 1.17) % 1.4) - 0.7;
  const q1 = [Math.cos(a1 / 2), 0, 0, Math.sin(a1 / 2)];
  const q2 = [Math.cos(a2 / 2), Math.sin(a2 / 2), 0, 0];
  return quatNormalize(quatMul(q1, q2));
}

const CUE_PRO_DOTS = [
  [1, 0, 0], [-1, 0, 0],
  [0, 1, 0], [0, -1, 0],
  [0, 0, 1], [0, 0, -1],
];

export const STRIPE_CAP_HALF_ANGLE = 0.90; // ~51.5 deg polar cap -> bold recognizable stripe at every 3D angle!

/**
 * Exact visible front-hemisphere (z >= 0) boundary polygon of a spherical polar cap
 * { p in S^2 : p · axis >= cos(capHalfAngleRad) }, returned in normalized ball coords ([-1, 1], RH +Y up).
 * Returns null if the cap lies entirely on the back hemisphere.
 *
 * Fixes the classic back-hemisphere rim wrap bug where projecting pz < 0 vertices onto
 * the unit silhouette caused caps with -sin(a) < nz < -cos(a) to wrap around (0,0) and paint the whole ball white.
 */
export function computeSphericalCapPolygon(axis, capHalfAngleRad = STRIPE_CAP_HALF_ANGLE, steps = 28) {
  const [nx, ny, nz] = axis;
  const cosA = Math.cos(capHalfAngleRad);
  const sinA = Math.sin(capHalfAngleRad);

  // Case 1: Entire cap lies strictly on back hemisphere (z <= 0)
  if (nz <= -sinA + 1e-6) return null;

  // Case 2: Entire cap lies strictly on front hemisphere (z >= 0) -> closed projected ellipse
  if (nz >= sinA - 1e-6) {
    let tx, ty, tz;
    if (Math.abs(nx) < 0.8) {
      tx = 0; ty = -nz; tz = ny;
    } else {
      tx = nz; ty = 0; tz = -nx;
    }
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    const bx2 = ny * tz - nz * ty;
    const by2 = nz * tx - nx * tz;

    const pts = [];
    for (let i = 0; i < steps; i++) {
      const phi = (i / steps) * Math.PI * 2;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      pts.push([
        cosA * nx + sinA * (cp * tx + sp * bx2),
        cosA * ny + sinA * (cp * ty + sp * by2),
      ]);
    }
    return pts;
  }

  // Case 3: Cap crosses z = 0 horizon at exactly 2 points.
  // Use canonical horizontal orthonormal basis:
  //   h  = (nx/rxy, ny/rxy, 0)
  //   t1 = (-hy, hx, 0)          -> strictly in z = 0 plane
  //   t2 = n × t1 = (-nz*hx, -nz*hy, rxy) -> t2_z = +rxy > 0
  // Then pz(phi) = cosA*nz + sinA*sin(phi)*rxy >= 0 iff phi in [phi0, PI - phi0].
  const rxy = Math.hypot(nx, ny);
  if (rxy < 1e-6) return null;
  const hx = nx / rxy;
  const hy = ny / rxy;
  const t1x = -hy;
  const t1y = hx;
  const t2x = -nz * hx;
  const t2y = -nz * hy;

  const s0 = Math.max(-1, Math.min(1, -(cosA * nz) / (sinA * rxy)));
  const phi0 = Math.asin(s0);
  const phi1 = Math.PI - phi0;

  const pts = [];
  const rimSteps = Math.max(12, Math.round(steps * 0.75));
  for (let i = 0; i <= rimSteps; i++) {
    const phi = phi0 + ((phi1 - phi0) * i) / rimSteps;
    const cp = Math.cos(phi);
    const sp = Math.sin(phi);
    pts.push([
      cosA * nx + sinA * (cp * t1x + sp * t2x),
      cosA * ny + sinA * (cp * t1y + sp * t2y),
    ]);
  }

  // Close along the silhouette unit circle from (theta0 - dTheta) through theta0 to (theta0 + dTheta)
  const theta0 = Math.atan2(hy, hx);
  const dTheta = Math.acos(Math.max(-1, Math.min(1, cosA / rxy)));
  const arcSteps = Math.max(8, Math.round(steps * 0.5));
  for (let i = 1; i < arcSteps; i++) {
    const th = (theta0 - dTheta) + (2 * dTheta * i) / arcSteps;
    pts.push([Math.cos(th), Math.sin(th)]);
  }

  return pts;
}

// Draw one spherical polar cap (for 3D rolling stripes!) onto an already-clipped ball circle
function drawSphericalCap(ctx, bx, by, R, axis, capHalfAngleRad, fillStyle) {
  const pts = computeSphericalCapPolygon(axis, capHalfAngleRad, 28);
  if (!pts || pts.length < 3) return;

  ctx.beginPath();
  ctx.moveTo(bx + pts[0][0] * R, by - pts[0][1] * R);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(bx + pts[i][0] * R, by - pts[i][1] * R);
  }
  ctx.closePath();
  ctx.fillStyle = fillStyle;
  ctx.fill();
}

// Project a local tangent-plane decal (number disc or pro-cup cue dot) with exact 2x2 foreshortening
function drawProjectedDisc(ctx, bx, by, R, q, poleSign, drawFn) {
  const p = quatRotateVec(q, [0, 0, poleSign]);
  if (p[2] <= 0.08) return; // On back hemisphere

  const u = quatRotateVec(q, [poleSign, 0, 0]);
  const v = quatRotateVec(q, [0, 1, 0]);
  const cx = bx + p[0] * R;
  const cy = by - p[1] * R;

  ctx.save();
  ctx.globalAlpha = Math.min(1, (p[2] - 0.08) * 2.8);
  // Exact Jacobian mapping local canvas (dx, dy) -> RH (dx*u - dy*v) -> screen (x, -y)
  ctx.transform(u[0], -u[1], -v[0], v[1], cx, cy);
  drawFn(ctx, R);
  ctx.restore();
}

export function createBall3DTracker() {
  const quats = new Map();
  const prevPos = new Map();

  return {
    reset() {
      quats.clear();
      prevPos.clear();
    },

    update(state, dtSec) {
      if (!state || !state.balls) return;
      const dtTicks = dtSec * 60;
      for (const b of state.balls) {
        if (!quats.has(b.id) || !prevPos.has(b.id)) {
          if (!quats.has(b.id)) quats.set(b.id, makeInitialQuat(b));
          prevPos.set(b.id, { x: b.x, y: b.y });
          continue;
        }
        if (b.pocketed) continue;

        let q = quats.get(b.id);
        const wx = b.wx || 0;
        const wy = b.wy || 0;
        const wz = b.wz || 0;
        const wMag = Math.hypot(wx, wy, wz);

        if (wMag > 1e-4) {
          q = quatStepOmega(q, wx, wy, wz, dtTicks);
        } else {
          // Fallback displacement rolling (for overpass / interpolated frames)
          const prev = prevPos.get(b.id);
          if (prev) {
            const dx = b.x - prev.x;
            const dy = b.y - prev.y;
            const d = Math.hypot(dx, dy);
            if (d > 0.01 && d < 90) {
              const R = b.r || 12.5;
              q = quatStepOmega(q, dy / R, dx / R, 0, 1);
            }
          }
        }
        quats.set(b.id, q);
        prevPos.set(b.id, { x: b.x, y: b.y });
      }
    },

    getQuat(ball) {
      if (!prevPos.has(ball.id)) {
        prevPos.set(ball.id, { x: ball.x, y: ball.y });
      }
      if (!quats.has(ball.id)) {
        const q = makeInitialQuat(ball);
        quats.set(ball.id, q);
        return q;
      }
      return quats.get(ball.id);
    },

    draw3DBallSurface(ctx, state, b, bx, by, drawR, animTime, masked, timid) {
      const q = this.getQuat(b);

      if (masked) {
        const mg = ctx.createRadialGradient(bx - drawR * 0.3, by - drawR * 0.3, 2, bx, by, drawR);
        mg.addColorStop(0, '#312e81');
        mg.addColorStop(0.6, '#1e1b4b');
        mg.addColorStop(1, '#09071a');
        ctx.fillStyle = mg;
        ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);
      } else if (b.type === 'gold_ball') {
        const gg = ctx.createRadialGradient(bx - drawR * 0.3, by - drawR * 0.3, 2, bx, by, drawR);
        gg.addColorStop(0, '#fef9c3');
        gg.addColorStop(0.45, '#fbbf24');
        gg.addColorStop(1, '#b45309');
        ctx.fillStyle = gg;
        ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);
        // Rolling gold emblem on both poles
        for (const sign of [1, -1]) {
          drawProjectedDisc(ctx, bx, by, drawR, q, sign, (c, R) => {
            c.beginPath();
            c.arc(0, 0, R * 0.5, 0, Math.PI * 2);
            c.fillStyle = 'rgba(255, 251, 235, 0.85)';
            c.fill();
            c.fillStyle = '#78350f';
            c.font = `900 ${Math.round(R * 0.85)}px sans-serif`;
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText('¥', 0, 0.5);
          });
        }
      } else if (b.style === 'stripe') {
        // Colored base + 2 exact 3D white polar caps => crisp rolling equatorial stripe band at every angle!
        ctx.fillStyle = b.color;
        ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);
        const capAxis = quatRotateVec(q, [0, 1, 0]);
        drawSphericalCap(ctx, bx, by, drawR, capAxis, STRIPE_CAP_HALF_ANGLE, '#f8fafc');
        drawSphericalCap(ctx, bx, by, drawR, [-capAxis[0], -capAxis[1], -capAxis[2]], STRIPE_CAP_HALF_ANGLE, '#f8fafc');
      } else if (b.style === 'cue') {
        ctx.fillStyle = state.activeCueCard === 'cue_bowling' ? '#e2e8f0' : '#f8fafc';
        ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);

        if (state.activeCueCard === 'cue_bowling') {
          drawProjectedDisc(ctx, bx, by, drawR, q, 1, (c, R) => {
            c.fillStyle = '#334155';
            c.beginPath(); c.arc(-R * 0.25, -R * 0.25, R * 0.14, 0, Math.PI * 2); c.fill();
            c.beginPath(); c.arc(R * 0.18, -R * 0.28, R * 0.14, 0, Math.PI * 2); c.fill();
            c.beginPath(); c.arc(-R * 0.04, R * 0.16, R * 0.16, 0, Math.PI * 2); c.fill();
          });
        } else {
          // Pro-Cup 6-dot cue ball: color-coded by active cue form!
          const dotColor =
            state.activeCueCard === 'cue_shovel'
              ? '#f59e0b'
              : state.activeCueCard === 'cue_brake'
                ? '#f97316'
                : state.activeCueCard === 'cue_twin'
                  ? '#06b6d4'
                  : state.activeCueCard === 'cue_magnet'
                    ? '#ec4899'
                    : '#dc2626';
          for (const dir of CUE_PRO_DOTS) {
            const p = quatRotateVec(q, dir);
            if (p[2] <= 0.12) continue;
            const dx = bx + p[0] * drawR;
            const dy = by - p[1] * drawR;
            const scale = Math.max(0.25, p[2]);
            const ang = Math.atan2(-p[1], p[0]);
            ctx.save();
            ctx.translate(dx, dy);
            ctx.rotate(ang);
            ctx.beginPath();
            ctx.ellipse(0, 0, drawR * 0.16 * scale, drawR * 0.16, 0, 0, Math.PI * 2);
            ctx.fillStyle = dotColor;
            ctx.fill();
            ctx.restore();
          }
        }
      } else {
        // Solid colored ball or Black 8
        ctx.fillStyle = b.color;
        ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);
      }

      // 3D-projected tumbling number discs on solid / stripe / Black 8 (unless masked or timid)
      if (!masked && !timid && (b.type === 'object' || b.type === 'eight')) {
        const label = b.isExtra ? '★' : String(b.num);
        for (const sign of [1, -1]) {
          drawProjectedDisc(ctx, bx, by, drawR, q, sign, (c, R) => {
            c.beginPath();
            c.arc(0, 0, R * 0.49, 0, Math.PI * 2);
            c.fillStyle = '#ffffff';
            c.fill();
            c.fillStyle = '#0f172a';
            c.font = `900 ${Math.max(7, Math.round(R * 0.68))}px sans-serif`;
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            c.fillText(label, 0, 0.5);
          });
        }
      }

      // Final 3D glossy overhead parlor lamp specular shading (sits ABOVE rolling markings!)
      const shade = ctx.createRadialGradient(
        bx - drawR * 0.34, by - drawR * 0.34, drawR * 0.08,
        bx, by, drawR * 1.06
      );
      shade.addColorStop(0, 'rgba(255,255,255,0.58)');
      shade.addColorStop(0.28, 'rgba(255,255,255,0.14)');
      shade.addColorStop(0.65, 'rgba(0,0,0,0.04)');
      shade.addColorStop(1, 'rgba(0,0,0,0.52)');
      ctx.fillStyle = shade;
      ctx.fillRect(bx - drawR, by - drawR, drawR * 2, drawR * 2);
    },
  };
}
