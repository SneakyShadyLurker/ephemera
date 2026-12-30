# /// script
# requires-python = ">=3.12,<3.13"
# dependencies = ["numpy==2.5.5", "scipy==1.18.1"]
# ///
"""Bake the compact facial channels from the same two GNM archives as pack.py.

Usage: uv run --no-project scripts/figure/facial.py <GNM cache> <head_sparse_68.txt> <identity_decoder_model.npz> facial.npz
No photos, predictions or external services are used.
"""
from pathlib import Path
import sys
import numpy as np
from scipy.spatial import cKDTree
from identity import carve_rings, identity_data


def region(model, name):
    return model["vertex_groups"][list(model["vertex_group_names"]).index(name)] > 0.5


def head_chart(head, points, offset):
    """Match the common skin surface, avoiding the separate mouth-interior UV island."""
    reference = head["template_vertex_positions"].astype(float)
    uv = head["quad_uvs"].reshape(-1, 2)
    vertices = head["quads"].ravel()
    face = (uv[:, 1] < 0.89) & region(head, "skin")[vertices]
    chart = np.zeros((len(reference), 2))
    chart[vertices[face]] = uv[face]
    distance, index = cKDTree(reference[region(head, "skin")] + offset).query(points)
    mapped = chart[np.flatnonzero(region(head, "skin"))[index]]
    # Central 0.48 x 0.48 of the GNM Head tile, with a feathered margin.
    mapped = (mapped - [0.26, 0.325]) / 0.48
    margin = np.minimum(mapped, 1 - mapped).min(1)
    weight = np.clip(margin / 0.065, 0, 1) * (distance < 1e-5)
    valid = weight > 0
    # Continue the nearest outer skin coordinate across UV cuts. The weight
    # fades there instead of interpolating across unrelated islands.
    nearest = cKDTree(points[valid]).query(points[~valid])[1]
    mapped[~valid] = mapped[valid][nearest]
    return np.column_stack((mapped, weight)).astype("<f4")


def expressions(model, vertices):
    """Project anatomical targets onto the GNM eye and lower-face expression bases.

    Solve once here. Each GPU frame blends seven short actions,
    without unpacking all 383 source directions on the client.
    """
    t = model["template_vertex_positions"][vertices].astype(float) * 1000
    x, y, z = t.T
    a = abs(x)
    e = model["expression_basis"][:350, vertices].astype(float) * 1000
    def bell(cx, cy, cz, wx, wy, wz):
        return np.exp(-(((a-cx)/wx)**2 + ((y-cy)/wy)**2 + ((z-cz)/wz)**2))

    # Bilateral cheek raise and mouth-corner lift, keeping the lips in contact.
    corner = bell(24, 1533, 134, 16, 16, 22)
    cheek = bell(38, 1562, 114, 25, 30, 30)
    smile = np.array([np.sign(x)*(corner*2.7 + cheek*.45),
                      corner*3.4 + cheek*2.2, -corner*1.6 + cheek*1.25]).T
    # Medial brow rises slightly more than the lateral tail.
    brow = bell(24, 1625, 131, 25, 14, 33)
    lift = np.array([np.sign(x)*brow*.24, brow*3.1, brow*.4]).T
    # A small pitch about the mandibular condyles. Constrain the upper lip.
    lower = region(model, "lower_lip")[vertices]
    upper = region(model, "upper_lip")[vertices]
    hinge = np.clip((1537-y)/14, 0, 1)
    hinge = np.where(lower, .88, np.where(upper, -.12, hinge))
    hinge *= np.clip((z-35)/75, 0, 1) * np.clip((y-1440)/48, 0, 1)
    jaw = np.array([0*x, -(z-45)*.045*hinge, (y-1584)*.045*hinge]).T
    weights = 1 + 8*(lower | upper) + 2*region(model, "eye_sockets")[vertices]
    w = np.repeat(np.sqrt(weights), 3)
    # Orbicularis oris narrows and projects the lips. Compression draws
    # their outer borders in, without driving one wet margin through the other.
    lip = bell(0, 1533, 144, 28, 12, 16)
    purse = np.array([-.145*x*lip, -.095*(y-1533)*lip, 2.8*lip]).T
    press = np.array([.025*x*lip, -.23*(y-1533)*lip, -.65*lip]).T
    alar = bell(16, 1563, 139, 9, 8, 11)
    flare = np.array([np.sign(x)*alar*1.1, alar*.36, alar*.45]).T
    pad = bell(39, 1585, 120, 21, 14, 24)
    squint = np.array([-np.sign(x)*pad*.35, 1.65*pad, .95*pad]).T
    targets = np.stack((smile, lift, jaw, purse, press, flare, squint))
    target = targets.reshape(len(targets), -1) * w
    result = np.zeros(targets.shape)
    for start, stop in ((0, 100), (100, 200), (200, 350)):
        basis = e[start:stop].reshape(stop-start, -1)
        active = np.any(basis != 0, axis=0)
        b = basis[:, active] * w[active]
        coef = np.linalg.solve(b @ b.T + 1.5*np.eye(len(b)), b @ target[:, active].T)
        result += (coef.T @ basis).reshape(result.shape)
    # The secondary actions are local. Keep their support off the eye
    # margins and visible lip seam except where those muscles act.
    smooth = lambda t: np.clip(t, 0, 1)**2 * (3 - 2*np.clip(t, 0, 1))
    result[3:5] *= smooth((1568-y)/17)[None, :, None]
    result[5] *= (smooth((y-1543)/11)*smooth((1596-y)/18))[:, None]
    result[6] *= (smooth((y-1555)/18)*smooth((1598-y)/9))[:, None]
    # Separate two-byte planes compress better than little-endian pairs.
    packed = np.rint(result * 500).astype("<i2").view(np.uint8)
    return packed.reshape(-1, 2).T.copy()


def mouth(model):
    """Retain the oral meshes in template coordinates, with their tissue and hinge weights."""
    upper = region(model, "upper_teeth_and_gums")
    lower = region(model, "lower_teeth_and_gums")
    tongue = region(model, "tongue")
    inside = upper | lower | tongue
    ids = np.full(len(inside), -1)
    ids[inside] = np.arange(inside.sum())
    q = model["quads"]
    quads = ids[q[inside[q].all(1)]]
    vertices = np.column_stack((model["template_vertex_positions"], region(model, "teeth"),
                                lower | tongue, tongue))[inside]
    return vertices.astype("<f4"), quads.astype("<u4")


def build(body, head, landmarks, decoder):
    skin = region(body, "skin")
    keep = np.r_[np.flatnonzero(skin), np.flatnonzero(region(body, "eyes"))]
    points = body["template_vertex_positions"].astype(float)
    face = body["vertex_identity_basis"][161:261].astype(float)[:, keep]
    # The 48 high-energy modes use finer quantisation, in pack.py order.
    order = np.argsort(-(face**2).sum((1, 2)))
    indices = np.flatnonzero(region(body, "head")[keep])
    fine = face[order[48:]][:, indices]
    residual = np.rint(fine / 4e-6)
    assert np.abs(residual).max() < 128
    vertices = keep[indices[indices < skin.sum()]]
    offset = points[region(body, "nose_region")].mean(0) - head["template_vertex_positions"][
        region(head, "nose_region")].astype(float).mean(0)
    chart = head_chart(head, points[vertices], offset)
    # GNM Shape's public 68-point layout gives three weighted Head vertices
    # per mark. Transfer those exact surface points to the shared Body mesh.
    sparse = np.loadtxt(landmarks)
    if sparse.shape != (68, 6):
        raise ValueError("Expected the GNM Shape head_sparse_68.txt layout")
    triangle = sparse[:, ::2].astype(int)
    weights = sparse[:, 1::2]
    distance, local = cKDTree(points[vertices]).query(
        head["template_vertex_positions"][triangle].astype(float) + offset)
    if np.max(distance) > 1e-5 or not np.allclose(weights.sum(1), 1, atol=.002):
        raise ValueError("The GNM Head landmarks do not match this Body")
    weights /= weights.sum(1, keepdims=True)
    expression = expressions(body, vertices)
    oral, quads = mouth(body)
    # Keep the wet margins precise. Let light fall off into each nostril
    # with distance from its exterior instead of painting a flat dark hole.
    exterior = region(body, "skin_exterior")
    inside = ~exterior[vertices]
    nasal = inside & ~(region(body, "mouth_sock") | region(body, "eye_sockets"))[vertices]
    depth = cKDTree(points[exterior]).query(points[vertices[nasal]])[0]
    lining = inside.astype(float)
    lining[nasal] = 0.42 + 0.58*np.clip(depth / 0.0045, 0, 1)
    identity = identity_data(body, head, points, offset, keep[indices], face[order][:, indices], decoder, region)
    rings = carve_rings(points[vertices], exterior[vertices])
    return dict(**identity, carveRings=rings, faceVertices=indices.astype("<u4"), facialResidual=residual.astype("i1").view("u1"),
                lining=np.rint(lining * 255).astype("u1"), landmarkIndices=local.astype("<u4"),
                landmarkWeights=weights.astype("<f4"),
                faceChart=chart, expressions=expression, oral=oral, oralQuads=quads)


if __name__ == "__main__":
    root = Path(sys.argv[1]) / "models"
    with np.load(root / "v4_0/gnm_body.npz") as body, np.load(root / "v3_0/gnm_head.npz") as head:
        channels = build(body, head, sys.argv[2], sys.argv[3])
        np.savez(sys.argv[4], **{name: np.ascontiguousarray(data) for name, data in channels.items()})
