"""Reduce the GNM Head identity decoder to Body's face, eye and dental spaces.

Inputs are the official model archives. Inference in the viewer uses no ML
runtime. This bake folds the neutral-frame registration into the last layer.
"""
from hashlib import sha256
from pathlib import Path
import numpy as np
from scipy.spatial import cKDTree


def quantize(rows):
    step = np.maximum(1e-12, np.abs(rows).max(1) / 127)
    return np.rint(rows / step[:, None]).astype("i1").view("u1"), step.astype("<f4")


def decoder(path, projection):
    """Match the 64-D latent and six conditioning inputs in GNM Shape's IdentitySampler."""
    if sha256(Path(path).read_bytes()).hexdigest() != "8fea40438bcf168a4e921964900576f45b480fad5bb7bd73601aab6f7b2ea309":
        raise ValueError("Expected the GNM Shape v3 identity decoder")
    with np.load(path) as data:
        if list(data["activations"]) != ["relu"] * 4 + ["linear"]:
            raise ValueError("Unexpected activation")
        matrices = [data[f"kernel_{k}"].T.astype(float) for k in range(5)]
        biases = [data[f"bias_{k}"].astype(float) for k in range(5)]
    # The last 83 source outputs already describe the eyeballs and the
    # upper/lower arches. Keep them coupled to the same latent as the face.
    # Keep the original face outputs alongside the calibrated projection.
    # Both use the same hidden activation, so the extra surface belongs to
    # this identity rather than an independent draw of detail.
    native, native_steps = quantize(matrices[-1][:170])
    transform = np.zeros((183, 253))
    transform[:100, :170] = projection
    transform[100:, 170:] = np.eye(83)
    matrices[-1] = transform @ matrices[-1]
    biases[-1] = transform @ biases[-1]
    # Group means already come from pack.py. Remove that component and
    # calibrate individual variation against the *quantised* decoder.
    latent = np.random.default_rng(411).standard_normal((384, 64))
    conditions = np.array([np.r_[g, e] for g in np.eye(2) for e in np.eye(4)])
    x = np.c_[np.tile(latent, (8, 1)), np.repeat(conditions, len(latent), axis=0)]
    weights, parameters = [], []
    for i, (matrix, bias) in enumerate(zip(matrices, biases)):
        if i == 4:
            # Centre before adding the bias (constant within every group).
            heads = (x @ native.view("i1").T) * native_steps
            centres = heads.reshape(8, len(latent), -1).mean(1)
        q, scale = quantize(matrix)
        weights.append(q.ravel())
        parameters.extend((scale, bias))
        x = (x @ q.view("i1").T) * scale + bias
        if i < 4:
            np.maximum(x, 0, out=x)
    means = x.reshape(8, len(latent), -1).mean(1)
    spread = (x - np.repeat(means, len(latent), axis=0)).std(0)
    if np.min(spread) <= 0 or not np.isfinite(spread).all():
        raise ValueError("Degenerate identity projection")
    return dict(nativeLayers=native, nativeCentres=centres.astype("<f4"),
                nativeSteps=native_steps,
                identityLayers=np.concatenate(weights),
                identityParams=np.concatenate([*parameters, means.ravel(), spread]).astype("<f4"))


def identity_data(body, head, points, offset, indices, face, path, region):
    neutral = head["template_vertex_positions"].astype(float) + offset
    hb = head["vertex_identity_basis"].astype(float)
    xyz = points[indices]
    tree = cKDTree(neutral)
    distance, mapping = tree.query(xyz)
    known = distance < 1e-5
    if known.sum() != 10891 or len(np.unique(mapping[known])) != known.sum():
        raise ValueError("Unrecognised GNM head topology")
    # Remove translation, rotation and uniform scale from both bases. The
    # skeletal solver owns stature and the placement and size of the head.
    shared = xyz[known] - xyz[known].mean(0)
    translation = np.broadcast_to(np.eye(3)[:, None], (3, len(shared), 3))
    rigid = np.concatenate((translation, np.cross(shared, np.eye(3)[:, None]), shared[None]))
    frame = np.linalg.qr(rigid.reshape(7, -1).T)[0]
    def residual(basis):
        rows = basis.reshape(len(basis), -1)
        return rows - (rows @ frame) @ frame.T
    b = residual(face[:, known])
    h = residual(hb[:170, mapping[known]])
    projection = np.linalg.solve(b @ b.T + np.eye(100)*1e-6, b @ h.T)
    result = decoder(path, projection)
    # Reuse the full precision portrait basis. Store just the similarity
    # removed from each direction as a small affine field (xyz, constant).
    # Fitting and synthesis subtract exactly the same motion of the skull.
    origin = np.column_stack((xyz[known], np.ones(known.sum())))
    removed = hb[:170, mapping[known]] - h.reshape(170, -1, 3)
    result["nativeFrame"] = (np.linalg.pinv(origin) @ removed).transpose(0, 2, 1).astype("<f4")
    # Head v3 and v4 use the same full neutral identity and expression bases.
    # Zero beyond the common surface. These channels go to the portrait
    # bundle so both paths can share one copy of the large head basis.
    ids = np.where(known, mapping, 0)
    result["headIdentity"] = (hb[:170, ids] * known[None, :, None]).astype("<f4")
    result["headExpressions"] = (head["expression_basis"][np.r_[:12, 100:112, 200:224]][:, ids]
                                 * known[None, :, None]).astype("<f4")
    result["headMapping"] = np.where(known, mapping, -1).astype("<i4")
    # Oral packing follows mouth() exactly, including the tongue.
    inside = (region(body, "upper_teeth_and_gums") | region(body, "lower_teeth_and_gums")
              | region(body, "tongue"))
    d, oral = tree.query(points[inside])
    if d.max() > 1e-5 or len(np.unique(oral)) != len(oral):
        raise ValueError("Incompatible oral topology")
    teeth, scale = quantize(hb[173:, oral].reshape(80, -1))
    eyes = hb[170:173, mapping[region(body, "eyes")[indices]]]
    result.update(dental=teeth, dentalScale=scale, ocular=eyes.astype("<f4"))
    return result


def carve_rings(points, exterior):
    """Two tangent-plane rings (10 and 23 mm diameter) on the exterior only.
    Reject samples on a different skin fold or across an opening."""
    x, y, z = points.T * 1000
    use = exterior & (y > 1478) & (y < 1658) & (z > 20) & (abs(x) < 80)
    visible = np.flatnonzero(exterior)
    tree = cKDTree(points[visible])
    centres = np.flatnonzero(use)
    p = points[centres]
    close = points[visible[tree.query(p, k=10)[1]]] - p[:, None]
    normal = np.linalg.eigh(close.transpose(0, 2, 1) @ close)[1][:, :, 0]
    u = np.cross(normal, np.where(abs(normal[:, 1:2]) > .8, [1., 0, 0], [0., 1, 0]))
    u /= np.linalg.norm(u, axis=1, keepdims=True)
    v = np.cross(normal, u)
    rings = [centres]
    for r in (.005, .0115):
        for theta in np.arange(8) * (np.pi / 4):
            target = p + r * (np.cos(theta)*u + np.sin(theta)*v)
            d, j = tree.query(target)
            rings.append(np.where(d < r*.64, visible[j], centres))
    return np.stack(rings, axis=1).astype("<u4")
