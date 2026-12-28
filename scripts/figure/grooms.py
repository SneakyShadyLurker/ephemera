"""Round-trip the studio's comb guides as editable Blender Hair Curves.

blender -b --factory-startup -P scripts/figure/grooms.py -- open /tmp/combs.blend
blender -b /tmp/combs.blend -P scripts/figure/grooms.py -- save
"""
import gzip
import json
import struct
import sys
from pathlib import Path

import bpy

FIGURE = Path(__file__).resolve().parents[2] / "apps/web/src/figure"
GUIDES = FIGURE / "body/combs.json"


def mannequin():
    # The uncompressed template and quad sections of the shipped GNM file.
    with gzip.open(FIGURE / "assets/body.gnm", "rb") as f:
        size, = struct.unpack("<I", f.read(4))
        parts = json.loads(f.read(size))["parts"]

        def read(name, fmt):
            part = parts[name]
            f.seek(4 + size + part["offset"])
            return list(struct.iter_unpack(fmt, f.read(4 * part["length"])))

        pts = read("template", "<fff")
        quads = read("skinQuads", "<IIII")
    head = {i: k for k, i in enumerate(i for i, p in enumerate(pts) if p[1] > 1.415)}
    data = bpy.data.meshes.new("GNM head and shoulders")
    data.from_pydata([(pts[i][0], -pts[i][2], pts[i][1]) for i in head], [],
                     [[head[i] for i in q] for q in quads if all(i in head for i in q)])
    data.polygons.foreach_set("use_smooth", [True] * len(data.polygons))
    obj = bpy.data.objects.new(data.name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.hide_select = True
    return obj


def create(library, target):
    validate(library)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bust = mannequin()
    for name, guides in library.items():
        data = bpy.data.hair_curves.new(name)
        data.add_curves([len(g) // 3 for g in guides])
        for curve, coords in zip(data.curves, guides, strict=True):
            for point, (x, y, z) in zip(curve.points, zip(*[iter(coords)] * 3, strict=True), strict=True):
                point.position = (x * .001, -z * .001, y * .001)
                point.radius = .001
        obj = bpy.data.objects.new(name, data)
        bpy.context.scene.collection.objects.link(obj)
        obj["comb"] = name
        data.surface = bust
        obj.hide_viewport = name != "drape"
    for area in bpy.context.screen.areas:
        if area.type == "VIEW_3D":
            view = area.spaces.active.region_3d
            view.view_location = (0, 0, 1.54)
            view.view_distance = .65
    bpy.ops.wm.save_as_mainfile(filepath=str(target), compress=True)


def validate(library):
    # The renderer addresses these centre lines by index, unlike a field of
    # nearby combs. Do not silently drop one when editing in Sculpt mode.
    for name, count in (("gather", 5), ("plait", 2), ("rows", 4),
                        ("mhSleekPony", 1), ("mhUndercutPony", 1)):
        if len(library.get(name, [])) != count:
            raise ValueError(f"{name} needs exactly {count} ordered guides")
    if any(len(g) < 30 for g in library["rows"]):
        raise ValueError("Keep the ninth point at the nape and a free end on each cornrow")
    for name, guides in library.items():
        if not guides or any(len(g) < 6 or len(g) % 3 for g in guides):
            raise ValueError(f"Missing or incomplete guide in {name}")


def save(path):
    library = {}
    for obj in bpy.context.scene.objects:
        if "comb" not in obj:
            continue
        name = obj["comb"]
        if name in library or not obj.data.curves:
            raise ValueError(f"Duplicate or empty comb: {name}")
        guides = library[name] = []
        for curve in obj.data.curves:
            coords = []
            for point in curve.points:
                x, y, z = obj.matrix_world @ point.position
                coords.extend(round(v * 1000) for v in (x, z, -y))
            guides.append(coords)
    if path.exists() and set(json.loads(path.read_text())) != set(library):
        raise ValueError("Check comb names before replacing the library")
    write_library(path, library)


def write_library(path, library):
    validate(library)
    sections = [f'  {json.dumps(name)}: [\n    ' + ',\n    '.join(map(json.dumps, library[name])) +
                '\n  ]' for name in sorted(library)]
    path.write_text('{\n' + ',\n'.join(sections) + '\n}\n')


if __name__ == "__main__":
    command, *args = sys.argv[sys.argv.index("--") + 1:]
    if command == "open":
        create(json.loads(GUIDES.read_text()), Path(args[0]).resolve())
    elif command == "save":
        save(GUIDES)
    elif command == "makehuman":
        sys.dont_write_bytecode = True
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from makehuman import import_combs

        library = json.loads(GUIDES.read_text())
        library.update(import_combs(library))
        write_library(GUIDES, library)
    else:
        raise ValueError(command)
