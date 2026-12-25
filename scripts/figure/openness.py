"""How open each point of the skin is to its surroundings, for ears, nostrils and hands.

usage: blender -b --factory-startup -P scripts/figure/openness.py -- <raw.npz> <openness.npy>
"""
import sys

import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

source, target = sys.argv[sys.argv.index("--") + 1:]
raw = np.load(source)
P, Q, n = raw["template"], raw["skinQuads"], int(raw["skinCount"])
N = np.zeros((n, 3))
across = np.cross(P[Q[:, 2]] - P[Q[:, 0]], P[Q[:, 3]] - P[Q[:, 1]])
for i in range(4):
    np.add.at(N, Q[:, i], across)
N /= np.linalg.norm(N, axis=1, keepdims=True) + 1e-12
tree = BVHTree.FromPolygons([Vector(p) for p in P[:n]], [tuple(int(i) for i in q) for q in Q], epsilon=0)

rays = 48
i = np.arange(rays)
r, a = np.sqrt((i + 0.5) / rays), i * 2.399963
dome = np.stack([r * np.cos(a), r * np.sin(a), np.sqrt(1 - r * r)], 1)
near = (P[:n, 1] > 1.42) | (np.abs(P[:n, 0]) > 0.5)
out = np.ones(n, np.float32)
for v in np.where(near)[0]:
    z = N[v]
    x = np.cross([0, 1, 0] if abs(z[1]) < 0.9 else [1, 0, 0], z)
    x /= np.linalg.norm(x)
    start = Vector(P[v] + z * 3e-4)
    out[v] = np.mean([tree.ray_cast(start, Vector(d), 0.25)[0] is None for d in dome @ np.stack([x, np.cross(z, x), z])])
np.save(target, out)
