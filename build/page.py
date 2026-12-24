"""Turn a dataset payload into a self-contained explorer page.

build_explorer.py assembles the payload (rows, dictionaries, metadata). This
module packs it into compact columns, compresses it, and fills template.html.
The result is one HTML file that opens from disk or a web server; only the
background map tiles need a connection.
"""

from __future__ import annotations

import base64
import gzip
import html
import json
import re
from datetime import datetime, timezone
from pathlib import Path

BUILD = Path(__file__).resolve().parent
TEMPLATE_PATH = BUILD / "template.html"
VENDOR = BUILD / "vendor"

APP_PARTS = [
    BUILD / "app-00-core.js",
    BUILD / "app-10-ui.js",
    BUILD / "app-11-detail.js",
    BUILD / "app-20-map.js",
    BUILD / "app-30-init.js",
]

# Coordinates are stored as whole millionths of a degree (about 10 cm).
SCALE = 1_000_000

# The compressed data is split into several script tags so the loading bar can
# follow the download.
CHUNK = 256 * 1024

# Name of each payload row column, in order. None is the geometry. Status is
# empty when every line in a dataset has the same one.
COLUMNS = [
    "oid", "id", "subtype", "maintenance", "watershed", "material", "shape",
    "width", "height", "length", "year", "dateBuilt", "created", "modified",
    "upNode", "dnNode", "upNodeType", "dnNodeType", "locSource", "dimSource",
    "comments", None, "status", "channelSize",
]
GEOMETRY = COLUMNS.index(None)
TIME_COLUMNS = {"dateBuilt", "created", "modified"}

INLET_FIELDS = [
    "KIND", "STATUS", "INLET_TYPE", "YEAR_BUILT", "OWNERSHIP", "MAINTENANCE",
    "MATERIAL", "DEPTH_TO_BOTTOM", "COMMENTS",
]

# Attributes shown when a point is clicked.
POINT_FIELDS = {
    "headers": ["HEADER_TYPE", "YEAR_BUILT", "STRUC_SHAPE", "WIDTH", "HEIGHT", "COMMENTS"],
    "manholes": ["MANHOLE_TYPE", "YEAR_BUILT", "MATERIAL", "COVER_DIAM", "DEPTH_TO_BOTTOM", "COMMENTS"],
    "inlets": INLET_FIELDS,
    "otherInlets": INLET_FIELDS,
}


def decode_line(encoded: str) -> list[tuple[float, float]]:
    """Read the older delta + base-36 geometry string (1e-5 degrees)."""
    values = [int(part, 36) for part in encoded.split(",")]
    points, x, y = [], 0, 0
    for dx, dy in zip(values[::2], values[1::2]):
        x, y = x + dx, y + dy
        points.append((x / 100_000, y / 100_000))
    return points


def to_seconds(value: str | None) -> int | None:
    """'YYYY-MM-DD[ HH:MM:SS]' as seconds, keeping the wall-clock time as is."""
    if not value:
        return None
    moment = datetime.fromisoformat(value).replace(tzinfo=timezone.utc)
    return int(moment.timestamp())


def spatial_key(x: int, y: int) -> int:
    """Interleave coordinate bits so that nearby lines end up side by side."""
    x, y = (x + 180 * SCALE) >> 7, (y + 90 * SCALE) >> 7
    key = 0
    for bit in range(22):
        key |= ((x >> bit) & 1) << (2 * bit) | ((y >> bit) & 1) << (2 * bit + 1)
    return key


def pack_rows(rows: list[list]) -> dict:
    lines = []
    for row in rows:
        geometry = row[GEOMETRY]
        points = decode_line(geometry) if isinstance(geometry, str) else geometry
        lines.append([(round(float(p[0]) * SCALE), round(float(p[1]) * SCALE)) for p in points])

    order = sorted(range(len(rows)), key=lambda i: spatial_key(*lines[i][0]))

    columns = {}
    for index, name in enumerate(COLUMNS[:len(rows[0])]):
        if name is None:
            continue
        values = [rows[i][index] for i in order]
        columns[name] = [to_seconds(v) for v in values] if name in TIME_COLUMNS else values

    counts, deltas, last_x, last_y = [], [], 0, 0
    for i in order:
        # Rounding can make neighbouring vertices equal; keep only real moves.
        line = [p for k, p in enumerate(lines[i]) if k == 0 or p != lines[i][k - 1]]
        if len(line) == 1:
            line *= 2
        counts.append(len(line))
        for x, y in line:
            deltas += (x - last_x, y - last_y)
            last_x, last_y = x, y
    return {"columns": columns, "counts": counts, "deltas": deltas}


def pack_points(features: list[dict], fields: list[str]) -> dict:
    ids, coords, info = [], [], []
    for feature in features:
        position = (feature.get("geometry") or {}).get("coordinates") or []
        if len(position) < 2:
            continue
        props = feature.get("properties") or {}
        ids.append(props.get("DRAINAGE_ID"))
        coords += (round(position[0] * SCALE), round(position[1] * SCALE))
        info.append([props.get(field) for field in fields])
    return {"ids": ids, "coords": coords, "fields": fields, "info": info}


def pack(payload: dict, cfg: dict) -> bytes:
    data = {
        "meta": {**payload["meta"], "exportName": Path(cfg["output"]).stem.replace("_Explorer", "").lower()},
        "dict": payload["dict"],
        **pack_rows(payload["rows"]),
        "points": {
            kind: pack_points(payload.get(kind) or [], fields)
            for kind, fields in POINT_FIELDS.items()
        },
    }
    text = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    return gzip.compress(text.encode("utf-8"), compresslevel=9, mtime=0)


def data_scripts(packed: bytes) -> str:
    text = base64.b64encode(packed).decode("ascii")
    return "\n".join(
        f'<script type="text/plain" class="pipe-data">{text[i:i + CHUNK]}</script>'
        for i in range(0, len(text), CHUNK)
    )


def render(payload: dict, cfg: dict) -> str:
    packed = pack(payload, cfg)
    chunk_count = -(-(4 * -(-len(packed) // 3)) // CHUNK)
    values = {
        "TITLE": html.escape(cfg["title"]),
        "SUBTITLE": html.escape(cfg["subtitle"]),
        "COUNT": f"{payload['meta']['count']:,}",
        "SOURCE_PAGE": html.escape(cfg["source_page"]),
        "SOURCE_LABEL": html.escape(cfg["source_label"]),
        "SOURCE_URL": html.escape(cfg["source_url"]),
        "OTHER_OUTPUT": html.escape(cfg["other_output"]),
        "OTHER_TITLE": html.escape(cfg["other_title"]),
        "OTHER_LABEL": html.escape(cfg["other_label"]),
        "CHUNKS": str(chunk_count),
        "LEAFLET_CSS": (VENDOR / "leaflet.css").read_text(encoding="utf-8"),
        "LEAFLET_JS": (VENDOR / "leaflet.js").read_text(encoding="utf-8").replace("//# sourceMappingURL=leaflet.js.map", ""),
        "APP_JS": "\n\n".join(path.read_text(encoding="utf-8") for path in APP_PARTS),
        "PIPE_DATA": data_scripts(packed),
    }
    template = TEMPLATE_PATH.read_text(encoding="utf-8")
    missing = set(re.findall(r"\{\{([A-Z_]+)\}\}", template)) ^ set(values)
    if missing:
        raise ValueError(f"template.html and page.py disagree about: {', '.join(sorted(missing))}")
    return re.sub(r"\{\{([A-Z_]+)\}\}", lambda match: values[match.group(1)], template)


def write_page(payload: dict, cfg: dict) -> None:
    page = render(payload, cfg)
    for path in [cfg["output"], *cfg.get("copies", [])]:
        path.write_text(page, encoding="utf-8", newline="\n")
        print(f"Wrote {path.name} ({path.stat().st_size / 1e6:.2f} MB)")
