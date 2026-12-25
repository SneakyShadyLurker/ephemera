import { type N, tsl } from "./nodes.ts";

const { abs, clamp, exp, float, max, min, mix, smoothstep } = tsl;

/** Union of two shapes with a rounded inner corner. */
function join(a: N, b: N, k: number): N {
  const h = clamp(a.sub(b).div(k).mul(0.5).add(0.5), 0, 1);
  return mix(b, a, h).add(h.mul(h.oneMinus()).mul(k));
}

export interface Garment {
  /** 0 bare skin, 1 cloth. */
  cover: N;
  /** Of the cloth, the socks. */
  socks: N;
  /** Elastic at the waist and the seams, which sinks into soft tissue. */
  band: N;
  edge: N;
}

/**
 * What every figure wears: training shorts, socks and, for whoever has or may
 * have a bust, a sports top. Always on, whatever the card says of clothes.
 * Edges are functions of the body, so they stay sharp. `r` is the template
 * position with an arm flag in w; results run from 0 to 1.
 */
export function garment(r: N, topped: N): Garment {
  const x = abs(r.x);
  const { y, z } = r;
  const front = smoothstep(-0.05, 0.05, z);
  const trunk = smoothstep(0.55, 0.45, r.w);
  // Signed distances in metres, positive inside the cloth.
  const waist = float(0.995).sub(front.mul(0.022)).add(x.mul(0.05)).sub(y);
  const leg = y.sub(0.63).sub(x.sub(0.1).mul(0.12)).sub(front.mul(0.008));
  const shorts = min(waist, leg);
  const low = y.sub(1.108).sub(x.mul(0.04));
  const neck = mix(float(1.345), float(1.322), front).add(x.div(0.09).pow(2).mul(0.02)).sub(y);
  const armhole = mix(float(0.215), float(0.128), smoothstep(1.19, 1.345, y)).sub(x);
  // The neckline runs into the inner edge of the strap, the armhole into the outer one.
  const body = min(min(join(neck, x.sub(0.0735), 0.035), armhole), float(1.478).sub(y));
  const sock = float(0.135).sub(y);
  const on = (d: N) => smoothstep(-0.0005, 0.0005, d);
  const line = (d: N, width: number) => exp(d.sub(0.006).div(width).pow(2).negate());
  const wear = topped.mul(trunk);
  const legs = on(shorts).mul(trunk);
  const top = on(min(low, body)).mul(wear);
  const socks = on(sock);
  const band = max(
    line(waist, 0.0085).mul(on(leg)).mul(trunk),
    max(line(low, 0.008).mul(on(body)), line(body, 0.004).mul(0.3).mul(on(low))).mul(wear),
  );
  const hem = (d: N) =>
    smoothstep(0.0112, 0.0104, d)
      .mul(0.55)
      .add(smoothstep(0.0009, 0, abs(d.sub(0.0108))).mul(0.9));
  const edge = max(
    legs.mul(max(hem(waist.mul(0.45)), hem(leg))),
    max(top.mul(max(hem(low.mul(0.6)), hem(body.mul(1.7)))), socks.mul(hem(sock))),
  );
  return { cover: max(max(legs, top), socks), socks, band, edge };
}
