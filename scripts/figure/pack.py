# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy==2.5.5", "scipy==1.18.1", "etils[epath,enp]==1.15.0", "absl-py==2.5.1", "immutabledict==4.3.1", "jaxtyping==0.3.11", "typing_extensions==4.16.0"]
# ///
"""Step 1 of 2: reduce Google's GNM Body and GNM Head (Apache-2.0) to what the figure needs.

usage: uv run --no-project scripts/figure/pack.py <checkout of github.com/google/GNM> <raw.npz> [openness.npy]

The model weights are read from GNM_CACHE_DIR and downloaded there when missing.
`openness.npy` comes from scripts/figure/openness.py, which needs a first raw.npz.
Run scripts/figure/facial.py on the cached archives before scripts/figure/pack.ts.
"""
import os, sys
import numpy as np
from scipy.spatial import cKDTree

os.environ.setdefault("GNM_CACHE_DIR", ".gnm")
sys.path.insert(0, sys.argv[1])
from gnm.shape import gnm_numpy, semantic_sampler as ss  # noqa: E402

FACES = 48  # original solver directions; facial.py packs the remaining 52

g = gnm_numpy.GNM.from_remote(version=gnm_numpy.GNMMajorVersion.V4, variant=gnm_numpy.GNMVariant.BODY)
T = np.asarray(g.template_vertex_positions, float)
B = np.asarray(g.vertex_identity_basis, float)
JB = np.asarray(g.joint_identity_basis, float)
JT = np.asarray(g.template_joint_positions, float)
W = np.asarray(g.skinning_weights, float)
M = np.asarray(g.skeletal_pca_mapping, float)
Q = np.asarray(g.quads)
mask = lambda n: np.asarray(g.vertex_group_mask(n)).astype(bool)
skin, eyes = mask("skin"), mask("eyes")

# Skin first, then eyes. The oral surfaces have their own mesh in facial.py.
keep = np.r_[np.where(skin)[0], np.where(eyes)[0]]
new = np.full(len(T), -1)
new[keep] = np.arange(len(keep))
qs, qe = Q[skin[Q].all(1)], Q[eyes[Q].all(1)]

# Unit-variance directions. Apply the same skeletal correlation to the
# skin and its joint pivots. Surface and bilateral hand modes follow them.
def identity_space(names, B, JB, M, keep):
    indices = lambda prefix: [i for i, name in enumerate(names) if name.startswith(prefix + "_")]
    skeleton, body, hands = (indices(region) for region in ("skel", "body", "hand"))
    if (len(skeleton), len(body), len(hands)) != (61, 100, 8) or names[body[1]] != "body_001":
        raise ValueError("Unexpected GNM Body v4 identity layout")
    skel = np.einsum("ij,jvk->ivk", M, B[skeleton][:, keep])
    pivots = np.einsum("ij,jvk->ivk", M, JB[skeleton])
    return (np.concatenate([skel, B[body + hands][:, keep]]),
            np.concatenate([pivots, JB[body + hands]]), len(skeleton), len(hands))


basis, joint_basis, skeletal, hands = identity_space(g.identity_names, B, JB, M, keep)
face = B[[i for i, name in enumerate(g.identity_names) if name.startswith("face_")]]
face = face[np.argsort(-(face[:, keep] ** 2).sum((1, 2)))[:FACES]][:, keep]

# Closed eyes: move the upper lid margin onto the lower one with the model's own
# expression space, so the surrounding skin folds plausibly.
E = np.asarray(g.expression_basis, float)
sock, ext = mask("eye_sockets"), mask("skin_exterior")
adj = np.concatenate([qs[:, [0, 1]], qs[:, [1, 2]], qs[:, [2, 3]], qs[:, [3, 0]]])
a_out = ext[adj[:, 0]] & sock[adj[:, 1]] & ~ext[adj[:, 1]]
b_out = ext[adj[:, 1]] & sock[adj[:, 0]] & ~ext[adj[:, 0]]
edge = np.concatenate([adj[a_out, 0], adj[b_out, 1]])
if len(edge) == 0:  # the margin belongs to both groups
    edge = np.where(ext & sock)[0]
edge = np.unique(edge)
closed = np.zeros_like(T)
for side, sl in ((1, slice(0, 100)), (-1, slice(100, 200))):
    m = edge[T[edge, 0] * side > 0]
    ends = m[[np.argmin(T[m, 0]), np.argmax(T[m, 0])]]
    ends = ends[np.argsort(T[ends, 0])]
    up = T[m, 1] > np.interp(T[m, 0], T[ends, 0], T[ends, 1])
    lo = m[~up][np.argsort(T[m[~up], 0])]
    target = np.zeros((len(m), 3))
    for i, v in enumerate(m):
        y = np.interp(T[v, 0], T[lo, 0], T[lo, 1])
        z = np.interp(T[v, 0], T[lo, 0], T[lo, 2])
        target[i] = (0, y + 0.0004 - T[v, 1], z + 0.0006 - T[v, 2]) if up[i] else (0, 0.0006, 0)
    e = E[sl]
    A = e[:, m].reshape(100, -1)
    w = np.tile([0.6, 1, 0.5], len(m))
    closed += np.tensordot(np.linalg.solve((A * w) @ A.T + 2e-6 * np.eye(100), (A * w) @ target.ravel()), e, 1)

# The average face of each labelled group of the head model, as a difference from
# the average of all of them. Both heads share their skin mesh in another order.
h = gnm_numpy.GNM.from_remote(version=gnm_numpy.GNMMajorVersion.V3, variant=gnm_numpy.GNMVariant.HEAD)
HT, HB = np.asarray(h.template_vertex_positions, float), np.asarray(h.vertex_identity_basis, float)
sampler, rng = ss.IdentitySampler.from_local(version=gnm_numpy.GNMMajorVersion.V3), np.random.default_rng(3)
heads = np.stack([
    HT + np.tensordot(np.asarray(sampler.sample_identity(s, e, 400, rng=rng)).reshape(400, -1).mean(0)[: len(HB)], HB, 1)
    for s in ss.Gender for e in ss.Ethnicity
])
mean = heads.mean(0)
mean = mean - mean.mean(0)
for i, C in enumerate(heads):  # one place, turn and size for every head
    C = C - C.mean(0)
    C = C * np.sqrt((mean**2).sum() / (C**2).sum())
    U, _, Vt = np.linalg.svd(C.T @ mean)
    heads[i] = C @ (U @ Vt) - mean
marks = ["left_eye", "right_eye", "nose_region", "ears", "upper_lip", "lower_lip", "chin_region", "forehead_region", "left_cheek_region", "right_cheek_region"]
hm = lambda n: np.asarray(h.vertex_group_mask(n)).astype(bool)
a, c = np.array([HT[hm(n)].mean(0) for n in marks]), np.array([T[mask(n)].mean(0) for n in marks])
ac, cc = a - a.mean(0), c - c.mean(0)
U, S, Vt = np.linalg.svd(ac.T @ cc)
R, k = U @ Vt, S.sum() / (ac**2).sum()
placed = k * (HT - a.mean(0)) @ R + c.mean(0)
groups = np.zeros((len(heads), *T.shape))
for mb, mh in ((mask("head") & skin, hm("skin")), (mask("left_eye"), hm("left_eye")), (mask("right_eye"), hm("right_eye"))):
    dist, ix = cKDTree(placed[mh]).query(T[mb], k=6)
    w = 1 / (dist + 2e-4) ** 2
    w /= w.sum(1, keepdims=True)
    for i, d in enumerate(heads):
        groups[i][mb] = ((k * d @ R)[mh][ix] * w[..., None]).sum(1)
w = np.clip((T[:, 1] - 1.42) / 0.1, 0, 1)
groups *= (w * w * (3 - 2 * w))[None, :, None]

top = np.argsort(-W, 0)[:4]
weights = np.take_along_axis(W, top, 0)
weights /= weights.sum(0)
regions = ["upper_lip", "lower_lip", "upper_lip_region", "lower_lip_region", "left_brow_region", "right_brow_region", "middle_brow_region", "ears", "nose_region", "left_orbital_region", "right_orbital_region", "left_cheek_region", "right_cheek_region", "eye_sockets", "mouth_sock", "chin_region", "head", "left_hand", "right_hand", "left_forearm", "right_forearm", "irises", "pupils", "scleras", "eye_exteriors", "eye_interiors", "left_eye", "right_eye"]
bits = np.zeros(len(T), np.uint32)
for i, n in enumerate(regions):
    bits |= mask(n).astype(np.uint32) << np.uint32(i)
openness = np.load(sys.argv[3]) if len(sys.argv) > 3 else np.ones(int(skin.sum()), np.float32)

np.savez(
    sys.argv[2],
    template=T[keep].astype(np.float32), skinQuads=new[qs].astype(np.uint32), eyeQuads=new[qe].astype(np.uint32),
    basis=basis.astype(np.float32), face=face.astype(np.float32), groups=groups[:, keep].astype(np.float32),
    closed=closed[None, keep].astype(np.float32), joints=JT.astype(np.float32), jointBasis=joint_basis.astype(np.float32),
    parents=np.asarray(g.joint_parent_indices).astype(np.int32), boneIndex=top.T[keep].astype(np.uint8),
    boneWeight=weights.T[keep].astype(np.float32), regions=bits[keep],
    open=np.round(np.r_[openness, np.ones(int(eyes.sum()))] * 255).astype(np.uint8),
    skeletal=skeletal, hands=hands, skinCount=int(skin.sum()), jointNames=np.array(list(g.joint_names)), regionNames=np.array(regions),
)
size = lambda a: (round(1000 * float(np.sqrt((a**2).sum(-1)).max(1).max()), 1), round(1000 * float(np.sqrt((a**2).sum(-1)).max(1).min()), 2))
print("mm, largest and smallest direction: basis", size(basis), "face", size(face), "groups", size(groups))
