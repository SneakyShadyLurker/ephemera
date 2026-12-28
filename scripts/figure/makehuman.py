"""Fit Tomáš Klecer's CC0 MakeHuman Hair Editor curves to the studio combs.

Run through grooms.py with the original hair.blend open. See docs/FIGURE.md.
"""
import hashlib
import math
from itertools import pairwise
from pathlib import Path
from statistics import median

import bpy
import numpy as np


def curves(name):
    """Blender Z-up metres to the studio's Y-up millimetres, aligned at the crown."""
    obj = bpy.data.objects[name]
    transform = obj.matrix_world
    for curve in obj.data.curves:
        points = []
        for point in curve.points:
            x, y, z = transform @ point.position
            points.append((1030 * x, 1708 + 955 * (z - 1.6667), -980 * y - 12))
        yield points


def field(sites, name, samples):
    # Keep a complete sculpted curve at each site, on one side of the part.
    candidates = [c for c in curves(name) if c[0][0] >= 0 and c[-1][0] >= 0]
    if name == "hair_to_shoulder":
        # Exclude short flyaways. The strand renderer adds its own.
        candidates = [c for c in candidates if math.dist(c[0], c[-1]) >= 65]
    guides = []
    for site in sites:
        nearby = candidates
        if name == "short_cap":
            # A few crown curves loop across the part and back. Check the
            # entire curve at its new root before mirroring the half-scalp.
            nearby = (c for c in candidates if all(p[0] - c[0][0] + site[0] >= 0 for p in c))
        curve = min(nearby, key=lambda c: math.dist(c[0], site))
        if math.dist(curve[0], site) > 25:
            continue  # The long top of short_cap ends above the clipped sides.
        # Some sculpts have many coincident handles. Resample by distance
        # so those handles don't crowd out the shape near the ends.
        delta = np.diff(curve, axis=0)
        distance = np.r_[0, np.cumsum(np.linalg.norm(delta, axis=1))]
        steps = np.linspace(0, distance[-1], samples)
        shape = np.stack([np.interp(steps, distance, axis) for axis in zip(*curve)], axis=1)
        shape += np.subtract(site, curve[0])
        if name == "short_cap":
            # The source fringe projects past the nose. Lay it over the
            # dome of the fitted skull, leaving room for lift at the roots.
            offset = shape[1:] - [0, 1607, 32]
            offset[:, 1] = np.maximum(0, offset[:, 1])
            scale = np.linalg.norm(offset / [91, 116, 115], axis=1, keepdims=True)
            shape[1:] -= offset * (1 - 1 / np.maximum(1, scale))
        if name == "straight_hair_to_shoulder":
            # The source has equal-length strands from crown to nape. Keep
            # the crown arc and trim the free fall to a sloping collar line.
            drop = site[1] - shape[:, 1]
            free = np.clip((drop - 70) / (drop[-1] - 70), 0, 1)
            hem = 1432 - 0.17 * shape[-1, 2]
            shape[:, 1] += free * (hem - shape[-1, 1])
        guides.append(np.rint(shape).astype(int).ravel().tolist())
    return guides


def centre(points):
    return [round(median(axis)) for axis in zip(*points)]


def crossings(curves, height):
    for curve in curves:
        for a, b in pairwise(curve):
            if a[1] >= height > b[1] and a[2] < -45:
                u = (height - a[1]) / (b[1] - a[1])
                yield [x + u * (y - x) for x, y in zip(a, b)]
                break


def tails():
    # The first bunch begins directly on the skull. Leave room for the
    # tie and the fan of fibres around the centreline.
    sleek = []
    for section in list(zip(*curves("back_pigtail"), strict=True))[::4]:
        x, y, z = centre(section)
        sleek.extend([x, y, z - 21])
    # The second bunch includes the scalp arcs. Strands from the forehead
    # reach the tie much later in their curves than those from the crown.
    # Sample cross-sections below the narrowest point instead of by index.
    pony = list(curves("short_ponnytail"))
    undercut = []
    for height in range(1630, 1379, -15):
        x, y, z = centre(crossings(pony, height))
        undercut.extend([x, y, z - 8])
    return {"mhSleekPony": [sleek], "mhUndercutPony": [undercut]}


def import_combs(library):
    source = hashlib.sha256(Path(bpy.data.filepath).read_bytes()).hexdigest()
    if source != "8566a128ade918c507fabdca883c49fac7d744fe840b9eb28a98917b5ad3f080":
        raise ValueError("Expected the MakeHuman hair.blend listed in docs/FIGURE.md")
    # Reuse the studio's planted half-scalp landmarks. Keep the extra
    # coverage at the temples and part without over-weighting a single root.
    sites = []
    for section in ("drape", "bob", "crop", "layers"):
        for guide in library[section]:
            if all(math.dist(guide[:3], site) >= 12 for site in sites):
                sites.append(guide[:3])
    # The short, forward-combed tops also need coverage between the
    # centre part and the temples where the sweep changes direction.
    top = sites + [[34, 1694, 73], [33, 1700, 48], [32, 1702, 23], [43, 1684, -11]]
    return {
        "mhSoftCrop": field(top, "basic_short_hair", 5),
        "mhBrush": field(sites, "hedgehog", 4),
        "mhSkater": field(top, "short_cap", 8),
        "mhLob": field(sites, "straight_hair_to_shoulder", 10),
        "mhFlipped": field(sites, "hair_to_shoulder", 12),
        **tails(),
    }
