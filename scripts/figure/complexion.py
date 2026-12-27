# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy==2.5.5", "scipy==1.18.1"]
# ///
"""Synthesize a linear relief data texture on the cropped GNM Head skin chart.

R,G store surface slopes, B stores the signed small-scale height/cavity signal.
Write raw planar GBR (identity transform). No source images are required.
"""
import sys

import numpy as np
from scipy.ndimage import gaussian_filter, zoom


SIZE = 4096
rng = np.random.default_rng(746851)


def field(n):
    return zoom(rng.standard_normal((n, n), dtype=np.float32), SIZE / n, order=1)


def bell(d, w):
    return np.exp(-((d / w)**2))


def surface():
    # Coordinates in thousandths of the original GNM UV square. U grows
    # towards anatomical left, V towards the hairline, also in the bitmap.
    axis = (np.arange(SIZE, dtype=np.float32) + 0.5) * (480 / SIZE)
    u = axis[None, :] - 240
    v = axis[:, None] + 325
    a = abs(u)
    cheek = bell(a - 95, 56) * bell(v - 543, 58)
    nose = bell(u, 40) * bell(v - 550, 60)
    lip = bell(a, 37) * bell(v - 472, 13)
    lid = bell(a - 70, 32) * bell(v - 628, 25)
    # Pore clusters are sparse and have a shallow, raised rim. Larger and
    # rounder on the nose and beside it. Avoid puncturing lip and lid tissue.
    mask = (0.43 + 0.5 * cheek + 0.94 * nose) * (1 - 0.86 * lid) * (1 - lip)
    mask *= np.clip(1 + .53 * field(58), .28, 1.72)
    seeds = np.zeros((SIZE, SIZE), np.float32)
    count = 175000
    seeds.ravel()[rng.integers(0, SIZE * SIZE, count)] = rng.uniform(.26, 1, count)
    relief = (gaussian_filter(seeds, 3.8) * 17 - gaussian_filter(seeds, (1.65, 1.52)) * 14) * mask
    # Wider follicles read as shallow depressions even when the finest pore
    # rims have fallen below a pixel. Several sizes avoid a regular stipple.
    sparse = seeds * np.clip((seeds - .62) * 2.7, 0, 1)
    relief += (gaussian_filter(sparse, 6) * 54 - gaussian_filter(sparse, (3.3, 2.85)) * 47) * mask
    warp = field(128) * .29 + field(512) * .087
    # Deflected, short lip furrows. Split the rows at the line of closure.
    for sign in (-1, 1):
        across = u + warp + (v - 472) * (u * .008 + sign * .07)
        row = np.zeros_like(relief)
        for x in np.arange(-43, 43, 1.6):
            i = round((x+240) * SIZE/480)
            strip = slice(i-65, i+65)
            t = across[:,strip] - x + rng.uniform(-.6,.6)
            centre = 472 + sign * rng.uniform(2, 11)
            row[:,strip] -= bell(t, rng.uniform(.24,.62)) * bell(v-centre, rng.uniform(3,8)) * rng.uniform(.23,.82)
        relief += row * lip
    # The periorbital folds fan out beyond each lateral canthus. Avoid
    # mirroring the exact fine paths across the face.
    x = a - 70
    jitter = warp + .62 * np.sin(.135*u + .24*warp)
    for offset, width, gain in ((21, 1.2, .4), (-18, .8, .25), (-22, .58, .14)):
        arc = offset * (1 - (x/34)**2 * .7) + .11*x
        relief -= gain * bell(v - 628 - arc + .52*jitter, width) * bell(x, 26)
    for k in range(5):
        distance = a - 97
        fan = 630 + (k-2) * (3 + distance*.31) + .5*jitter
        relief -= .24 * bell(v - fan, .51) * bell(distance-14, 14)
    for k in range(5):
        line = 704 + 11*k + 2.2*np.sin(.043*u+k*.25) + .00087*u*u + jitter
        relief -= .29 * bell(v-line, .54 + .12*k) * bell(u, 58 + 7*k)
    # Microrelief on the philtrum, nasal wings and mobile folds by the mouth.
    relief -= .21 * bell(a-8-.19*(v-493)+.24*jitter, 1.55) * bell(v-496, 9)
    relief -= .31 * bell(a-41+.036*(v-532)**2+.39*warp, 1.5) * bell(v-530, 15)
    relief -= .24 * bell(a-48+.41*(v-506)+.62*warp, 1.55) * bell(v-503, 28)
    # A fine dermal network breaks up the flat spaces between pores.
    relief += .048 * field(1024) + .060 * field(512) + .035 * field(256)
    # Short, tapered vellus shafts stream down and outward over the cheeks.
    for sign in (-1, 1):
        for i, j in zip(rng.integers(2240, 3370, 6200), rng.integers(480, 1420, 6200)):
            if sign < 0:
                i = SIZE - i
            length = rng.integers(7, 30)
            path = np.arange(length) / length
            xs = i + sign * (rng.uniform(-.26,.94) * path - .12 * path**2) * length
            idx = np.floor(xs).astype(int)
            ys = j - np.arange(length)
            strength = rng.uniform(.16,.42) * (1 - path) * bell(abs(u[0,i])-111,64)
            relief[ys,idx] += strength * (1-(xs-idx))
            relief[ys,idx+1] += strength * (xs-idx)
    # Feather towards the hairline, temples and beneath the chin.
    relief *= np.clip((228-a)/80, 0, 1) * np.clip((v-340)/48, 0, 1) * np.clip((802-v)/30, 0, 1)
    return relief


def encode(target):
    height = surface()
    dv, du = np.gradient(height)
    # Negative V is down on the template. The shader constructs its tangent
    # basis from increasing U and decreasing V.
    with open(target, "wb") as stream:
        stream.write(f"YUV4MPEG2 W{SIZE} H{SIZE} F1:1 Ip A1:1 C444 XCOLORRANGE=FULL\nFRAME\n".encode())
        for plane, gain in ((dv, -352), (height, 155), (du, 352)):
            np.clip(128 + plane * gain, 0, 255).astype(np.uint8).tofile(stream)


if __name__ == "__main__":
    encode(sys.argv[1])
