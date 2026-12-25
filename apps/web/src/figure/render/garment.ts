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
  /** Hem and edge shading along garment borders. */
  edge: N;
  /** Ribbed elastic bands (waistband, under-bust band, crew-sock ankle cuff). */
  ribbed: N;
  /** Flatlock construction seams and twin-needle coverstitch lines. */
  seam: N;
  /** Soft contact shadow cast onto bare skin immediately outside cloth edges. */
  shadow: N;
}

/**
 * Optional plain training clothes: shorts, socks and, for whoever has or may
 * have a bust, a sports top, toggled on from the studio bar's Bare / Clothed
 * control. Edges are functions of the body, so they stay sharp. `r` is the
 * template position with an arm flag in w; results run from 0 to 1.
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
  const topSdf = min(low, body);
  const sock = float(0.135).sub(y);

  const on = (d: N) => smoothstep(-0.0005, 0.0005, d);
  const line = (d: N, width: number) => exp(d.sub(0.006).div(width).pow(2).negate());
  const wear = topped.mul(trunk);
  const legs = on(shorts).mul(trunk);
  const top = on(topSdf).mul(wear);
  const socks = on(sock);
  const cover = max(max(legs, top), socks);

  const band = max(
    line(waist, 0.0085).mul(on(leg)).mul(trunk),
    max(line(low, 0.008).mul(on(body)), line(body, 0.004).mul(0.3).mul(on(low))).mul(wear),
  );

  // Hem fold and twin-needle coverstitch border along every garment edge.
  const hem = (d: N) =>
    smoothstep(0.0112, 0.0104, d)
      .mul(0.45)
      .add(smoothstep(0.0009, 0, abs(d.sub(0.0108))).mul(0.85));
  const edge = max(
    legs.mul(max(hem(waist.mul(0.45)), hem(leg))),
    max(top.mul(max(hem(low.mul(0.6)), hem(body.mul(1.7)))), socks.mul(hem(sock))),
  );

  // Ribbed elastic bands: 2.6cm shorts waistband, 2.3cm sports-top underband, crew-sock ankle cuff.
  const waistBand = legs.mul(smoothstep(0.027, 0.024, waist));
  const topBand = top.mul(smoothstep(0.024, 0.021, low));
  const sockCuff = socks.mul(smoothstep(0.078, 0.095, y));
  const ribbed = max(max(waistBand, topBand), sockCuff);

  // Flatlock athletic construction seams: outer-thigh & top side seams plus band/hem stitch grooves.
  const sq = (v: N) => v.mul(v);
  const stitch = (d: N, at: number, width: number) => exp(sq(d.sub(at).div(width)).negate());
  const sideLine = exp(sq(z.sub(0.005).div(0.0032)).negate()).mul(smoothstep(0.11, 0.145, x));
  const shortsSide = legs.mul(sideLine).mul(smoothstep(0.025, 0.032, waist));
  const topSide = top.mul(sideLine).mul(smoothstep(0.022, 0.03, low));
  const bandStitch = max(
    legs.mul(max(stitch(waist, 0.0255, 0.0014), stitch(leg, 0.011, 0.0012))),
    top.mul(max(stitch(low, 0.0225, 0.0014), stitch(body, 0.007, 0.0011))),
  );
  const sockWelt = socks.mul(stitch(sock, 0.014, 0.0018));
  const seam = max(max(shortsSide, topSide), max(bandStitch, sockWelt)).clamp(0, 1);

  // Soft 2.5mm contact shadow cast onto bare skin immediately outside every cloth border.
  const cast = (d: N) => smoothstep(-0.0032, 0.0002, d).mul(smoothstep(0.0008, -0.0004, d));
  const shadow = max(max(cast(shorts).mul(trunk), cast(topSdf).mul(wear)), cast(sock)).mul(
    cover.oneMinus(),
  );

  return { cover, socks, band, edge, ribbed, seam, shadow };
}
