"""Prepare the pedestrians' local head meshes and textures from MakeHuman CC0 assets."""

from __future__ import annotations

import binascii
import gzip
import io
import json
import struct
import subprocess
import zipfile
from collections import defaultdict
from hashlib import sha256
from pathlib import Path

import numpy as np
import requests
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".cache/source/heads"
OUT = ROOT / "public/assets/people"
REV = "3dd4b202ab5c2f1ac47e391d89302e0258ca3803"
REPO = f"https://raw.githubusercontent.com/makehumancommunity/mpfb2/{REV}"
PACK = "https://files2.makehumancommunity.org/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip"


def obj(path):
    verts, uvs, groups = [], [], defaultdict(list)
    group = "mesh"
    for line in path.read_text(encoding="utf8").splitlines():
        tokens = line.split()
        if not tokens:
            continue
        key, *values = tokens
        if key == "v":
            verts.append([float(x) for x in values[:3]])
        elif key == "vt":
            uvs.append([float(x) for x in values[:2]])
        elif key == "g":
            group = values[0]
        elif key == "f":
            groups[group].append(
                tuple(tuple(int(x) - 1 for x in pair.split("/")[:2]) for pair in values)
            )
    return np.asarray(verts), np.asarray(uvs), groups


def ranged(start, end=None):
    header = f"bytes={start}-{end}" if start >= 0 else f"bytes={start}"
    response = requests.get(
        f"{PACK}?part={start}", headers={"Range": header}, timeout=60
    )
    response.raise_for_status()
    if response.status_code != 206:
        raise ValueError("Asset mirror did not return the requested byte range")
    return response.content


def fetch_pack(files):
    if all((CACHE / f).is_file() for f in files):
        return
    tail = ranged(-65536)
    eocd = tail.rfind(b"PK\x05\x06")
    _, _, _, _, entries, size, offset, _ = struct.unpack_from("<4s4H2IH", tail, eocd)
    directory = ranged(offset, offset + size - 1)
    # ZipInfo parses the central directory. Only the selected members are transferred.
    trailer = struct.pack("<4s4H2IH", b"PK\x05\x06", 0, 0, entries, entries, size, 0, 0)
    with zipfile.ZipFile(io.BytesIO(directory + trailer)) as index:
        for name in files:
            info = index.getinfo(name)
            dest = CACHE / name
            if dest.is_file() and binascii.crc32(dest.read_bytes()) == info.CRC:
                continue
            header = ranged(info.header_offset, info.header_offset + 29)
            name_len, extra = struct.unpack_from("<HH", header, 26)
            start = info.header_offset + 30 + name_len + extra
            raw = ranged(start, start + info.compress_size - 1)
            if info.compress_type == zipfile.ZIP_DEFLATED:
                import zlib

                raw = zlib.decompress(raw, -15)
            if len(raw) != info.file_size or binascii.crc32(raw) != info.CRC:
                raise ValueError(name)
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw)


def fetch_core(source):
    path = CACHE / Path(source).name
    if not path.exists():
        r = requests.get(f"{REPO}/{source}", timeout=35)
        r.raise_for_status()
        path.write_bytes(r.content)
    return path


def shape_target(name, count):
    file = fetch_core("src/mpfb/data/targets/" + name + ".target.gz")
    with gzip.open(file, "rt") as stream:
        rows = np.loadtxt(stream)
    delta = np.zeros((count, 3))
    delta[rows[:, 0].astype(int)] = rows[:, 1:4]
    return delta


# Public asset identifiers stay in the preparation tool. The app loads one local atlas.
# (profile, young-to-old blend, individual sculpt, hair, brows, diffuse image)
PROFILES = {
    "resident": (
        "male",
        0.12,
        {"head/head-oval": 0.16},
        "short04",
        "eyebrow006",
        "skins/young_asian_male/young_lightskinned_male_diffuse3.png",
    ),
    "commuter": (
        "male",
        0.47,
        {"head/head-square": 0.29, "chin/chin-width-incr": 0.20},
        "short01",
        "eyebrow002",
        "skins/middleage_asian_male/middleage_lightskinned_male_diffuse2.png",
    ),
    "plait": (
        "female",
        0.09,
        {"head/head-oval": 0.22, "chin/chin-width-decr": 0.12},
        "braid01",
        "eyebrow002",
        "skins/young_asian_female/young_lightskinned_female_diffuse3.png",
    ),
    "plait-round": (
        "female",
        0.35,
        {
            "head/head-round": 0.34,
            "cheek/l-cheek-volume-incr": 0.18,
            "cheek/r-cheek-volume-incr": 0.18,
        },
        "braid01",
        "eyebrow006",
        "skins/middleage_asian_female/middleage_lightskinned_female_diffuse2.png",
    ),
    "senior": (
        "male",
        0.95,
        {"chin/chin-bones-incr": 0.15},
        "short04",
        "eyebrow006",
        "skins/old_asian_male/old_lightskinned_male_diffuse2.png",
    ),
}
ATLAS_SIZE = 2048
REFERENCE = np.array([202.0, 157.0, 131.0])
# Original UV rectangles use OBJ (bottom-left) convention. Destination rectangles
# use image pixels. Leave room between patches so mip generation never touches a neighbour.
FACE = (0.637, 0.143, 0.998, 0.824)
NECK = (0.236, 0.843, 0.526, 0.981)
MOUTH = (0.75, 0.004, 0.932, 0.142)
SOCKET = (0.006, 0.541, 0.158, 0.641)
FACE_TILES = [
    (6, 6, 517, 968),
    (533, 6, 517, 968),
    (1060, 6, 517, 968),
    (6, 991, 517, 968),
    (533, 991, 517, 968),
]
NECK_TILES = [(1600, 6 + i * 137, 280, 128) for i in range(5)]
MOUTH_TILE = (1610, 711, 176, 132)
SOCKET_TILE = (1795, 710, 185, 130)
EYE_TILE = (1600, 863, 432, 432)
HAIR_TILES = {
    "braid01": (1060, 991, 514, 514),
    "short04": (1595, 1311, 436, 436),
    "short01": (1060, 1524, 498, 498),
    "silver": (1595, 1763, 265, 265),
}
UNIT = (0.0, 0.0, 1.0, 1.0)


def proxy(path, posed):
    vertices, uv, groups = obj(path.with_suffix(".obj"))
    lines = path.with_suffix(".mhclo").read_text(encoding="utf8").splitlines()
    scale = np.ones(3)
    refs, weights, offsets = [], [], []
    reading = False
    for line in lines:
        s = line.split()
        if not s:
            continue
        if s[0] in ("x_scale", "y_scale", "z_scale"):
            axis = "xyz".index(s[0][0])
            scale[axis] = abs(posed[int(s[1]), axis] - posed[int(s[2]), axis]) / float(
                s[3]
            )
        if s[0] == "verts":
            reading = True
        elif reading and s[0].isdigit():
            if len(s) == 1:
                refs.append([int(s[0])] * 3)
                weights.append([1, 0, 0])
                offsets.append([0, 0, 0])
            else:
                refs.append([int(x) for x in s[:3]])
                weights.append([float(x) for x in s[3:6]])
                offsets.append([float(x) for x in s[6:9]])
            if len(refs) == len(vertices):
                break
    refs = np.asarray(refs)
    weights = np.asarray(weights)
    assert len(refs) == len(vertices), path
    fitted = (posed[refs] * weights[:, :, None]).sum(axis=1) + np.asarray(
        offsets
    ) * scale
    return fitted, uv, [q for group in groups.values() for q in group], refs, weights


def to_pixels(uv, size):
    return np.stack(
        [uv[..., 0] * size[0] - 0.5, (1.0 - uv[..., 1]) * size[1] - 0.5], axis=-1
    )


def paint_brows(image, asset, base, base_uv, skin_faces, gray):
    # The brow proxy's binding identifies its spot on the underlying face UV.
    # Bake fine hairs there once to avoid a translucent card hovering above the skin.
    _, uv, quads, refs, weights = proxy(CACHE / "eyebrows" / asset / asset, base)
    uv_for_vertex = {
        i: j
        for q in skin_faces
        for i, j in q
        if FACE[0] < base_uv[j, 0] and base_uv[j, 1] > FACE[1]
    }
    dest_uv = (
        base_uv[[[uv_for_vertex[i] for i in ids] for ids in refs]] * weights[:, :, None]
    ).sum(axis=1)
    dst = to_pixels(dest_uv, image.size)
    source = np.asarray(
        Image.open(CACHE / "eyebrows" / asset / (asset + ".png")).convert("RGBA"),
        dtype=float,
    )
    src = to_pixels(uv, (source.shape[1], source.shape[0]))
    overlay = np.zeros((image.height, image.width, 4), dtype=np.uint8)
    for q in quads:
        for k in range(1, len(q) - 1):
            vi, ui = np.asarray([q[0], q[k], q[k + 1]]).T
            tri = dst[vi]
            x0, y0 = np.floor(tri.min(0)).astype(int)
            x1, y1 = np.ceil(tri.max(0)).astype(int)
            yy, xx = np.mgrid[y0 : y1 + 1, x0 : x1 + 1]
            basis = (tri[1:] - tri[0]).T
            if abs(np.linalg.det(basis)) < 1.0e-8:
                continue
            coords = (np.stack([xx, yy], axis=-1) - tri[0]) @ np.linalg.inv(basis).T
            w = np.dstack([1.0 - coords.sum(axis=-1), coords])
            keep = (w >= -1.0e-5).all(axis=-1)
            loc = w[keep] @ src[ui]
            x, y = np.rint(loc).astype(int).T
            rgba = source[
                y.clip(0, source.shape[0] - 1), x.clip(0, source.shape[1] - 1)
            ].copy()
            rgba[:, :3] = np.minimum(
                255,
                rgba[:, :3] * (0.48 if gray else 0.67)
                + ([75, 64, 53] if gray else [28, 20, 17]),
            )
            rgba[:, 3] *= 0.85 if gray else 0.89
            overlay[yy[keep], xx[keep]] = rgba.astype(np.uint8)
    return Image.alpha_composite(
        image.convert("RGBA"), Image.fromarray(overlay)
    ).convert("RGB")


def local_uv(uv, source, tile):
    x, y, w, h = tile
    left, bottom, right, top = source
    # glTF UV origin is at the image's upper left.
    return (
        (x + (uv[0] - left) / (right - left) * w) / ATLAS_SIZE,
        (y + (top - uv[1]) / (top - bottom) * h) / ATLAS_SIZE,
    )


def paste_tile(atlas, image, source, tile):
    left, bottom, right, top = source
    x, y, w, h = tile
    box = (
        round(left * image.width),
        round((1 - top) * image.height),
        round(right * image.width),
        round((1 - bottom) * image.height),
    )
    tile_im = image.crop(box).resize((w, h), Image.Resampling.LANCZOS).convert("RGBA")
    # Extend the edge texels into the gutter before generating mipmaps in Three.
    padded = np.pad(np.asarray(tile_im), ((4, 4), (4, 4), (0, 0)), mode="edge")
    atlas.paste(Image.fromarray(padded), (x - 4, y - 4))


def region(uv):
    u, v = uv
    if u > 0.60 and v > 0.143:
        return "face"
    if u > 0.60:
        return "mouth"
    if v > 0.83:
        return "neck"
    return "socket"


def skin_texture(path, brow, base, uv, skin, gray):
    image = Image.open(CACHE / path).convert("RGB")
    image = paint_brows(image, brow, base, uv, skin, gray)
    cheeks = [
        j
        for q in skin
        for i, j in q
        if 0.26 < abs(base[i, 0]) < 0.54
        and 6.83 < base[i, 1] < 7.04
        and base[i, 2] > 1.12
        and region(uv[j]) == "face"
    ]
    coords = to_pixels(uv[cheeks], image.size).round().astype(int)
    rgb = np.asarray(image)
    anchor = np.median(rgb[coords[:, 1], coords[:, 0]], axis=0)
    gain = REFERENCE / anchor
    rgb = (rgb * gain).clip(0, 255).astype(np.uint8)
    # Include pixels that belong to the head/neck (and a gutter), never adjacent body artwork.
    mask = Image.new("L", image.size)
    draw = ImageDraw.Draw(mask)
    for q in skin:
        px = to_pixels(uv[[j for i, j in q]], image.size)
        polygon = [tuple(x) for x in px]
        draw.polygon(polygon, fill=255)
        draw.line(polygon + [polygon[0]], fill=255, width=12)
    return Image.composite(
        Image.fromarray(rgb),
        Image.new("RGB", image.size, tuple(REFERENCE.astype(int))),
        mask,
    )


def hair_texture(path, gray=False):
    image = Image.open(path).convert("RGBA")
    pixels = np.asarray(image).copy()
    luma = pixels[:, :, :3] @ np.array([0.30, 0.55, 0.15])
    valid = pixels[:, :, 3] > 160
    black, white = np.percentile(luma[valid], [5, 95])
    grain = np.clip((luma - black) / max(white - black, 1.0), 0, 1)
    dark, light = (
        ([86, 82, 76], [185, 181, 170]) if gray else ([23, 21, 21], [74, 58, 50])
    )
    pixels[:, :, :3] = np.array(dark) + (np.array(light) - dark) * grain[:, :, None]
    return Image.fromarray(pixels)


def brown_eyes(path):
    pixels = np.array(Image.open(path).convert("RGBA"))
    # Preserve the sclera, vessels and pupil; soften the red cast of the two iris disks.
    rgb = pixels[:, :, :3].astype(float)
    red, green, blue = rgb.transpose(2, 0, 1)
    yy, xx = np.mgrid[: pixels.shape[0], : pixels.shape[1]]
    x, y = xx / pixels.shape[1], yy / pixels.shape[0]
    iris = (
        np.minimum(
            (x - 0.705) ** 2 + (y - 0.296) ** 2, (x - 0.291) ** 2 + (y - 0.708) ** 2
        )
        < 0.118**2
    )
    warmth = np.clip((red - green - 6) / 28, 0, 1) * iris
    pixels[:, :, 0] = red - warmth * 0.22 * (red - green)
    pixels[:, :, 1] = green + warmth * 0.25 * (red - green)
    pixels[:, :, 2] = blue + warmth * 0.19 * (red - blue)
    return Image.fromarray(pixels)


def posed_head(base, profile):
    gender, age, sculpts, *_ = profile
    young = shape_target(f"macrodetails/asian-{gender}-young", len(base))
    old = shape_target(f"macrodetails/asian-{gender}-old", len(base))
    v = base + young * (1 - age) + old * age
    for name, weight in sculpts.items():
        v += weight * shape_target(name, len(base))
    return v


def head_space(v, groups, skin, senior):
    eye_ids = sorted({i for q in groups["joint-l-eye"] for i, j in q})
    eye = v[eye_ids].mean(0)
    crown = v[[i for q in skin for i, j in q], 1].max()
    lateral = (0.0327 if senior else 0.0333) / eye[0]
    vertical = 0.122 / (crown - eye[1])
    depth = 0.5 * (lateral + vertical)

    def convert(points):
        return np.stack(
            [
                0.076 + (points[:, 2] - eye[2]) * depth,
                0.014 + (points[:, 1] - eye[1]) * vertical,
                -points[:, 0] * lateral,
            ],
            axis=1,
        )

    return convert


def surface(points, uv, faces, tile_for_uv, part):
    # Smooth the shared geometric vertices, then split at UV seams for the GPU.
    corners = []
    indices = []
    lookup = {}
    normal = np.zeros_like(points)
    for q in faces:
        tile, rect = tile_for_uv(uv[q[0][1]])
        poly = []
        for i, j in q:
            key = (i, j)
            if key not in lookup:
                lookup[key] = len(corners)
                corners.append((i, local_uv(uv[j], rect, tile)))
            poly.append(lookup[key])
        for k in range(1, len(q) - 1):
            ids = [q[n][0] for n in (0, k, k + 1)]
            a, b, c = points[ids]
            n = np.cross(b - a, c - a)
            if np.dot(n, n) < 1.0e-18:
                continue
            normal[ids] += n
            indices.extend((poly[0], poly[k], poly[k + 1]))
    normal /= np.maximum(1.0e-14, np.linalg.norm(normal, axis=1, keepdims=True))
    ids = np.array([i for i, u in corners])
    return (
        points[ids],
        normal[ids],
        np.array([u for i, u in corners]),
        np.full(len(corners), part, np.uint8),
        np.asarray(indices, np.uint32),
    )


def build():
    CACHE.mkdir(parents=True, exist_ok=True)
    OUT.mkdir(parents=True, exist_ok=True)
    base, uv, groups = obj(fetch_core("src/mpfb/data/3dobjs/base.obj"))
    skin = [
        q
        for q in groups["body"]
        if min(base[i, 1] for i, j in q) > 5.50
        and max(abs(base[i, 0]) for i, j in q) < 1.01
    ]
    eye = "eyes/high-poly/high-poly"
    hair_names = set(row[3] for row in PROFILES.values())
    files = [eye + ".obj", eye + ".mhclo", "eyes/materials/brown_eye.png"]
    for row in PROFILES.values():
        files.append(row[-1])
    for brow in {row[4] for row in PROFILES.values()}:
        files.extend(
            f"eyebrows/{brow}/{brow}." + ext for ext in ("obj", "mhclo", "png")
        )
    for hair in hair_names:
        files.extend(f"hair/{hair}/{hair}." + ext for ext in ("obj", "mhclo"))
        files.append(f"hair/{hair}/{hair}_diffuse.png")
    files = sorted(set(files))
    fetch_pack(files)
    digest = sha256()
    for filename in files:
        digest.update(
            filename.encode() + b"\0" + sha256((CACHE / filename).read_bytes()).digest()
        )
    if (
        digest.hexdigest()
        != "dda94842b19d409d6e3d2af2cb7746eb437ad7ff6bae83471328e88f015462a7"
    ):
        raise ValueError("MakeHuman system assets differ from the release sources")
    atlas = Image.new("RGBA", (ATLAS_SIZE, ATLAS_SIZE), (202, 157, 131, 255))
    eye_map = brown_eyes(CACHE / "eyes/materials/brown_eye.png")
    paste_tile(atlas, eye_map, UNIT, EYE_TILE)
    for hair, tile in HAIR_TILES.items():
        item = "short04" if hair == "silver" else hair
        paste_tile(
            atlas,
            hair_texture(CACHE / f"hair/{item}/{item}_diffuse.png", hair == "silver"),
            UNIT,
            tile,
        )
    models = {}
    for idx, (name, row) in enumerate(PROFILES.items()):
        senior = name == "senior"
        posed = posed_head(base, row)
        convert = head_space(posed, groups, skin, senior)
        local = convert(posed)
        # Ease the nape into the existing collar. Keep the protruding chin intact.
        down = np.clip((6.56 - base[:, 1]) / 0.92, 0, 1)
        back = np.clip((0.076 - local[:, 0]) / 0.04, 0, 1)
        fade = down**2 * (3 - 2 * down) * back**2 * (3 - 2 * back)
        neck_center = -0.045 if senior else -0.016
        x = local[:, 0] + 0.042
        z = local[:, 2]
        radial = np.maximum(1, np.sqrt((x / 0.052) ** 2 + (z / 0.056) ** 2))
        local[:, 0] = (1 - fade) * local[:, 0] + fade * (neck_center + x / radial)
        local[:, 2] = z * (1 - fade + fade / radial)
        local[:, 1] = (
            local[:, 1] * (1 - fade) + (-0.183 + 0.075 * (base[:, 1] - 5.67)) * fade
        )
        skin_map = skin_texture(row[-1], row[4], base, uv, skin, senior)
        tiles = {
            "face": (FACE_TILES[idx], FACE),
            "neck": (NECK_TILES[idx], NECK),
            "mouth": (MOUTH_TILE, MOUTH),
            "socket": (SOCKET_TILE, SOCKET),
        }
        for label, (tile, rect) in tiles.items():
            if label in ("neck", "face") or idx == 0:
                paste_tile(atlas, skin_map, rect, tile)
        head = surface(local, uv, skin, lambda u: tiles[region(u)], 0)
        eyes, euv, eye_faces, *_ = proxy(CACHE / eye, posed)
        # The optional transparent cornea in the source maps to an empty atlas disk.
        # Keep the opaque eyeballs, with the local material providing the wet highlight.
        alpha = np.asarray(eye_map)[:, :, 3]
        eye_faces = [
            q
            for q in eye_faces
            if alpha[
                tuple(
                    to_pixels(euv[[j for i, j in q]].mean(0), eye_map.size)
                    .round()
                    .astype(int)[::-1]
                )
            ]
            > 128
        ]
        eyeballs = surface(convert(eyes), euv, eye_faces, lambda _: (EYE_TILE, UNIT), 1)
        hair = row[3]
        strands, huv, hfaces, *_ = proxy(CACHE / f"hair/{hair}/{hair}", posed)
        haircut = surface(
            convert(strands),
            huv,
            hfaces,
            lambda _: (HAIR_TILES["silver" if senior else hair], UNIT),
            2,
        )
        parts = [head, eyeballs, haircut]
        offset = 0
        idxs = []
        for pos, _, _, _, ids in parts:
            idxs.append(ids + offset)
            offset += len(pos)
        models[name] = [np.concatenate(col) for col in zip(*[p[:4] for p in parts])] + [
            np.concatenate(idxs)
        ]
        print(name, len(models[name][0]), len(models[name][-1]) // 3, flush=True)
    atlas.save(OUT / "portraits.webp", quality=86, method=6, exact=True)
    export_glb(models)


def far_indices(points, indices):
    # Use the simplifier already supplied with Three's development dependencies.
    # Both detail levels retain the same vertex attributes, UV seams and texture.
    source = """
const fs = require('node:fs')
const { createRequire } = require('node:module')
const development = createRequire(fs.realpathSync('node_modules/@types/three/package.json'))
const { MeshoptSimplifier } = development('meshoptimizer')
const bytes = fs.readFileSync(0)
const array = Uint8Array.from(bytes).buffer
const count = new Uint32Array(array, 0, 1)[0]
const pos = new Float32Array(array, 4, count * 3)
const indices = new Uint32Array(array, 4 + pos.byteLength)
MeshoptSimplifier.ready.then(() => {
    const target = Math.floor(indices.length / 3 * .20) * 3
    const [lod] = MeshoptSimplifier.simplify(indices, pos, 3, target, .026)
    process.stdout.write(Buffer.from(lod.buffer, lod.byteOffset, lod.byteLength))
})
"""
    data = (
        struct.pack("<I", len(points))
        + points.astype("<f4").tobytes()
        + indices.astype("<u4").tobytes()
    )
    output = subprocess.run(
        ["node", "-e", source],
        cwd=ROOT,
        input=data,
        stdout=subprocess.PIPE,
        check=True,
    )
    result = np.frombuffer(output.stdout, dtype="<u4")
    if not 0 < len(result) < len(indices) or len(result) % 3:
        raise ValueError("Invalid simplified face")
    return result


def export_glb(models):
    blob = bytearray()
    doc = {
        "asset": {
            "version": "2.0",
            "generator": "CityWalk pedestrian asset preparation",
        },
        "scene": 0,
        "scenes": [{"nodes": []}],
        "nodes": [],
        "meshes": [],
        "bufferViews": [],
        "accessors": [],
        "buffers": [],
        "images": [{"uri": "portraits.webp"}],
        "textures": [{"extensions": {"EXT_texture_webp": {"source": 0}}}],
        "materials": [
            {
                "name": "Pedestrian atlas",
                "alphaMode": "MASK",
                "alphaCutoff": 0.4,
                "doubleSided": True,
                "pbrMetallicRoughness": {
                    "baseColorTexture": {"index": 0},
                    "metallicFactor": 0,
                    "roughnessFactor": 0.78,
                },
            }
        ],
        "extensionsUsed": ["KHR_mesh_quantization", "EXT_texture_webp"],
        "extensionsRequired": ["KHR_mesh_quantization", "EXT_texture_webp"],
    }

    def view(data, target, stride=None):
        blob.extend(bytes(-len(blob) % 4))
        item = {
            "buffer": 0,
            "byteOffset": len(blob),
            "byteLength": len(data),
            "target": target,
        }
        if stride:
            item["byteStride"] = stride
        doc["bufferViews"].append(item)
        blob.extend(data)
        return len(doc["bufferViews"]) - 1

    def accessor(
        view_id, offset, kind, component, count, normalized=False, values=None
    ):
        item = {
            "bufferView": view_id,
            "byteOffset": offset,
            "type": kind,
            "componentType": component,
            "count": count,
        }
        if normalized:
            item["normalized"] = True
        if values is not None:
            item.update(
                min=values.min(axis=0).tolist(), max=values.max(axis=0).tolist()
            )
        doc["accessors"].append(item)
        return len(doc["accessors"]) - 1

    for name, (points, normals, uv, parts, indices) in models.items():
        if (
            len(points) >= 65536
            or not np.isfinite(points).all()
            or np.abs(points).max() >= 1
        ):
            raise ValueError(f"Invalid head coordinates in {name}")
        # Four-byte aligned vertex layout for WebGL, including the two padded VEC3s.
        buffer = np.zeros((len(points), 20), np.uint8)
        quantized = np.rint(points * 32767).astype("<i2")
        buffer[:, :6] = quantized.view(np.uint8).reshape(-1, 6)
        buffer[:, 8:11] = (
            np.rint(np.clip(normals, -1, 1) * 127).astype("i1").view(np.uint8)
        )
        buffer[:, 12:16] = (
            np.rint(np.clip(uv, 0, 1) * 65535)
            .astype("<u2")
            .view(np.uint8)
            .reshape(-1, 4)
        )
        buffer[:, 16] = parts
        v = view(buffer.tobytes(), 34962, 20)
        attrs = {
            "POSITION": accessor(v, 0, "VEC3", 5122, len(points), True, quantized),
            "NORMAL": accessor(v, 8, "VEC3", 5120, len(points), True),
            "TEXCOORD_0": accessor(v, 12, "VEC2", 5123, len(points), True),
            "_REGION": accessor(v, 16, "SCALAR", 5121, len(points)),
        }
        far = far_indices(points, indices)
        for suffix, triangles in [("", indices), ("-far", far)]:
            ix = accessor(
                view(triangles.astype("<u2").tobytes(), 34963),
                0,
                "SCALAR",
                5123,
                len(triangles),
            )
            mesh_id = len(doc["meshes"])
            doc["nodes"].append({"name": name + suffix, "mesh": mesh_id})
            doc["scenes"][0]["nodes"].append(mesh_id)
            doc["meshes"].append(
                {"primitives": [{"attributes": attrs, "indices": ix, "material": 0}]}
            )
        print(f"{name} triangles {len(indices) // 3} / {len(far) // 3}", flush=True)
    blob.extend(bytes(-len(blob) % 4))
    doc["buffers"].append({"byteLength": len(blob)})
    metadata = json.dumps(doc, separators=(",", ":")).encode()
    metadata += b" " * (-len(metadata) % 4)
    body = (
        struct.pack("<I4s", len(metadata), b"JSON")
        + metadata
        + struct.pack("<I4s", len(blob), b"BIN\0")
        + blob
    )
    (OUT / "portraits.glb").write_bytes(
        struct.pack("<4sII", b"glTF", 2, len(body) + 12) + body
    )


if __name__ == "__main__":
    build()
