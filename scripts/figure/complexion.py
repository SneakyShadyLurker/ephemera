# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy==2.5.5", "scipy==1.18.1"]
# ///
"""Bake linear skin material data from the GNM template and independent random fields.

All lengths, including the relief itself, are in millimetres. No photographs,
baked illumination or character data enter these maps. The renderer supplies
the person's colouring, age, build, pose and position in the tiled fields.
"""
from functools import cache
import gzip
import json
from pathlib import Path
import subprocess
import sys

import numpy as np
from scipy.interpolate import LinearNDInterpolator
from scipy.ndimage import gaussian_filter, zoom
from scipy.spatial import cKDTree


ASSETS = Path(__file__).resolve().parents[2] / "apps/web/src/figure/assets"
# Nominal width of the cropped head chart, about 4 UV thousandths per mm.
HEAD = 232
# Modular DataArrayTexture layer resolution (exact power-of-two periodic tiles;
# unpacked into WebGPU 2D texture arrays with native repeat wrap and per-layer mipmaps).
LAYER_SIZE = 2048


def pack_grid(panels):
    """Pack a rows x cols grid of (r, g, b) periodic layers into one linear AVIF sheet."""
    red = np.concatenate([np.concatenate([p[0] for p in row], axis=1) for row in panels], axis=0)
    green = np.concatenate([np.concatenate([p[1] for p in row], axis=1) for row in panels], axis=0)
    blue = np.concatenate([np.concatenate([p[2] for p in row], axis=1) for row in panels], axis=0)
    return red.astype(np.float32), green.astype(np.float32), blue.astype(np.float32)


def bake(directory, name, rgb, quality):
    """Identity matrix, full-range planar GBR. Preserve independent channels."""
    red, green, blue = rgb
    height, width = red.shape
    raw = bytearray(
        f"YUV4MPEG2 W{width} H{height} F1:1 Ip A1:1 C444 XCOLORRANGE=FULL\nFRAME\n".encode()
    )
    for plane in (green, blue, red):
        if plane.shape != (height, width) or not np.isfinite(plane).all():
            raise ValueError(f"Invalid material field for {name}")
        raw.extend(np.clip(plane * 255 + 0.5, 0, 255).astype(np.uint8).tobytes())
    target = directory / f"{name}.avif"
    subprocess.run(
        ["avifenc", "--cicp", "2/2/0", "-r", "full", "-s", "6",
         "-q", str(quality), "-j", "4", "--stdin", str(target)],
        input=raw, check=True, stdout=subprocess.DEVNULL, timeout=180,
    )
    print(f"{name}: {width} x {height}, {target.stat().st_size} bytes", flush=True)


def bell(x, width):
    return np.exp(-((x / width) ** 2))


def smooth(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def noise(rng, size, cells, order=3):
    """Stationary, wrap-safe field. No duplicated row at the tile boundary."""
    grid = rng.standard_normal((cells, cells), dtype=np.float32)
    return zoom(grid, size / cells, order=order, mode="grid-wrap", grid_mode=True)


def soften(field, sigma):
    return gaussian_filter(field, sigma, mode="wrap")


def relief(h, width, surface=None, spread=0.36, contrast=10):
    # Shaders read two signed slopes and a signed recess signal. Row zero
    # is V=0 in the head chart and the top row on repeating body tiles.
    step = width / h.shape[0]

    u, v = ((np.roll(h, -1, axis) - np.roll(h, 1, axis)) * 0.625 for axis in (1, 0))
    if surface is None:
        u /= step
        v /= step
    else:
        # A texel subtends different lengths at the eyelid and on the nose.
        # Measure the metric on the template, smoothing triangle boundaries.
        scale = h.shape[0] / surface[0].shape[0]

        def metric(field):
            return zoom(soften(field, 2), scale, order=1, mode="nearest", grid_mode=True)

        def axis(i):
            tangent = np.stack([np.gradient(p, axis=i) for p in surface])
            length = np.maximum(1e-6, np.linalg.norm(tangent, axis=0))
            return tangent / length, np.clip(length / scale, step * 0.55, step * 1.65)

        du, dx = axis(1)
        dv, dy = axis(0)
        u /= metric(dx)
        v /= metric(dy)
        # The shader combines two unit tangents. Invert their Gram matrix
        # here so even skewed charts give the intended directional slopes.
        # Limit the gain near pinched triangles on the inner lip border.
        cosine = metric(np.clip(np.sum(du * dv, axis=0), -0.8, 0.8))
        area2 = 1 - cosine**2
        u, v = (u - v * cosine) / area2, (v - u * cosine) / area2
    return 0.5 + u, 0.5 + v, 0.5 + contrast * (h - soften(h, spread / step))


def grain(rng, size, width, aspect=0.71, density=1.75, furrow_gain=1.0):
    """A broken network of intersecting furrows between irregular skin plateaus."""
    step = width / size
    # Stretch the cells along local Langer's lines. Two scales of drift rotate and
    # bend neighbouring furrows together instead of embossing a regular grid.
    period = np.array([width, width * aspect], dtype=np.float32)
    tree = cKDTree(rng.random((round(width**2 * density * (aspect / 0.71)), 2)) * period, boxsize=period)
    x = 0.30 * noise(rng, size, round(width / 2.4)) + 0.034 * noise(rng, size, round(width / 0.43))
    y = 0.24 * noise(rng, size, round(width / 2.3)) + 0.030 * noise(rng, size, round(width / 0.45))
    axis = (np.arange(size, dtype=np.float32) + 0.5) * step
    x += axis[None, :]
    y += axis[:, None] * aspect
    h = np.empty_like(x)
    for start in range(0, size, 64):
        rows = slice(start, start + 64)
        d, _ = tree.query(np.stack((x[rows], y[rows]), -1), k=2, workers=3)
        h[rows] = d[..., 1] - d[..., 0]
    furrow = (0.009 * bell(h, 0.085) + 0.004 * bell(h, 0.21)) * furrow_gain
    strength = np.clip(0.8 + 0.46 * noise(rng, size, round(width / 0.94)), 0.12, 1.6)
    return (0.003 * furrow_gain - furrow) * strength + 0.0024 * noise(rng, size, round(width / 0.17), 1)


def follicles(rng, size, width, density, radius, depth, aspect):
    """Pore basins with a low rim. The narrow and wide lobes share one centre."""
    count = round(density * width**2)
    centres = np.zeros((size, size), np.float32)
    np.add.at(centres.ravel(), rng.integers(0, size**2, count), rng.uniform(0.32, 1.15, count))
    s = radius * size / width
    narrow = soften(centres, (s * aspect, s))
    rim = soften(centres, (s * aspect * 1.94, s * 1.94))
    return (rim - narrow) * (2 * np.pi * aspect * s**2 * depth)


def body_relief():
    """Modular 4-layer (4096 x 4096 = 2x2 x 2048) linear body skin micro-relief atlas.

    Unpacked on upload into a 4-layer WebGPU DataArrayTexture (native repeat wrap, zero bleed):
      Layer 0 (top-left):     Supple fine skin (abdomen, chest, neck, flanks, inner limbs)
      Layer 1 (top-right):    Sebaceous dorsal skin (upper/mid back, shoulders, outer glutes)
      Layer 2 (bottom-left):  Follicular limb skin (thighs, shins, calves, forearms, outer arms)
      Layer 3 (bottom-right): Pleated joint/flexor skin (knees, elbows, wrists, ankles, knuckles)
    """
    size = LAYER_SIZE

    # Layer 0: Supple fine torso/inner-limb skin (102.4 mm -> 50 um/texel).
    # Fine horizontal-biased Langer's plateaus with delicate vellus pinprick pores.
    rng0 = np.random.default_rng(8153)
    w0 = 102.4
    h0 = grain(rng0, size, w0, aspect=0.66, density=1.95, furrow_gain=0.86)
    p0 = np.clip(0.84 + 0.28 * noise(rng0, size, 15), 0.28, 1.38)
    h0 += p0 * follicles(rng0, size, w0, 1.15, 0.064, 0.021, 1.15)
    h0 += p0 * follicles(rng0, size, w0, 0.26, 0.118, 0.036, 0.90)
    h0 += 0.0045 * noise(rng0, size, 160) + 0.0022 * noise(rng0, size, 410)
    layer0 = relief(h0, w0, spread=0.38, contrast=9.5)

    # Layer 1: Sebaceous upper-back, shoulder & outer-glute skin (112.64 mm -> 55 um/texel).
    # Slightly thicker plateaus and clustered larger sebaceous pore islands.
    rng1 = np.random.default_rng(18427)
    w1 = 112.64
    h1 = grain(rng1, size, w1, aspect=0.76, density=1.48, furrow_gain=1.08)
    p1 = np.clip(0.82 + 0.36 * noise(rng1, size, 16) + 0.16 * noise(rng1, size, 44), 0.20, 1.55)
    h1 += p1 * follicles(rng1, size, w1, 1.45, 0.082, 0.036, 1.18)
    h1 += p1 * follicles(rng1, size, w1, 0.52, 0.155, 0.072, 0.88)
    h1 += p1 * follicles(rng1, size, w1, 0.16, 0.235, 0.058, 1.14)
    h1 += 0.0075 * noise(rng1, size, 148) + 0.0036 * noise(rng1, size, 360)
    layer1 = relief(h1, w1, spread=0.40, contrast=10.2)

    # Layer 2: Follicular limb skin for thighs, shins, calves, forearms (102.4 mm -> 50 um/texel).
    # Elongated rhombic plateaus + spaced hair-follicle ostia with gentle pilosebaceous rims.
    rng2 = np.random.default_rng(29173)
    w2 = 102.4
    h2 = grain(rng2, size, w2, aspect=0.56, density=1.65, furrow_gain=1.06)
    p2 = np.clip(0.80 + 0.34 * noise(rng2, size, 18), 0.24, 1.45)
    # Discrete hair follicle pits with slightly broader raised rims (~0.25-0.38 mm).
    h2 += p2 * follicles(rng2, size, w2, 0.18, 0.185, 0.068, 1.24)
    h2 += p2 * follicles(rng2, size, w2, 0.44, 0.115, 0.046, 1.18)
    h2 += p2 * follicles(rng2, size, w2, 1.05, 0.068, 0.025, 0.92)
    # Subtle dry stratum-corneum scale facet variation along shins/forearms.
    h2 += 0.0062 * noise(rng2, size, 190) + 0.0032 * noise(rng2, size, 450, order=1)
    layer2 = relief(h2, w2, spread=0.38, contrast=10.5)

    # Layer 3: Pleated joint/flexor skin for knees, elbows, ankles, wrists, knuckles (89.6 mm -> 43.75 um/texel).
    # Deeper domain-warped rhombic & transverse flexion pleats + coarser folded epidermal plateaus.
    rng3 = np.random.default_rng(43913)
    w3 = 89.6
    h3 = grain(rng3, size, w3, aspect=0.62, density=1.28, furrow_gain=1.42)
    axis = (np.arange(size, dtype=np.float32) + 0.5) / size
    u_g = axis[None, :]
    v_g = axis[:, None]
    warp_a = 0.028 * noise(rng3, size, 14) + 0.011 * noise(rng3, size, 40)
    warp_b = 0.022 * noise(rng3, size, 18) + 0.009 * noise(rng3, size, 48)
    # Primary wavy transverse flexion creases + oblique secondary cross-hatch pleats.
    phase_t = (v_g + warp_a) * (2.0 * np.pi * 12.0) + 0.9 * np.sin((u_g + warp_b) * (2.0 * np.pi * 3.0))
    phase_o1 = ((v_g * 9.0 + u_g * 6.0) + warp_b * 7.5) * (2.0 * np.pi)
    phase_o2 = ((v_g * 9.0 - u_g * 6.0) + warp_a * 7.5) * (2.0 * np.pi)
    break3 = np.clip(0.68 + 0.44 * noise(rng3, size, 26), 0.16, 1.32)
    pleat_t = -0.026 * bell(np.sin(phase_t * 0.5), 0.23) * break3
    pleat_o = -0.011 * (bell(np.sin(phase_o1 * 0.5), 0.26) + bell(np.sin(phase_o2 * 0.5), 0.26)) * break3
    h3 += pleat_t + pleat_o
    h3 += follicles(rng3, size, w3, 0.72, 0.088, 0.032, 1.12)
    h3 += 0.0072 * noise(rng3, size, 155) + 0.0038 * noise(rng3, size, 380, order=1)
    h3 = gaussian_filter(h3, 0.85, mode="wrap")
    layer3 = relief(h3, w3, spread=0.44, contrast=9.2)

    return pack_grid([[layer0, layer1], [layer2, layer3]])


def fine_hair(rng, size):
    """Coverage of a tapered shaft, root and halo. Each hair follows the local flow."""
    scale = size / 1280.0
    count = round(3400 * (scale ** 1.35))
    roots = rng.random((2, count, 1), dtype=np.float32) * size
    root_pixels = tuple(roots.astype(int))
    direction = noise(rng, size, 8)[root_pixels] * 0.58 + rng.normal(0.21, 0.36, (count, 1))
    length = rng.uniform(10 * scale, 58 * scale, (count, 1))
    density = np.clip(0.74 + noise(rng, size, 16)[root_pixels] * 0.28, 0.22, 1.16)
    weight = density * rng.uniform(0.22, 0.96, (count, 1))
    t = np.linspace(0, 1, 96, dtype=np.float32)
    angle = direction + t * rng.normal(0, 0.30, (count, 1))
    points = roots + length * t * np.stack((np.cos(angle), np.sin(angle)))
    shafts = np.zeros((size, size), np.float32)
    base = np.floor(points).astype(int)
    dy, dx = points - base
    ink = weight * (1 - t**1.65) * (length / scale) / len(t)
    for i, wi in enumerate((1 - dy, dy)):
        for j, wj in enumerate((1 - dx, dx)):
            np.add.at(shafts, ((base[0] + i) % size, (base[1] + j) % size), ink * wi * wj)
    bulbs = np.zeros_like(shafts)
    np.add.at(bulbs, root_pixels, weight)
    return np.clip(
        soften(shafts, 0.45 * scale)
        + 3.0 * soften(bulbs, 0.95 * scale)
        + 3.8 * soften(bulbs, 2.1 * scale),
        0.0,
        1.0,
    )


def pigment():
    """Modular 2-layer (4096 x 2048 = 1x2 x 2048) linear pigment & micro-variation atlas.

    Unpacked on upload into a 2-layer WebGPU DataArrayTexture (native repeat wrap, zero bleed):
      Layer 0 (left):  Refined epidermal melanin micro-variation (R), lacy reticular capillaries (G),
                       crisp tapered body hair coverage (B).
      Layer 1 (right): Organic wavy branching striae/stretch marks (R), perifollicular keratosis
                       micro-stipple (G), dry-vs-sebum micro-roughness breakup (B).
    """
    rng = np.random.default_rng(3270)
    size = LAYER_SIZE

    def field(n):
        return noise(rng, size, n)

    # Layer 0: Clean, living epidermal micro-variation (removes blotchy low/mid-freq sponge noise).
    melanin = (
        0.018 * field(20)
        + 0.024 * field(62)
        + 0.036 * field(185)
        + 0.052 * field(512)
    )
    # Delicate reticular capillary plexus + subtle broad sub-dermal perfusion.
    cap_w1 = field(64) + 0.16 * field(172)
    cap_w2 = field(116) + 0.18 * field(310)
    blood = (
        0.026 * field(16)
        + 0.034 * field(54)
        + 0.036 * field(160)
        + 0.115 * bell(cap_w1, 0.115) * smooth(-0.1, 1.05, field(14))
        + 0.075 * bell(cap_w2, 0.105) * smooth(0.05, 1.15, field(24))
    )
    hair = fine_hair(rng, size)
    layer0 = (
        np.clip(0.5 + melanin, 0.04, 0.96),
        np.clip(0.5 + blood, 0.04, 0.96),
        hair,
    )

    # Layer 1: Striae / stretch marks (R), perifollicular stipple / keratosis (G), roughness breakup (B).
    rng2 = np.random.default_rng(61409)
    axis = (np.arange(size, dtype=np.float32) + 0.5) / size
    u_g = axis[None, :]
    v_g = axis[:, None]

    # Organic wavy vertical-trending striae ribbons with stratified spacing, irregular lengths and tapers.
    striae = np.zeros((size, size), np.float32)
    warp_u = 0.015 * noise(rng2, size, 12) + 0.0055 * noise(rng2, size, 36) + 0.002 * noise(rng2, size, 96)
    warp_w = np.clip(0.75 + 0.42 * noise(rng2, size, 28), 0.35, 1.45)
    striae_count = 44
    for i in range(striae_count):
        cx = (i + rng2.uniform(0.12, 0.88)) / striae_count
        cy = rng2.uniform(0.0, 1.0)
        half_len = rng2.uniform(0.075, 0.22)
        tilt = rng2.uniform(-0.11, 0.11)
        width_s = rng2.uniform(0.0032, 0.0074)
        amp = rng2.uniform(0.42, 1.0)
        # Periodic wrapped signed distances in [-0.5, 0.5).
        dv = ((v_g - cy + 0.5) % 1.0) - 0.5
        du = ((u_g - cx - dv * tilt + warp_u + 0.5) % 1.0) - 0.5
        along = smooth(half_len * 1.15, half_len * 0.35, np.abs(dv))
        w_loc = width_s * warp_w * (0.65 + 0.55 * along)
        band = bell(du, w_loc) * along * amp
        striae = np.maximum(striae, band)
    striae = np.clip(soften(striae, 1.15) * (0.80 + 0.28 * noise(rng2, size, 90)), 0.0, 1.0)

    # Perifollicular micro-stipple (subtle keratosis pilaris / follicle redness dots on limbs/glutes).
    kp_count = 3600
    kp_dots = np.zeros((size, size), np.float32)
    kp_pts = rng2.integers(0, size, (kp_count, 2))
    kp_w = rng2.uniform(0.28, 1.0, kp_count).astype(np.float32)
    np.add.at(kp_dots, (kp_pts[:, 0], kp_pts[:, 1]), kp_w)
    kp_cluster = np.clip(0.65 + 0.55 * noise(rng2, size, 22), 0.12, 1.35)
    keratosis = np.clip(
        (soften(kp_dots, 2.4) * 28.0 + soften(kp_dots, 5.2) * 24.0) * kp_cluster,
        0.0,
        1.0,
    )

    # Multi-scale dry-vs-sebum micro-roughness breakup (breaks uniform plastic specular on all tones).
    rough_break = (
        0.50
        + 0.11 * noise(rng2, size, 18)
        + 0.12 * noise(rng2, size, 58)
        + 0.10 * noise(rng2, size, 170)
        + 0.06 * noise(rng2, size, 440, order=1)
    )
    rough_break = np.clip(rough_break, 0.04, 0.96)
    layer1 = (striae, keratosis, rough_break)

    return pack_grid([[layer0, layer1]])


def decals():
    """Modular 2-layer (4096 x 2048 = 1x2 x 2048) linear skin marks & imperfections atlas.

    Unpacked on upload into a 2-layer WebGPU DataArrayTexture (native repeat wrap, zero bleed):
      Layer 0 (left):  Organic freckles (R), solar lentigines / weathering (G),
                       pinpoint capillary / cherry angiomas (B).
      Layer 1 (right): Sparse melanocytic moles / nevi (R), subtle body blemishes (G),
                       healed linear micro-scars & pale marks (B).
    """
    rng = np.random.default_rng(51943)
    size = LAYER_SIZE
    scale = size / 1024.0
    l0 = np.zeros((3, size, size), np.float32)
    l1 = np.zeros((3, size, size), np.float32)
    warp = [
        (noise(rng, size, 148) * 0.65 + noise(rng, size, 410) * 0.22) * scale
        for _ in range(2)
    ]

    def dab(layer, x, y, radius, strength, softness):
        # Ellipses with feathered, wavy organic boundaries, wrapped intact over tile edges.
        t = rng.uniform(0, np.pi)
        a, b = np.cos(t), np.sin(t)
        rad = radius * scale
        pad = int(np.ceil(rad * 1.7 + 4 * scale))
        axis = np.arange(-pad, pad + 1, dtype=int)
        ix = (round(x) + axis[None, :]) % size
        iy = (round(y) + axis[:, None]) % size
        u = axis[None, :] + (round(x) - x) + warp[0][iy, ix]
        v = axis[:, None] + (round(y) - y) + warp[1][iy, ix]
        d = np.hypot(u * a + v * b, (u * b - v * a) * rng.uniform(1.0, 1.58)) / rad
        mark = smooth(1 + softness, 1 - softness, d) * strength
        layer[iy, ix] = np.maximum(layer[iy, ix], mark)

    # Layer 0 R: Crisp multi-scale organic freckles in natural loose clusters + scattered specks.
    for x, y in rng.random((155, 2)) * size:
        for _ in range(rng.integers(3, 15)):
            u, v = rng.normal(0, 24 * scale, 2)
            dab(l0[0], x + u, y + v, rng.uniform(1.4, 6.2), rng.uniform(0.24, 1.0), 0.38)
    for x, y in rng.random((320, 2)) * size:
        dab(l0[0], x, y, rng.uniform(1.0, 3.2), rng.uniform(0.18, 0.78), 0.36)

    # Layer 0 G: Solar lentigines & photo-aging clusters.
    for x, y in rng.random((210, 2)) * size:
        radius = rng.uniform(2.8, 12.5)
        force = rng.uniform(0.16, 0.84)
        for _ in range(rng.integers(2, 6)):
            u, v = rng.normal(0, 0.38 * radius * scale, 2)
            dab(l0[1], x + u, y + v, radius * rng.uniform(0.45, 1.0), force, 0.48)
    for x, y in rng.random((640, 2)) * size:
        dab(l0[1], x, y, rng.uniform(1.0, 3.6), rng.uniform(0.13, 0.65), 0.46)

    # Layer 0 B: Fine pinpoint capillary clusters & discrete cherry angiomas.
    for x, y in rng.random((380, 2)) * size:
        r = rng.uniform(0.85, 3.2)
        dab(l0[2], x, y, r * 2.2, 0.24, 0.86)
        dab(l0[2], x, y, r, rng.uniform(0.32, 0.96), 0.50)

    # Layer 1 R: Sparse crisp melanocytic moles / nevi (soft outer halo + denser core).
    for x, y in rng.random((42, 2)) * size:
        r = rng.uniform(2.4, 6.8)
        force = rng.uniform(0.55, 1.0)
        dab(l1[0], x, y, r * 1.45, force * 0.36, 0.62)
        dab(l1[0], x, y, r, force, 0.30)
    for x, y in rng.random((58, 2)) * size:
        dab(l1[0], x, y, rng.uniform(1.3, 2.8), rng.uniform(0.38, 0.82), 0.32)

    # Layer 1 G: Subtle body blemishes / post-inflammatory follicular spots.
    for x, y in rng.random((95, 2)) * size:
        r = rng.uniform(2.2, 6.4)
        force = rng.uniform(0.28, 0.92)
        dab(l1[1], x, y, r * 1.85, force * 0.34, 0.72)
        dab(l1[1], x, y, r, force, 0.45)

    # Layer 1 B: Sparse fine healed linear micro-scars & tiny hypopigmented marks.
    for _ in range(36):
        sx, sy = rng.uniform(0, size, 2)
        ang = rng.uniform(0, np.pi)
        length = rng.uniform(18, 72) * scale
        bend = rng.uniform(-0.22, 0.22)
        width_sc = rng.uniform(1.2, 2.8)
        force = rng.uniform(0.45, 0.98)
        steps = max(12, int(length / (2.5 * scale)))
        ca, sa = np.cos(ang), np.sin(ang)
        for k in range(steps):
            t = (k / (steps - 1)) * 2.0 - 1.0
            taper = smooth(1.05, 0.25, abs(t))
            along = t * 0.5 * length
            across = bend * (t * t - 0.33) * length * 0.25
            px = sx + along * ca - across * sa
            py = sy + along * sa + across * ca
            dab(l1[2], px, py, width_sc * (0.55 + 0.45 * taper), force * taper, 0.45)
    for x, y in rng.random((64, 2)) * size:
        dab(l1[2], x, y, rng.uniform(1.8, 5.2), rng.uniform(0.22, 0.58), 0.55)

    layer0 = tuple(np.clip(soften(ch, 0.55 * scale), 0.0, 1.0) for ch in l0)
    layer1 = tuple(np.clip(soften(ch, 0.52 * scale), 0.0, 1.0) for ch in l1)
    return pack_grid([[layer0, layer1]])


@cache
def head_surface(size):
    """Project the shipped Head chart back to the Body template, in mm."""
    with gzip.open(ASSETS / "body.gnm", "rb") as f:
        header = json.loads(f.read(int.from_bytes(f.read(4), "little")))
        data = f.read()

    def part(name, dtype):
        desc = header["parts"][name]
        return np.frombuffer(data, dtype, desc["length"], desc["offset"])

    chart = part("faceChart", "<f4").reshape(-1, 3)
    skin = (chart[:, 2] > 0) & (part("lining", "u1") == 0)
    ids = part("faceVertices", "<u4")[:len(chart)][skin]
    xyz = part("template", "<f4").reshape(-1, 3)[ids] * 1000
    lip_bits = sum(1 << header["regions"].index(name) for name in ("upper_lip", "lower_lip"))
    lips = (part("regions", "<u4")[ids] & lip_bits) != 0
    where = LinearNDInterpolator(chart[skin, :2], np.column_stack((xyz, lips)), fill_value=0)
    axis = (np.arange(size) + 0.5) / size
    x, y, z, lip = np.moveaxis(where(axis[None, :], axis[:, None]).astype(np.float32), -1, 0)
    return x, y, z, soften(lip, size / HEAD * 0.6)


def face():
    """2K signed melanin, vascular and sebum maps. Keep nose, orbital and lip boundaries anatomical."""
    rng = np.random.default_rng(4137)
    size = LAYER_SIZE
    x0, y0, z0, lip0 = head_surface(1024)
    x, y, z, lip = (zoom(f, size // 1024, order=1, mode="nearest", grid_mode=True) for f in (x0, y0, z0, lip0))
    a = abs(x)

    def area(cx, cy, w, h):
        return bell(a - cx, w) * bell(y - cy, h)

    eye = area(32, 1603, 21, 14)
    trough = bell(y - 1592 - 0.014 * (a - 30)**2, 6) * bell(a - 32, 17)
    cheek = area(45, 1572, 26, 19)
    tip = area(0, 1566, 19, 13) * smooth(131, 153, z)
    wing = area(15, 1561, 8, 6)
    bridge = area(0, 1594, 10, 28)
    chin = area(0, 1508, 21, 15)
    mouth = area(0, 1534, 30, 10)
    temple = area(65, 1606, 18, 30)
    forehead = area(0, 1640, 46, 22)
    jaw = area(48, 1518, 24, 18)
    side = smooth(15, 65, z)
    # Multi-scale living dermal mottling across forehead, cheeks, temples, and jaw.
    fleck = (
        0.46 * noise(rng, size, 22)
        + 0.28 * noise(rng, size, 72)
        + 0.16 * noise(rng, size, 210)
        + 0.10 * noise(rng, size, 520, order=1)
    )
    upper = smooth(1532, 1536, y + 0.003 * x**2)
    socket = bell(y - 1605 - 8 * np.maximum(0, 1 - ((a - 31) / 15)**2), 1.9) * bell(a - 31, 15)
    ala = bell(a - 18.7 + 0.04 * (y - 1564)**2, 1.8) * bell(y - 1564, 6)
    pigment = (
        0.16 * eye + 0.064 * trough + 0.056 * temple + 0.038 * mouth
        + 0.022 * forehead - 0.018 * bridge - 0.012 * chin
        + 0.034 * jaw + 0.042 * fleck + 0.08 * socket + 0.11 * ala
        + lip * (0.074 + 0.097 * upper)
    )
    warmth = (
        0.23 * cheek + 0.19 * tip + 0.21 * wing + 0.37 * lip
        + 0.135 * eye - 0.066 * trough - 0.024 * mouth + 0.059 * chin
        + 0.032 * forehead
    )
    warmth *= np.clip(1 + 0.20 * noise(rng, size, 32) + 0.18 * fleck, 0.58, 1.44)
    # Fine capillaries are strongest at the nostrils, cheeks, and chin.
    thread = noise(rng, size, 72) + 0.16 * noise(rng, size, 184)
    warmth += 0.135 * bell(thread, 0.115) * (wing + 0.78 * cheek + 0.48 * tip + 0.22 * chin)
    oil = (
        0.27 * tip + 0.18 * bridge + 0.14 * chin + 0.14 * area(0, 1632, 39, 21)
        + 0.11 * area(30, 1574, 19, 14) - 0.16 * trough - 0.11 * temple - 0.07 * jaw
    )
    oil += 0.042 * noise(rng, size, 48) + 0.056 * noise(rng, size, 156) + 0.034 * noise(rng, size, 380, order=1)

    # Thin pretarsal skin shows more vessels. Two separate bands follow
    # the tarsal plate and lacrimal trough instead of a uniform eye socket.
    run = (a - 32.2) / 12
    tarsus = bell(y - 1602.7 - 5.7 * np.maximum(0, 1 - run**2), 1.8) * bell(run, 1.0)
    lower = bell(y - 1597.2 - 3.35 * run**2, 1.6) * bell(run, 1.05)
    inner = area(19, 1601, 4.8, 3.4)
    arch = area(31, 1617, 17, 7)
    pigment += 0.062 * trough + 0.105 * tarsus + 0.046 * lower - 0.042 * arch
    warmth += 0.126 * lower + 0.068 * tarsus + 0.135 * inner
    oil += 0.093 * (tarsus + lower) + 0.068 * arch
    # Warm capillary islands along the vermilion border and nasal wings.
    capillary = noise(rng, size, 118) + 0.46 * noise(rng, size, 285)
    warmth += (0.062 * lip + 0.037 * cheek + 0.075 * wing) * capillary
    warmth += 0.079 * area(8, 1530, 14, 4) * lip - 0.058 * upper * lip
    pigment += (0.058 * upper - 0.023 + 0.038 * fleck) * lip
    oil += lip * (0.11 + 0.13 * (1 - upper))
    return (
        np.clip(0.5 + side * pigment, 0.02, 0.98),
        np.clip(0.5 + side * warmth, 0.02, 0.98),
        np.clip(0.5 + side * oil, 0.02, 0.98),
    )


def folds():
    """2K discontinuous, tapered creases in mobile facial regions, weighted by age and expression."""
    rng = np.random.default_rng(9571)
    size = LAYER_SIZE
    x0, y0, z0, lip0 = head_surface(1024)
    x, y, z, lip = (zoom(f, size // 1024, order=1, mode="nearest", grid_mode=True) for f in (x0, y0, z0, lip0))
    a = abs(x)
    drift = noise(rng, size, 32)
    wander = drift * 0.28 + noise(rng, size, 128) * 0.14
    broken = np.clip(0.78 + noise(rng, size, 56) * 0.44 + noise(rng, size, 184) * 0.21, 0.03, 1.2)
    h = np.zeros_like(x)

    def furrow(distance, width, length, depth):
        d = (distance + wander) / (width * np.clip(1 + 0.18 * drift, 0.55, 1.54))
        h[:] += depth * length * (0.24 * bell(d - 1.65, 1.35) - bell(d, 1))

    # Follow the mesh grooves in render/facial.ts. The live forehead warp
    # affects this layer alone. Shallow branches die away before the temples.
    for i, centre in enumerate((1636, 1644, 1652)):
        curve = y - centre + 0.001 * x**2 + 0.34 * np.sin(x * 0.21 + 2.3 * i)
        furrow(curve, 0.49 + 0.09 * i, bell(x + i * 5 - 4, 32 - i), 0.078)
        furrow(curve + 1.1 + (0.07 - i * 0.08) * x, 0.31, bell(x - 9 * (i - 1), 13), 0.032)
    furrow(a - 4.4 - 0.017 * (y - 1620)**2 + 0.55 * np.sin(x + y * 0.32), 0.68, bell(y - 1624, 7), 0.086)
    furrow(y - 1619 + 0.027 * x**2, 0.42, bell(x, 6), 0.046)
    # Branches at the bridge and small arcs below the lower lids break
    # up the ridges of the deeper, live muscle-driven folds.
    for sign in (-1, 1):
        above = y - rng.uniform(1623, 1627)
        path = x - sign * (rng.uniform(4.5, 6.5) + 0.19 * above + 0.009 * above**2)
        furrow(path, 0.83, bell(above, 9.4), 0.103)
        furrow(path - sign * (2.1 + 0.14 * above), 0.36, bell(above - 3, 6), 0.059)
        for i in range(6):
            span = x * sign - rng.uniform(24, 43)
            arc = y - rng.uniform(1586.4, 1597) - 0.017 * (a - 31)**2
            furrow(arc + span * rng.uniform(-0.2, 0.2), rng.uniform(0.33, 0.64),
                   bell(span, rng.uniform(5, 10)), rng.uniform(0.035, 0.073))

    # Uneven under-eye shelves, with interrupted branches at the outer corner.
    u = a - 31
    for level, centre, span, slope, bend, depth in (
        (1594, -1, 13, 0.12, 0.015, 0.068), (1591, 3, 10, 0.16, 0.011, 0.050),
        (1588, 8, 7, 0.04, 0.012, 0.031), (1593, -6, 7, -0.07, 0.009, 0.022),
    ):
        d = y - level - u * (slope + bend * u) + 0.41 * np.sin(x * 0.43 + level)
        furrow(d, rng.uniform(0.38, 0.6), bell(u - centre, span), depth)
    run = a - 46
    for i, angle in enumerate((-0.73, -0.51, -0.41, -0.20, -0.04, 0.13, 0.34)):
        fan = 1602 + angle * (run + 3) + 0.64 * np.sin(x * 0.33 + i * 2.27)
        branch = bell(run - rng.uniform(6, 13), rng.uniform(4.1, 8.3))
        furrow(y - fan + 0.009 * run**2, rng.uniform(0.32, 0.68), branch, rng.uniform(0.032, 0.075))

    # A wider transition into the cheek with a second, shorter crease.
    fold = a - 19 + (y - 1560) * 0.36 + 0.006 * (1547 - y)**2
    furrow(fold, 1.32, bell(y - 1546, 16), 0.129)
    furrow(fold - 2.8 - 0.05 * (y - 1543), 0.48, bell(y - 1538, 9), 0.045)
    furrow(a - 24 + 0.28 * (y - 1530), 0.82, bell(y - 1525, 8), 0.068)
    for i in range(14):
        line = x - rng.uniform(-20, 20) - (y - 1540) * x * 0.014
        furrow(line, rng.uniform(0.25, 0.51), bell(y - 1543, 4), rng.uniform(0.023, 0.053))
    # Secondary cheek creases break the even skin between the major folds.
    for i in range(22):
        level = rng.uniform(1520, 1595)
        line = a - rng.uniform(35, 65) + (y - level) * rng.uniform(-0.2, 0.85)
        furrow(line + 0.62 * np.sin(y * 0.32 + i), rng.uniform(0.33, 0.72), bell(y - level, 8), 0.028)
    h *= broken * smooth(53, 102, z) * (1 - lip)
    h *= 1 + 0.45 * bell(a - 32, 23) * bell(y - 1592, 13) + 0.29 * bell(y - 1548, 22)
    h = gaussian_filter(h, 1.15, mode="nearest")
    return relief(h, HEAD, (x0, y0, z0), spread=0.88, contrast=5.7)


def head_relief():
    """One continuous surface from brow to chin, in the supplied GNM UVs."""
    rng = np.random.default_rng(74492)
    size = 4096
    x, y, z, lip = head_surface(1024)
    a = abs(x)
    nose = bell(a, 18) * bell(y - 1574, 23)
    cheek = bell(a - 32, 19) * bell(y - 1574, 16)
    chin = bell(a, 16) * bell(y - 1509, 12)
    lids = bell(a - 31, 19) * bell(y - 1604, 10)
    fine = (1 - 0.79 * lids) * (1 - lip)
    forehead = bell(a, 42) * bell(y - 1634, 19)
    coarse = (0.37 + 0.59 * nose + 0.59 * cheek + 0.39 * chin + 0.34 * forehead) * fine

    def enlarge(field):
        return zoom(field, 4, order=1, mode="nearest", grid_mode=True)

    # Overlapping sizes give a mix of pinpricks and softer oval openings.
    h = grain(rng, size, HEAD) * enlarge(0.94 - 0.41 * lip + 0.13 * lids)
    h += 0.004 * noise(rng, size, 447) + 0.008 * noise(rng, size, 201)
    h += follicles(rng, size, HEAD, 2.45, 0.068, 0.036, 1.14) * enlarge(fine)
    h += follicles(rng, size, HEAD, 1.47, 0.107, 0.069, 1.22) * enlarge(coarse)
    islands = np.clip(0.78 + 0.53 * noise(rng, 1024, 58), 0.06, 1.5)
    h += follicles(rng, size, HEAD, 0.43, 0.16, 0.085, 0.91) * enlarge(coarse * islands)

    # Narrow lip lines diverge from the seam, tapering before the border.
    # Work in short strips so the 4K arrays need not be copied for each line.
    rows, cols = np.nonzero(lip > 0.005)
    crop = np.s_[rows.min()*4:rows.max()*4+4, cols.min()*4:cols.max()*4+4]
    u, v, mask = (enlarge(t)[crop] for t in (x, y, lip))
    warp = enlarge(noise(rng, 1024, 178))[crop] * 0.16
    for side in (-1, 1):
        across = u - (v - 1534) * (0.016 * u + side * 0.06) + warp
        for line in np.arange(-23, 23, 0.84):
            along = v - 1534 - side * rng.uniform(1, 6)
            path = across - line + rng.uniform(-0.41, 0.41) + along * rng.uniform(-0.113, 0.127)
            depth = rng.uniform(0.019, 0.053) * (1 - 0.3 * bell(line, 5))
            w = rng.uniform(0.095, 0.23)
            stem = bell(along, rng.uniform(1.05, 4.05)) * depth
            h[crop] -= mask * stem * bell(path, w)
            # Fine forks and short transverse lines interrupt the deeper
            # radial grooves, especially on the fuller, wetter lower lip.
            if rng.random() < 0.46:
                branch = path + along * rng.uniform(-0.42, 0.48) - 0.31
                h[crop] -= 0.43 * mask * stem * bell(branch, 0.7 * w)
    h[crop] += mask * 0.0048 * np.sin(v * 11 + warp * 9 + u * 0.6)
    # Lid skin has small horizontal striations between its larger folds.
    # Extend them around the canthi, avoiding the coarse follicles there.
    run = a - 32
    arch = np.maximum(0, 1 - (run / 14)**2)
    orbital = bell(run, 15) * bell(y - 1602, 10) * smooth(106, 126, z)
    jitter = 0.16 * noise(rng, 1024, 192)
    upper = y - (1604.3 + 6.2 * arch + 0.076 * run) + jitter
    lower = y - (1599.9 - 3.7 * arch + 0.052 * run) + jitter
    h -= enlarge(orbital * (0.036 * bell(upper, 0.45) + 0.021 * bell(lower, 0.52)
                            + 0.013 * bell(upper - 1.3, 0.33)))
    # Leave unused chart corners flat. Feather before the boundary.
    h *= enlarge(soften(smooth(15, 75, z), 5))
    return relief(h, HEAD, (x, y, z), contrast=9)


def areola():
    """High-resolution 2-panel (4096 x 2048) linear areola & papilla micro-anatomy map.

    Left panel (2048 x 2048): tangent-space slope (R=+dH/du, G=-dH/dv) and micro-cavity (B),
    centred at (0.25, 0.5) with nominal areola radius at r_uv = 1 / 3.1 (~0.3226).
    Right panel (2048 x 2048): organic feathered melanin ramp (R), subareolar capillary
    perfusion (G), and smooth-muscle contraction/crepe pucker field (B).
    Montgomery's tubercles are evaluated deterministically in 3D and shader space rather than
    baked here so smooth and prominent phenotypes both match their clay silhouettes.
    """
    rng = np.random.default_rng(64219)
    size = 2048
    # Nominal panel span = 84 mm (~41 micrometres/texel), so r_uv = 0.3226 -> ~27 mm radius.
    width = 84.0
    step = width / size
    # Row 0 is V=1 after flipY upload; match relief() convention where y_img grows downward.
    axis = (np.arange(size, dtype=np.float32) + 0.5) / size - 0.5
    ux = axis[None, :]
    vy = -axis[:, None]
    r = np.hypot(ux, vy)
    theta = np.arctan2(vy, ux)

    # Organic domain warp in UV units so no ring, lobe, or crease looks radial-synthetic.
    wx = (0.013 * noise(rng, size, 12) + 0.0055 * noise(rng, size, 32)
          + 0.002 * noise(rng, size, 96)).astype(np.float32)
    wy = (0.013 * noise(rng, size, 12) + 0.0055 * noise(rng, size, 32)
          + 0.002 * noise(rng, size, 96)).astype(np.float32)
    x_mm = (ux + wx * 0.65) * width
    y_mm = (vy + wy * 0.65) * width
    rw = np.hypot(ux + wx * 0.85, vy + wy * 0.85)

    def voronoi_cells(cell_mm, warp_scale):
        """Return (edge_dist, cell_radius) in mm for rounded organic epidermal lobules."""
        count = round((width / cell_mm) ** 2 * 1.15)
        pts = rng.random((count, 2), dtype=np.float32) * width
        tree = cKDTree(pts, boxsize=np.array([width, width], dtype=np.float32))
        px = (ux + 0.5 + wx * warp_scale) * width
        py = (0.5 - vy + wy * warp_scale) * width
        px = np.mod(px, width)
        py = np.mod(py, width)
        edge = np.empty((size, size), dtype=np.float32)
        d0_out = np.empty((size, size), dtype=np.float32)
        for start in range(0, size, 64):
            rows = slice(start, start + 64)
            d, _ = tree.query(np.stack((px[rows], py[rows]), -1), k=2, workers=3)
            d0_out[rows] = d[..., 0]
            edge[rows] = d[..., 1] - d[..., 0]
        return edge, d0_out

    # 1. Soft rounded epidermal lobules on papilla crown/shaft (two organic Voronoi scales)
    edge_coarse, d0_coarse = voronoi_cells(1.85, 0.55)
    edge_fine, _ = voronoi_cells(0.82, 0.35)
    # Soft pillowy biological domes with rounded valleys (zero cracked-tile clipping).
    lobule_coarse = (1.0 - bell(edge_coarse, 0.42)) * np.clip(1.0 - 0.42 * (d0_coarse / 1.5) ** 2, 0.25, 1.0)
    lobule_fine = 1.0 - bell(edge_fine, 0.22)
    lobule_coarse = gaussian_filter(lobule_coarse, 2.2, mode="nearest")
    lobule_fine = gaussian_filter(lobule_fine, 1.2, mode="nearest")

    # 2. Irregular organic lactiferous duct crevices near the papilla apex (no cross/grid).
    duct_h = np.zeros((size, size), dtype=np.float32)
    apex_mask = smooth(0.11, 0.015, rw)
    # 7 asymmetric curved branching micro-clefts & subtle terminal ductal pores around the crown.
    for i in range(7):
        ang = (2.0 * np.pi * i / 7.0) + rng.uniform(-0.28, 0.28)
        ca, sa = np.cos(ang), np.sin(ang)
        ox = rng.uniform(-0.85, 0.85)
        oy = rng.uniform(-0.85, 0.85)
        along = (x_mm - ox) * ca + (y_mm - oy) * sa
        across = -(x_mm - ox) * sa + (y_mm - oy) * ca
        bend = 0.26 * np.sin(along * 0.9 + rng.uniform(0, 6.28)) + 0.14 * along * rng.uniform(-0.5, 0.5)
        span_lo = rng.uniform(-0.5, 0.4)
        span_hi = rng.uniform(2.0, 4.1)
        seg_env = smooth(span_lo - 0.7, span_lo + 0.4, along) * smooth(span_hi + 1.0, span_hi - 0.5, along)
        w_cleft = rng.uniform(0.28, 0.44)
        duct_h -= rng.uniform(0.022, 0.038) * seg_env * bell(across + bend, w_cleft)
        # Tiny terminal lactiferous pore pit along each duct cleft.
        px_p = ox + ca * rng.uniform(0.6, 2.4)
        py_p = oy + sa * rng.uniform(0.6, 2.4)
        duct_h -= rng.uniform(0.014, 0.026) * bell(np.hypot(x_mm - px_p, y_mm - py_p), rng.uniform(0.32, 0.48))
    duct_h *= apex_mask

    # 3. Radiating basal stalk folds & fine areolar crepe striations (smoothly fading at apex pole).
    pole_safe = smooth(0.03, 0.095, r)
    ang_warp = theta + 0.18 * noise(rng, size, 16) + 0.08 * noise(rng, size, 48)
    rad_warp = r + 0.009 * noise(rng, size, 20) + 0.0035 * noise(rng, size, 64)
    radiating = (
        0.55 * np.sin(ang_warp * 19.0 + rad_warp * 11.0)
        + 0.35 * np.cos(ang_warp * 31.0 - rad_warp * 17.0 + 1.3)
        + 0.22 * np.sin(ang_warp * 47.0 + rad_warp * 23.0 + 2.4)
    )
    rad_break = np.clip(0.58 + 0.5 * noise(rng, size, 40), 0.1, 1.2)
    basal_band = smooth(0.045, 0.14, r) * smooth(0.40, 0.23, r)
    radiating_h = 0.016 * radiating * rad_break * basal_band * pole_safe

    # 4. Concentric smooth-muscle areolar micro-striae (fine wavy rings around the papilla).
    ring_phase = rad_warp * 125.0 + 1.45 * noise(rng, size, 24) + 0.55 * noise(rng, size, 72)
    ring_wave = 0.62 * np.sin(ring_phase) + 0.38 * np.cos(ring_phase * 1.85 + 0.9)
    ring_break = np.clip(0.64 + 0.48 * noise(rng, size, 32), 0.15, 1.2)
    areola_ring_band = smooth(0.09, 0.17, r) * smooth(0.415, 0.30, r)
    concentric_h = 0.018 * ring_wave * ring_break * areola_ring_band

    # 5. Fine epidermal skin grain across the whole areola & peri-areolar zone.
    micro_grain = grain(rng, size, width * 0.62)
    fine_pebble = 0.008 * noise(rng, size, 180) + 0.0035 * noise(rng, size, 420, order=1)

    # Combine height field (in mm) with zone envelopes and clean outer fade well inside panel edges.
    papilla_zone = smooth(0.20, 0.085, rw)
    areola_zone = smooth(0.425, 0.325, rw)
    edge_fade = smooth(0.462, 0.40, r)
    h = (
        papilla_zone * (0.054 * lobule_coarse + 0.022 * lobule_fine)
        + duct_h
        + areola_zone * (1.0 - 0.65 * papilla_zone) * (0.015 * lobule_fine + 0.008 * lobule_coarse)
        + radiating_h
        + concentric_h
        + micro_grain * (0.95 + 0.45 * areola_zone)
        + fine_pebble * areola_zone
    ) * edge_fade

    # Gentle anti-aliasing filter so tangent-space slopes stay cleanly inside [0.1, 0.9] without clipping.
    h = gaussian_filter(h, 1.15, mode="nearest")
    left_u, left_v, left_cav = relief(h, width, spread=0.65, contrast=7.5)
    # Enforce exact neutral border (0.5) on outer margin for zero cross-panel mip bleed.
    border_keep = smooth(0.478, 0.44, np.maximum(np.abs(ux), np.abs(vy)))
    left_u = 0.5 + (left_u - 0.5) * border_keep
    left_v = 0.5 + (left_v - 0.5) * border_keep
    left_cav = 0.5 + (left_cav - 0.5) * border_keep

    # ---- RIGHT PANEL: Physiological Melanin (R), Vascular Perfusion (G), Contraction Pucker (B) ----
    # Natural gently imperfect circular/sub-elliptical areolar contour (never synthetic, never cloud-jagged).
    edge_wobble = (
        0.011 * noise(rng, size, 8)
        + 0.006 * noise(rng, size, 22)
        + 0.003 * noise(rng, size, 64)
    )
    r_contour = r + edge_wobble * smooth(0.16, 0.31, r)
    # Smooth radial melanin ramp centred on nominal r_uv = 0.3226 so shader borderSoftness can
    # cleanly sharpen crisp borders OR soften feathered secondary-areola halos.
    mel_ramp = smooth(0.405, 0.255, r_contour)
    # Natural internal melanin mottling + delicate peripheral stipple/freckling near the rim.
    mottle_coarse = 0.52 * noise(rng, size, 16) + 0.30 * noise(rng, size, 48) + 0.18 * noise(rng, size, 128)
    rim_band = bell(r_contour - 0.33, 0.036)
    rim_stipple = np.clip(noise(rng, size, 96) * 0.55 + noise(rng, size, 220) * 0.35, -0.45, 0.65)
    core_boost = 0.06 * smooth(0.18, 0.05, r_contour)
    mel_tex = np.clip(
        mel_ramp * (0.94 + 0.075 * mottle_coarse + core_boost)
        + rim_band * np.maximum(0.0, rim_stipple) * 0.12 * smooth(0.435, 0.355, r),
        0.0,
        1.0,
    ) * smooth(0.462, 0.422, r)

    # Subareolar vascular perfusion: warm capillary core on papilla, soft radial plexus on areola,
    # subtle peri-areolar flush ring for arousal (no artificial contour loops).
    cap_soft = 0.5 * noise(rng, size, 24) + 0.32 * noise(rng, size, 68) + 0.18 * noise(rng, size, 160)
    vasc_core = smooth(0.365, 0.11, r_contour) * (0.80 + 0.20 * smooth(0.16, 0.03, r_contour))
    vasc_halo = 0.24 * smooth(0.44, 0.28, r_contour) * np.clip(0.82 + 0.22 * cap_soft, 0.45, 1.15)
    vasc_tex = np.clip(
        (vasc_core * np.clip(0.92 + 0.09 * cap_soft, 0.72, 1.12) + vasc_halo * (1.0 - vasc_core)),
        0.0,
        1.0,
    ) * smooth(0.462, 0.422, r)

    # Smooth-muscle contraction / puckering field (B): concentric + radial gather waves modulated
    # organically so Cold & Aroused states produce realistic corrugated areolar puckering.
    pucker_ring = (
        0.62 * np.sin(rad_warp * 145.0 + 1.8 * noise(rng, size, 20))
        + 0.38 * np.cos(rad_warp * 230.0 - 1.3 * noise(rng, size, 52))
    )
    pucker_rad = 0.42 * np.sin(ang_warp * 24.0 + rad_warp * 15.0) * pole_safe
    pucker_env = smooth(0.05, 0.15, r) * smooth(0.405, 0.285, r)
    pucker_signal = (0.70 * pucker_ring + 0.30 * pucker_rad) * ring_break * pucker_env
    shaft_crinkle = 0.48 * (lobule_coarse - 0.55) * papilla_zone
    pucker_tex = np.clip(0.5 + 0.40 * (pucker_signal + shaft_crinkle) * border_keep, 0.0, 1.0)

    # Pack side-by-side into 4096 x 2048 (left = normal+cavity, right = melanin+vascular+pucker).
    red = np.concatenate((left_u, mel_tex), axis=1).astype(np.float32)
    green = np.concatenate((left_v, vasc_tex), axis=1).astype(np.float32)
    blue = np.concatenate((left_cav, pucker_tex), axis=1).astype(np.float32)
    return red, green, blue


def vulva():
    """High-resolution 2-panel (4096 x 2048) linear canonical female vulvar micro-anatomy atlas.

    Uses three disjoint UV charts separated by edge-padded gutters so mipmaps never bleed across
    the lining split at the vestibular roots:
      - Left exterior chart  u in [0.02, 0.34]  (outer flank -> majora -> sulcus -> minora -> medial root)
      - Center lining chart  u in [0.36, 0.64]  (hood underside -> glans -> frenulum -> meatus -> canal rugae -> fourchette)
      - Right exterior chart u in [0.66, 0.98]  (independent asymmetric right labia & majora)

    Left panel (2048 x 2048): tangent-space micro-relief (R=+dH/du, G=-dH/dv, B=micro-cavity).
    Right panel (2048 x 2048): skin-tone-agnostic physiological melanin/Hart's line mottling (R),
    microvascular haemoglobin & fine capillary network (G), and organic dappled mucosal moisture (B).
    """
    rng = np.random.default_rng(79317)
    size = 2048
    # Nominal panel span = 116 mm (~57 micrometres/texel).
    width = 116.0
    step = width / size

    # flipY=true upload places row 0 at V=1 (posterior perineum) and row size-1 at V=0 (anterior mons).
    u_axis = (np.arange(size, dtype=np.float32) + 0.5) / size
    v_axis = 1.0 - (np.arange(size, dtype=np.float32) + 0.5) / size
    u = u_axis[None, :]
    v = v_axis[:, None]

    # Chart split indices (exact pixel boundaries matching UV gutters 0.34..0.36 and 0.64..0.66).
    c_left_end = round(0.35 * size)   # 717
    c_right_start = round(0.65 * size) # 1331

    # Independent full-panel multi-scale organic fields (zero left/right mirroring).
    n10 = noise(rng, size, 10)
    n16 = noise(rng, size, 16)
    n28 = noise(rng, size, 28)
    n48 = noise(rng, size, 48)
    n84 = noise(rng, size, 84)
    n144 = noise(rng, size, 144)
    n240 = noise(rng, size, 240)
    n380 = noise(rng, size, 380, order=1)

    wx = (0.011 * noise(rng, size, 14) + 0.0045 * noise(rng, size, 40) + 0.0016 * noise(rng, size, 108)).astype(np.float32)
    wy = (0.011 * noise(rng, size, 14) + 0.0045 * noise(rng, size, 40) + 0.0016 * noise(rng, size, 108)).astype(np.float32)

    def voronoi_lobules(cell_mm, warp_scale):
        """Soft biological Voronoi epidermal lobules across the panel in mm."""
        count = round((width / cell_mm) ** 2 * 1.1)
        pts = rng.random((count, 2), dtype=np.float32) * width
        tree = cKDTree(pts, boxsize=np.array([width, width], dtype=np.float32))
        px = np.mod((u + wx * warp_scale) * width, width)
        py = np.mod(((1.0 - v) + wy * warp_scale) * width, width)
        edge = np.empty((size, size), dtype=np.float32)
        d0_out = np.empty((size, size), dtype=np.float32)
        for start in range(0, size, 64):
            rows = slice(start, start + 64)
            d, _ = tree.query(np.stack((px[rows], py[rows]), -1), k=2, workers=3)
            d0_out[rows] = d[..., 0]
            edge[rows] = d[..., 1] - d[..., 0]
        return edge, d0_out

    # Shared fine epidermal grain, soft Voronoi lobules, and fine shaved follicle pores.
    skin_grain = grain(rng, size, width * 0.72)
    maj_pores = (
        follicles(rng, size, width, 0.95, 0.075, 0.028, 1.12)
        + follicles(rng, size, width, 0.30, 0.135, 0.046, 0.92)
    )
    edge_c, d0_c = voronoi_lobules(0.95, 0.65)
    edge_f, _ = voronoi_lobules(0.48, 0.42)
    edge_h, d0_h = voronoi_lobules(2.15, 0.72)
    lobule_med = gaussian_filter(
        (1.0 - bell(edge_c, 0.25)) * np.clip(1.0 - 0.36 * (d0_c / 0.8) ** 2, 0.25, 1.0),
        1.35, mode="nearest",
    )
    lobule_fine = gaussian_filter(1.0 - bell(edge_f, 0.14), 0.85, mode="nearest")
    lobule_plump = gaussian_filter(
        (1.0 - bell(edge_h, 0.48)) * np.clip(1.0 - 0.40 * (d0_h / 1.75) ** 2, 0.20, 1.0),
        2.3, mode="nearest",
    )

    # Capillary / fine dermal venule thread network (asymmetric across whole panel).
    cap_f1 = noise(rng, size, 42) + 0.16 * noise(rng, size, 112)
    cap_f2 = noise(rng, size, 74) + 0.18 * noise(rng, size, 184)
    cap_threads = (
        0.68 * bell(cap_f1, 0.11) * smooth(-0.15, 0.85, n16)
        + 0.48 * bell(cap_f2, 0.095) * smooth(-0.25, 0.95, n28)
    )
    # Organic moisture micro-dapple & delicate streak breakup field.
    moist_mottle = np.clip(
        0.50 + 0.26 * n28 + 0.22 * n84 + 0.14 * n240,
        0.08, 1.0,
    )

    # =====================================================================
    # 1. EXTERIOR CHARTS (Left u <= 0.35, Right u >= 0.65)
    # =====================================================================
    # Edge-clamped local coordinate s_ext: 0 = vestibular root (+/-FLOOR), 1 = outer skirt.
    s_left = np.clip((0.34 - u) / 0.32, 0.0, 1.0)
    s_right = np.clip((u - 0.66) / 0.32, 0.0, 1.0)
    s_ext = np.where(u < 0.5, s_left, s_right).astype(np.float32)

    # Longitudinal anatomical envelopes on exterior chart:
    # v in [0.02, 0.18]: mons/anterior commissure
    # v in [0.18, 0.34]: clitoral hood flanks & anterior roots
    # v in [0.30, 0.86]: main labia minora / sulcus / majora cushions
    # v in [0.84, 0.98]: posterior fourchette & perineum
    ext_v_keep = smooth(0.055, 0.145, v) * smooth(0.955, 0.885, v)
    ext_outer_fade = smooth(0.945, 0.865, s_ext)
    ext_keep = ext_v_keep * ext_outer_fade

    # Organic warped s coordinate for natural non-geometric zone transitions.
    s_w = s_ext + 0.032 * n16 + 0.015 * n48 + 0.006 * n144
    v_w = v + 0.022 * n16 + 0.009 * n48

    # Anatomical masks on exterior chart:
    # Hart's line (mucocutaneous junction) sits organically around s_ext ~ 0.25 on the upper medial wall.
    harts_line = smooth(0.285, 0.185, s_w) * smooth(0.20, 0.32, v) * smooth(0.89, 0.80, v)
    margin_band = bell(s_w - 0.35, 0.11) * smooth(0.18, 0.31, v) * smooth(0.90, 0.79, v)
    minora_lat = smooth(0.26, 0.37, s_w) * smooth(0.62, 0.52, s_w) * smooth(0.19, 0.32, v) * smooth(0.90, 0.80, v)
    minora_body = smooth(0.18, 0.29, s_w) * smooth(0.62, 0.53, s_w) * smooth(0.18, 0.31, v) * smooth(0.90, 0.80, v)
    sulcus_band = bell(s_w - 0.655, 0.048) * smooth(0.18, 0.30, v) * smooth(0.91, 0.81, v)
    majora_band = smooth(0.67, 0.75, s_ext) * smooth(0.94, 0.85, s_ext) * ext_v_keep
    hood_flank = bell(v_w - 0.245, 0.085) * smooth(0.70, 0.45, s_ext) * smooth(0.02, 0.12, s_ext)

    # A. Labia minora velvety micro-crepe: heavily domain-warped oblique-radial micro-folds
    #    across the free margin plus soft longitudinal creases along the lateral wall.
    rad_phase = (
        v_w * 245.0
        + s_w * 58.0
        + 3.1 * n28
        + 1.45 * n84
        + 0.55 * n240
    )
    rad_crepe = (
        0.54 * np.sin(rad_phase)
        + 0.30 * np.cos(rad_phase * 1.78 + 1.1 + 0.9 * n48)
        + 0.16 * np.sin(rad_phase * 2.95 - 0.7)
    )
    rad_break = np.clip(0.58 + 0.50 * n48 + 0.24 * n144, 0.10, 1.32)
    # Fine longitudinal elastic pleats curving smoothly parallel to the sulcus (never transverse comb ticks!).
    long_phase = (
        s_w * 195.0
        + 2.6 * n28
        + 1.1 * n84
        + 1.8 * np.sin(v_w * 16.0 + 1.4 * n16)
    )
    long_crepe = 0.58 * np.sin(long_phase) + 0.42 * np.cos(long_phase * 1.74 - 0.9)
    long_break = np.clip(0.58 + 0.48 * n48, 0.12, 1.28)

    # Delicate physiological sebaceous micro-pebbling on thin hairless labial skin.
    micro_pebble = np.maximum(0.0, n240 * 0.55 + n380 * 0.45 - 0.22) * 0.017

    # Arched hood drape creases curving organically over the anterior commissure.
    hood_phase = v_w * 160.0 + s_w * 64.0 + 2.2 * n28 + 0.9 * n84
    hood_drape = (0.60 * np.sin(hood_phase) + 0.40 * np.cos(hood_phase * 1.72 + 0.6)) * rad_break

    # Silky fine mucosal striations & micro-dimpling on medial minora inside Hart's line.
    med_striae = (
        0.58 * np.sin(s_w * 155.0 + 2.2 * n28 + 0.9 * n84)
        + 0.42 * np.cos(v_w * 115.0 - s_w * 48.0 + 1.8 * n48)
    ) * np.clip(0.55 + 0.45 * n48, 0.15, 1.15)

    # Soft longitudinal adipose-cushion skin tension lines on labia majora (running along the cushion,
    # never perpendicular tick-marks across the sulcus!).
    maj_crease_phase = s_w * 118.0 + 2.8 * n28 + 1.1 * n84 + 1.5 * np.sin(v_w * 12.0 + n16)
    maj_creases = (0.62 * np.sin(maj_crease_phase) + 0.38 * np.cos(maj_crease_phase * 1.85 + 1.1)) * long_break

    h_ext = (
        # Minora tactile velvety lobules + organic oblique-radial edge micro-crepe + lateral pleats
        minora_body * (0.064 * lobule_med + 0.036 * lobule_fine + 0.042 * rad_crepe * rad_break)
        + margin_band * (0.046 * rad_crepe * rad_break + 0.034 * lobule_fine)
        + minora_lat * (0.034 * long_crepe * long_break + micro_pebble * 1.4)
        # Medial silky mucosa inside Hart's line
        + harts_line * (0.018 * med_striae + 0.014 * lobule_fine)
        # Clitoral hood supple drape
        + hood_flank * (0.034 * hood_drape + 0.020 * lobule_fine)
        # Interlabial sulcus silky longitudinal gather lines (strictly parallel to sulcus)
        + sulcus_band * (0.022 * long_crepe * long_break + 0.012 * skin_grain)
        # Labia majora soft skin grain, delicate pores, and subtle longitudinal tension lines
        + majora_band * (0.95 * skin_grain + 0.85 * maj_pores + 0.011 * maj_creases)
        # Whisper-fine universal micro-grain on non-mucosal exterior
        + (1.0 - 0.72 * harts_line) * 0.42 * skin_grain
    ) * ext_keep

    # Exterior Right Panel:
    # R: organic feathered mottled melanin across lateral minora & margin (never a crisp rim outline!)
    #    dropping smoothly across wavy Hart's line onto vascular medial mucosa.
    mottle_mel = 0.48 * n16 + 0.32 * n48 + 0.20 * n144
    margin_stipple = np.clip(0.55 * n84 + 0.45 * n240, -0.5, 0.75)
    ext_mel = (
        0.50
        + majora_band * (0.09 * mottle_mel + 0.02)
        + sulcus_band * (0.06 + 0.08 * mottle_mel)
        + minora_lat * (0.10 + 0.16 * mottle_mel)
        + margin_band * (0.11 + 0.16 * mottle_mel + 0.08 * np.maximum(0.0, margin_stipple))
        + hood_flank * (0.04 + 0.07 * mottle_mel)
        - harts_line * (0.32 - 0.08 * mottle_mel)
    )
    ext_mel = np.clip(0.50 + (ext_mel - 0.50) * ext_keep, 0.05, 0.96)

    # G: microvascular haemoglobin & fine dermal capillaries (0 at outer join).
    vasc_mottle = np.clip(0.84 + 0.24 * n28 + 0.15 * n84, 0.46, 1.26)
    ext_vasc = (
        harts_line * (0.80 * vasc_mottle + 0.20 * cap_threads)
        + margin_band * (0.50 * vasc_mottle + 0.16 * cap_threads)
        + minora_lat * (0.34 * vasc_mottle + 0.15 * cap_threads)
        + sulcus_band * (0.30 * vasc_mottle + 0.11 * cap_threads)
        + hood_flank * (0.28 * vasc_mottle + 0.11 * cap_threads)
        + majora_band * (0.07 * vasc_mottle + 0.04 * cap_threads)
    ) * ext_keep
    ext_vasc = np.clip(ext_vasc, 0.0, 1.0)

    # B: organic dappled mucosal moisture (concentrated inside Hart's line; dry satin on outer minora/majora).
    ext_moist = (
        harts_line * (0.84 * moist_mottle + 0.14 * np.clip(0.5 - med_striae * 0.5, 0.0, 1.0))
        + margin_band * (0.14 * moist_mottle * smooth(0.36, 0.22, s_w))
        + sulcus_band * (0.16 * moist_mottle)
        + hood_flank * (0.08 * moist_mottle * smooth(0.28, 0.10, s_w))
    ) * ext_keep
    ext_moist = np.clip(ext_moist, 0.0, 1.0)

    # =====================================================================
    # 2. CENTER LINING CHART (u in [0.36, 0.64], x_lin in [-1, 1])
    # =====================================================================
    x_lin = np.clip((u - 0.50) / 0.14, -1.0, 1.0).astype(np.float32)
    ax_lin = np.abs(x_lin)
    x_w = x_lin + 0.055 * n16 + 0.025 * n48
    vl_w = v + 0.014 * n16 + 0.006 * n48

    # Landmark masks on lining chart:
    # v in [0.02, 0.15]: anterior hood arch & preputial roof
    # v ~ 0.195:         clitoral glans dome (smooth, taut, highly vascular)
    # v in [0.24, 0.33]: frenulum & anterior vestibule
    # v ~ 0.365:         urethral meatus & periurethral folds
    # v in [0.41, 0.87]: vaginal introitus, hymenal caruncles & transverse vaginal rugae
    # v in [0.87, 0.98]: posterior fourchette & perineal bridge
    lin_v_keep = smooth(0.02, 0.07, v) * smooth(0.98, 0.93, v)

    glans_r = np.hypot(x_w / 0.58, (vl_w - 0.195) / 0.058)
    glans_dome = smooth(1.16, 0.28, glans_r)
    hood_roof = smooth(0.152, 0.102, vl_w) * smooth(0.02, 0.075, v) * (1.0 - glans_dome)
    corona_groove = bell(vl_w - 0.148 - 0.022 * x_w * x_w, 0.013) * smooth(0.85, 0.25, ax_lin)

    # Frenulum paired mucosal bands diverging downward from below the glans.
    fren_env = smooth(0.22, 0.255, vl_w) * smooth(0.35, 0.285, vl_w)
    fren_x = 0.18 + 0.42 * smooth(0.23, 0.33, vl_w)
    fren_bands = (bell(ax_lin - fren_x, 0.13) + 0.45 * bell(x_w, 0.16)) * fren_env

    # Urethral meatus & delicate radiating periurethral mucosal folds.
    meatus_dx = x_w / 0.32
    meatus_dy = (vl_w - 0.365) / 0.032
    meatus_r = np.hypot(meatus_dx, meatus_dy)
    meatus_ang = np.arctan2(meatus_dy, meatus_dx)
    meatus_zone = smooth(1.45, 0.35, meatus_r)
    meatus_folds = (
        0.58 * np.sin(meatus_ang * 7.0 + 1.3 * n28)
        + 0.42 * np.cos(meatus_ang * 11.0 - 0.9 * n48)
    ) * bell(meatus_r - 0.55, 0.38) * smooth(0.15, 0.35, meatus_r)

    # Vestibule general zone (between glans and fourchette, outside deep canal).
    vestibule_zone = smooth(0.21, 0.27, v) * smooth(0.92, 0.85, v) * (1.0 - 0.85 * glans_dome)

    # Introital hymenal rim & transverse vaginal rugae (rugae vaginales).
    canal_env = smooth(0.405, 0.465, vl_w) * smooth(0.875, 0.815, vl_w)
    hymenal_rim = (
        bell(vl_w - 0.445, 0.034) + bell(vl_w - 0.835, 0.032)
        + 0.65 * canal_env * smooth(0.48, 0.84, ax_lin)
    )
    hymenal_rim = np.clip(hymenal_rim, 0.0, 1.0)
    rugae_core = canal_env * smooth(0.92, 0.42, ax_lin)
    # Organic interlocking transverse mucosal rugae: wavy transverse ridges broken by longitudinal columns.
    rugae_phase = (
        vl_w * 165.0
        + 2.6 * n28
        + 1.15 * n84
        + 1.55 * np.cos(x_w * 5.2 + n16 * 1.4)
    )
    rugae_wave = (
        0.58 * np.sin(rugae_phase)
        + 0.28 * np.sin(rugae_phase * 1.95 + 0.8 + 0.6 * n48)
        + 0.14 * np.cos(rugae_phase * 3.1 - 1.1)
    )
    rugae_break = np.clip(0.68 + 0.42 * n28 + 0.24 * n84, 0.18, 1.32)

    # Silky longitudinal vestibular striations.
    vest_striae = (
        0.60 * np.sin(x_w * 36.0 + 1.8 * n28 + 0.7 * n84)
        + 0.40 * np.cos(x_w * 64.0 - vl_w * 28.0 + 1.2 * n48)
    ) * np.clip(0.55 + 0.45 * n48, 0.15, 1.15)

    # Fourchette & perineal bridge.
    fourchette_zone = bell(vl_w - 0.90, 0.036)
    perineum_zone = smooth(0.90, 0.955, vl_w) * smooth(0.99, 0.95, v)

    h_lin = (
        # Preputial hood roof drape & subtle preputial corona groove above glans
        hood_roof * (0.030 * np.sin(vl_w * 140.0 + 1.8 * n28 + 0.8 * x_w * x_w * 8.0) + 0.020 * lobule_fine)
        - 0.034 * corona_groove
        # Clitoral glans: ultra-smooth pearlescent dome (whisper-fine micro-luster only)
        + glans_dome * (0.0048 * lobule_fine + 0.0028 * n240)
        # Frenulum & vestibule silky striations + fine velvety mucosal micro-cobble
        + vestibule_zone * (1.0 - 0.75 * rugae_core) * (0.021 * vest_striae + 0.018 * lobule_fine)
        + fren_bands * 0.026
        # Periurethral radiating folds
        + meatus_zone * (0.034 * meatus_folds)
        # Plump scalloped hymenal caruncles & rich interlocking transverse vaginal rugae
        + hymenal_rim * (0.062 * lobule_plump + 0.028 * lobule_med)
        + rugae_core * (0.086 * rugae_wave * rugae_break + 0.036 * lobule_med + 0.016 * lobule_fine)
        # Fourchette delicate gather & perineal skin transition
        + fourchette_zone * (0.026 * np.sin(x_w * 28.0 + 1.5 * n28) + 0.015 * lobule_fine)
        + perineum_zone * (0.85 * skin_grain + 0.010 * lobule_fine)
    ) * lin_v_keep

    # Center Lining Right Panel:
    # R: low mucosal melanin (harmoniously warm on glans, vestibule, rugae; gently rising on hood & perineum).
    lin_mel = (
        0.28
        + 0.08 * mottle_mel
        + hood_roof * (0.22 + 0.08 * mottle_mel)
        - glans_dome * 0.05
        + corona_groove * 0.09
        + perineum_zone * (0.22 + 0.06 * mottle_mel)
    )
    lin_mel = np.clip(lin_mel, 0.08, 0.85)

    # G: rich microvascular haemoglobin (peak on clitoral glans, urethral meatus, hymenal ring & rugae).
    lin_vasc = (
        0.64 * vasc_mottle
        + 0.22 * cap_threads * (1.0 - 0.55 * glans_dome)
        + glans_dome * (0.22 * np.clip(0.92 + 0.12 * n48, 0.78, 1.08))
        + meatus_zone * 0.22
        + fren_bands * 0.12
        + hymenal_rim * 0.18
        + rugae_core * (0.22 + 0.10 * np.clip(-rugae_wave, 0.0, 1.0))
        + fourchette_zone * 0.08
        - hood_roof * 0.34
        - perineum_zone * 0.42
    ) * lin_v_keep
    lin_vasc = np.clip(lin_vasc, 0.0, 1.0)

    # B: organic dappled mucosal moisture & glans luster.
    rugae_pool = np.clip(0.55 + 0.35 * rugae_wave, 0.2, 1.0)
    lin_moist = (
        glans_dome * (0.72 + 0.20 * moist_mottle)
        + vestibule_zone * (0.78 * moist_mottle)
        + fren_bands * 0.16
        + meatus_zone * 0.22
        + hymenal_rim * (0.24 * moist_mottle)
        + rugae_core * (0.26 * rugae_pool * moist_mottle)
        + fourchette_zone * (0.38 * moist_mottle)
        - hood_roof * 0.58
        - perineum_zone * 0.68
    ) * lin_v_keep
    lin_moist = np.clip(lin_moist, 0.0, 1.0)

    # =====================================================================
    # 3. CHART-ISOLATED NORMAL + CAVITY EXTRACTION (ZERO GUTTER CLIFFS!)
    # =====================================================================
    def chart_relief(h_slice, u_width_mm, sigma_aa=0.95, spread=0.52, contrast=8.4):
        """Compute tangent-space slopes and micro-cavity on one isolated chart with edge clamping."""
        hs = gaussian_filter(h_slice.astype(np.float32), sigma_aa, mode="nearest")
        step_u = u_width_mm / hs.shape[1]
        step_v = width / hs.shape[0]
        # Edge-clamped central differences (never wrap across chart boundary!).
        pad_u = np.pad(hs, ((0, 0), (1, 1)), mode="edge")
        pad_v = np.pad(hs, ((1, 1), (0, 0)), mode="edge")
        du = (pad_u[:, 2:] - pad_u[:, :-2]) * (0.68 / step_u)
        dv = (pad_v[2:, :] - pad_v[:-2, :]) * (0.68 / step_v)
        cav = contrast * (hs - gaussian_filter(hs, (spread / step_v, spread / step_u), mode="nearest"))
        return (
            np.clip(0.5 + du, 0.04, 0.96),
            np.clip(0.5 + dv, 0.04, 0.96),
            np.clip(0.5 + cav, 0.04, 0.96),
        )

    # Exact active interior slices before 20-px gutter replication:
    # Left chart active columns:  [0 .. l_end]       where u = 0.34 is ~696
    # Center chart active cols:   [c_start .. c_end] where u in [0.36, 0.64] is ~737..1311
    # Right chart active columns: [r_start .. size]  where u = 0.66 is ~1352
    l_end = round(0.34 * size)
    c_start = round(0.36 * size)
    c_end = round(0.64 * size)
    r_start = round(0.66 * size)

    # Physical horizontal spans per chart (~50 mm per exterior half, ~24 mm center lining).
    lu, lv, lc = chart_relief(h_ext[:, :l_end], 50.0)
    cu, cv, cc = chart_relief(h_lin[:, c_start:c_end], 26.0, sigma_aa=1.0, spread=0.58, contrast=7.6)
    ru, rv, rc = chart_relief(h_ext[:, r_start:], 50.0)

    def assemble(left_ch, center_ch, right_ch):
        out = np.empty((size, size), dtype=np.float32)
        out[:, :l_end] = left_ch
        out[:, l_end:c_left_end] = left_ch[:, -1:]
        out[:, c_left_end:c_start] = center_ch[:, :1]
        out[:, c_start:c_end] = center_ch
        out[:, c_end:c_right_start] = center_ch[:, -1:]
        out[:, c_right_start:r_start] = right_ch[:, :1]
        out[:, r_start:] = right_ch
        return out

    left_u = assemble(lu, cu, ru)
    left_v = assemble(lv, cv, rv)
    left_cav = assemble(lc, cc, rc)

    mel_tex = assemble(ext_mel[:, :l_end], lin_mel[:, c_start:c_end], ext_mel[:, r_start:])
    vasc_tex = assemble(ext_vasc[:, :l_end], lin_vasc[:, c_start:c_end], ext_vasc[:, r_start:])
    moist_tex = assemble(ext_moist[:, :l_end], lin_moist[:, c_start:c_end], ext_moist[:, r_start:])

    # Clean neutral outer panel margin (8 px) so there is zero cross-panel bleed at u=0.5.
    edge_u = smooth(0.002, 0.012, u) * smooth(0.998, 0.988, u)
    edge_v = smooth(0.002, 0.012, v) * smooth(0.998, 0.988, v)
    keep_border = edge_u * edge_v
    left_u = 0.5 + (left_u - 0.5) * keep_border
    left_v = 0.5 + (left_v - 0.5) * keep_border
    left_cav = 0.5 + (left_cav - 0.5) * keep_border
    mel_tex = 0.5 + (mel_tex - 0.5) * keep_border
    vasc_tex *= keep_border
    moist_tex *= keep_border

    # Pack side-by-side into 4096 x 2048 (left = normal+cavity, right = melanin+vascular+moisture).
    red = np.concatenate((left_u, mel_tex), axis=1).astype(np.float32)
    green = np.concatenate((left_v, vasc_tex), axis=1).astype(np.float32)
    blue = np.concatenate((left_cav, moist_tex), axis=1).astype(np.float32)
    return red, green, blue


def pubic():
    """Modular 4-layer (4096 x 4096 = 2x2 x 2048) linear pelvic, mons & pubic grooming atlas.

    Unpacked on upload into a 4-layer WebGPU DataArrayTexture (native repeat wrap, zero bleed,
    82 mm physical tile -> 40 um/texel so individual 100 um hair shafts and follicle pits stay sharp):
      Layer 0 (top-left):     Pelvic/mons skin Langer's grain + hair-follicle ostia relief (R=dU, G=dV, B=cavity)
      Layer 1 (top-right):    Co-registered shaved follicular root pips & soft hair-bed shadow (R),
                              curved tapered 1.2-2.8 mm emerging regrowth micro-hairs (G),
                              organic macro growth-clump & density breakup (B)
      Layer 2 (bottom-left):  Subtle perifollicular post-shave micro-erythema & tiny papules (R),
                              organic pelvic/inguinal melanin mottling & bikini-line variation (G),
                              dermal lipid-sheen vs matte satin roughness breakup (B)
      Layer 3 (bottom-right): Ultra-fine transitional vellus peach-fuzz along bikini perimeter (R),
                              delicate pelvic dermal reticular micro-vascularity (G),
                              supple diagonal inguinal/mons micro-tension lines (B)
    """
    size = LAYER_SIZE
    width = 82.0  # mm -> 40.04 um/texel, broad enough to show zero tiling across the mons
    step = width / size
    rng = np.random.default_rng(74209)

    # 1. Shared anatomical pubic follicle point cloud (~56 follicles/cm^2 -> ~3760 follicles per tile).
    # Blue-noise-like jittered Poisson-ish grid so follicles never clump artificially or look grid-aligned.
    grid_n = 61  # 61x61 = 3721 follicles over 82x82 mm = 55.3 / cm^2
    cell = size / grid_n
    gy, gx = np.meshgrid(np.arange(grid_n, dtype=np.float32), np.arange(grid_n, dtype=np.float32), indexing="ij")
    fy = (gy.ravel() + 0.14 + 0.72 * rng.random(grid_n * grid_n, dtype=np.float32)) * cell
    fx = (gx.ravel() + 0.14 + 0.72 * rng.random(grid_n * grid_n, dtype=np.float32)) * cell
    # Natural organic follicle density modulation (macro clusters + small sparse clearings).
    clump_macro = np.clip(
        0.78
        + 0.24 * noise(rng, size, 10)
        + 0.16 * noise(rng, size, 28)
        + 0.08 * noise(rng, size, 72),
        0.24,
        1.22,
    )
    f_iy = np.floor(fy).astype(int) % size
    f_ix = np.floor(fx).astype(int) % size
    keep_prob = np.clip(0.84 * clump_macro[f_iy, f_ix], 0.18, 0.98)
    keep = rng.random(grid_n * grid_n) < keep_prob
    fy = fy[keep]
    fx = fx[keep]
    f_iy = f_iy[keep]
    f_ix = f_ix[keep]
    f_count = len(fy)
    f_strength = rng.uniform(0.52, 1.18, f_count).astype(np.float32)

    # 2. Layer 0: Supple pelvic/mons skin Langer's plateaus + angled terminal hair-follicle ostia.
    # Pelvic mons skin has softer, slightly wider horizontal-chevron plateaus than limbs.
    h_skin = grain(rng, size, width, aspect=0.64, density=1.78, furrow_gain=0.82)
    h_skin += 0.0042 * noise(rng, size, 140) + 0.0020 * noise(rng, size, 360)
    # Fine secondary vellus pores between terminal follicles.
    h_skin += 0.55 * follicles(rng, size, width, 1.35, 0.056, 0.018, 1.08)

    # Co-registered terminal pubic follicle pits + subtle raised perifollicular epidermal collar/mound.
    # Slightly offset the collar ~0.12 mm upward relative to the downward-angled pore funnel.
    pit_imp = np.zeros((size, size), dtype=np.float32)
    np.add.at(pit_imp, (f_iy, f_ix), f_strength)
    rim_imp = np.zeros((size, size), dtype=np.float32)
    rim_iy = (f_iy - round(0.11 / step)) % size
    np.add.at(rim_imp, (rim_iy, f_ix), f_strength)

    s_pit = 0.095 / step   # ~2.4 px sigma -> crisp ~0.22 mm follicle ostium pit
    s_rim = 0.255 / step   # ~6.4 px sigma -> gentle ~0.55 mm perifollicular mound/goose-skin collar
    s_wide = 0.48 / step
    pit_field = soften(pit_imp, (s_pit * 1.18, s_pit)) * (2.0 * np.pi * 1.18 * s_pit**2)
    rim_field = soften(rim_imp, (s_rim * 1.06, s_rim)) * (2.0 * np.pi * 1.06 * s_rim**2)
    wide_field = soften(pit_imp, (s_wide, s_wide)) * (2.0 * np.pi * s_wide**2)
    # Net follicle height: recessed funnel pit surrounded by a subtle low collar mound.
    h_follicle = 0.032 * (rim_field - 0.62 * wide_field) - 0.068 * pit_field

    # Add rare tiny post-shave/folliculitis micro-papules (~5% of follicles) into height & Layer 2 R.
    pap_mask = rng.random(f_count) < 0.055
    pap_imp = np.zeros((size, size), dtype=np.float32)
    if np.any(pap_mask):
        np.add.at(
            pap_imp,
            (f_iy[pap_mask], f_ix[pap_mask]),
            rng.uniform(0.55, 1.15, int(np.sum(pap_mask))).astype(np.float32),
        )
    s_pap = 0.34 / step
    pap_dome = soften(pap_imp, (s_pap, s_pap)) * (2.0 * np.pi * s_pap**2)
    h_total = h_skin + h_follicle + 0.020 * pap_dome
    layer0 = relief(h_total, width, spread=0.36, contrast=10.5)

    # 3. Layer 1:
    # R: Crisp shaved hair-bulb dots centered inside every follicle ostium + oblique sub-epidermal
    # shaft shadow extending upward beneath translucent epidermis so shaved follicles survive mipping.
    s_dot = 0.115 / step   # ~2.9 px -> crisp ~0.24 mm razor-cut terminal hair bulb & pore mouth
    s_sub = 0.28 / step    # ~7.0 px -> oblique sub-dermal dark root shadow extending slightly upward
    sub_iy = (f_iy - round(0.22 / step)) % size
    sub_imp = np.zeros((size, size), dtype=np.float32)
    np.add.at(sub_imp, (sub_iy, f_ix), f_strength)
    shave_dots = np.clip(soften(pit_imp, (s_dot * 1.18, s_dot)) * (2.0 * np.pi * 1.18 * s_dot**2) * 0.98, 0.0, 1.0)
    sub_shadow = np.clip(soften(sub_imp, (s_sub * 1.28, s_sub * 0.92)) * (2.0 * np.pi * 1.28 * 0.92 * s_sub**2) * 0.52, 0.0, 1.0)
    l1_root = np.clip(shave_dots * 0.88 + sub_shadow * 0.42, 0.0, 1.0)

    # G: High-resolution curved tapered emerging regrowth micro-hairs (1.1-3.1 mm) emerging from
    # the EXACT same follicle centers, angling naturally downward with gentle organic wave.
    flow_ang = noise(rng, size, 10)[f_iy, f_ix] * 0.42 + rng.normal(0.0, 0.34, f_count).astype(np.float32)
    # 0 rad in (dy, dx) = pointing downward (+y in texture space).
    # Keep 78% of follicles emerging in staggered regrowth lengths (so regrowth feels genuinely uneven!).
    emerge = (rng.random(f_count) < 0.82).astype(np.float32)
    r_len_mm = rng.uniform(0.95, 3.05, f_count).astype(np.float32) * (0.45 + 0.55 * rng.random(f_count).astype(np.float32))
    r_len_px = (r_len_mm / step)[:, None]
    r_bend = rng.normal(0.0, 0.68, (f_count, 1)).astype(np.float32)
    r_wt = (f_strength * emerge * rng.uniform(0.55, 1.0, f_count).astype(np.float32))[:, None]
    t_steps = np.linspace(0.0, 1.0, 48, dtype=np.float32)[None, :]
    ang_t = flow_ang[:, None] + r_bend * (t_steps**1.35)
    # Integrate curved trajectory cleanly.
    dt = 1.0 / 47.0
    dy_step = np.cos(ang_t) * r_len_px * dt
    dx_step = np.sin(ang_t) * r_len_px * dt
    py_pts = fy[:, None] + np.cumsum(dy_step, axis=1) - dy_step[:, :1]
    px_pts = fx[:, None] + np.cumsum(dx_step, axis=1) - dx_step[:, :1]
    regrowth_raw = np.zeros((size, size), dtype=np.float32)
    by = np.floor(py_pts).astype(int)
    bx = np.floor(px_pts).astype(int)
    wy = py_pts - by
    wx = px_pts - bx
    # Tapered hair profile: crisp dark root tapering softly to a fine tip.
    ink = r_wt * (1.0 - t_steps**1.75) * (r_len_px / 34.0)
    for iy_o, fwy in enumerate((1.0 - wy, wy)):
        for ix_o, fwx in enumerate((1.0 - wx, wx)):
            np.add.at(regrowth_raw, ((by + iy_o) % size, (bx + ix_o) % size), ink * fwy * fwx)
    # Slight anti-aliased smoothing (~0.85 px) so curved tapered shafts stay crisp and shimmer-free.
    l1_regrowth = np.clip(soften(regrowth_raw, 0.68) * 1.85 + shave_dots * 0.26, 0.0, 1.0)

    # B: Gentle organic growth-density breakup (avoids patchy spotted clouds).
    l1_clump = np.clip(
        0.74
        + 0.11 * noise(rng, size, 12)
        + 0.08 * noise(rng, size, 32)
        + 0.05 * noise(rng, size, 84),
        0.48,
        0.98,
    )
    layer1 = (l1_root, l1_regrowth, l1_clump)

    # 4. Layer 2: Modular natural pelvic/bikini-line skin imperfections & surface sheen breakup.
    # R: Subtle perifollicular micro-erythema around ~22% of follicles + the ~5.5% tiny papule halos.
    ir_mask = rng.random(f_count) < 0.22
    ir_imp = np.zeros((size, size), dtype=np.float32)
    if np.any(ir_mask):
        np.add.at(
            ir_imp,
            (f_iy[ir_mask], f_ix[ir_mask]),
            rng.uniform(0.35, 0.92, int(np.sum(ir_mask))).astype(np.float32),
        )
    s_ir = 0.32 / step
    s_ir_halo = 0.64 / step
    ir_field = (
        soften(ir_imp, (s_ir, s_ir)) * (2.0 * np.pi * s_ir**2) * 0.62
        + soften(ir_imp, (s_ir_halo, s_ir_halo)) * (2.0 * np.pi * s_ir_halo**2) * 0.20
        + pap_dome * 0.78
    )
    l2_irrit = np.clip(ir_field, 0.0, 1.0)

    # G: Subtle, natural pelvic/mons/inguinal melanin mottling (delicate living skin, never noisy).
    l2_mottle = np.clip(
        0.5
        + 0.075 * noise(rng, size, 14)
        + 0.060 * noise(rng, size, 42)
        + 0.042 * noise(rng, size, 118)
        + 0.024 * noise(rng, size, 290),
        0.18,
        0.82,
    )

    # B: Satin lipid-sheen vs dry matte dermal roughness breakup (makes waxed/bare mons look alive).
    l2_sheen = np.clip(
        0.5
        + 0.16 * noise(rng, size, 18)
        + 0.14 * noise(rng, size, 58)
        + 0.09 * noise(rng, size, 160),
        0.08,
        0.94,
    )
    layer2 = (l2_irrit, l2_mottle, l2_sheen)

    # 5. Layer 3: Transitional silky vellus hairs, subtle pelvic micro-vascularity, fine tension lines.
    # R: Whisper-fine directional vellus peach-fuzz along bikini perimeter & upper inner thigh.
    l3_vellus = fine_hair(rng, size)

    # G: Delicate pelvic dermal reticular micro-vascularity & capillary warmth.
    cap_a = noise(rng, size, 52) + 0.18 * noise(rng, size, 148)
    cap_b = noise(rng, size, 96) + 0.18 * noise(rng, size, 260)
    l3_vasc = np.clip(
        0.48
        + 0.10 * noise(rng, size, 16)
        + 0.18 * bell(cap_a, 0.12) * smooth(-0.1, 1.0, noise(rng, size, 12))
        + 0.12 * bell(cap_b, 0.11) * smooth(0.0, 1.1, noise(rng, size, 20)),
        0.06,
        0.94,
    )

    # B: Fine diagonal inguinal/mons micro-tension lines (blends into outer majora & groin crease).
    axis = (np.arange(size, dtype=np.float32) + 0.5) / size
    u_g = axis[None, :]
    v_g = axis[:, None]
    w_t = 0.024 * noise(rng, size, 12) + 0.008 * noise(rng, size, 36)
    p_a = ((v_g * 14.0 + u_g * 5.0) + w_t * 9.0) * (2.0 * np.pi)
    p_b = ((v_g * 14.0 - u_g * 5.0) - w_t * 9.0) * (2.0 * np.pi)
    t_break = np.clip(0.65 + 0.45 * noise(rng, size, 28), 0.15, 1.25)
    l3_tension = np.clip(
        0.5
        - 0.22 * (bell(np.sin(p_a * 0.5), 0.22) + 0.72 * bell(np.sin(p_b * 0.5), 0.24)) * t_break
        + 0.08 * noise(rng, size, 110),
        0.06,
        0.94,
    )
    layer3 = (l3_vellus, l3_vasc, l3_tension)

    return pack_grid([[layer0, layer1], [layer2, layer3]])


def main(directory, only=None):
    directory.mkdir(parents=True, exist_ok=True)
    want = set(only) if only else None
    if want is None or "body" in want:
        bake(directory, "body", decals(), 72)
    if want is None or "tint" in want:
        bake(directory, "tint", pigment(), 66)
    if want is None or "detail" in want:
        bake(directory, "detail", body_relief(), 54)
    if want is None or "face" in want:
        bake(directory, "face", face(), 81)
    if want is None or "face-age" in want:
        bake(directory, "face-age", folds(), 79)
    if want is None or "pores" in want or "face-hd" in want:
        hd = head_relief()
        # Box filter slope and recess together, exactly like the first three mips.
        base = tuple(t.reshape(512, 8, 512, 8).mean(axis=(1, 3)) for t in hd)
        if want is None or "pores" in want:
            bake(directory, "pores", base, 75)
        if want is None or "face-hd" in want:
            bake(directory, "face-hd", hd, 48)
    if want is None or "areola" in want:
        bake(directory, "areola", areola(), 58)
    if want is None or "vulva" in want:
        bake(directory, "vulva", vulva(), 58)
    if want is None or "pubic" in want:
        bake(directory, "pubic", pubic(), 58)


if __name__ == "__main__":
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else ASSETS
    main(out, sys.argv[2:] or None)
