"""Shared helpers for the Austin drainage data scripts: City labels, dates and
the one table layout that every map dataset uses."""

from __future__ import annotations

import gzip
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent
LOCAL_TZ = ZoneInfo("America/Chicago")
DOMAINS_PATH = ROOT / "drainage_domains.json"

EPOCH = datetime(1970, 1, 1, tzinfo=timezone.utc)

# Labels the City uses in its data but leaves out of its published code lists.
EXTRA_LABELS = {
    # 8,754 pipes along the river downtown carry LBL. The City's list has no
    # entry for it; the location matches Lady Bird Lake (formerly Town Lake).
    "WATERSHED": {"LBL": "Lady Bird Lake"},
    "MATERIAL": {"Grass Line": "Grass Lined"},
    "LOCATION_SOURCE": {"TXDOT": "TxDOT"},
}

# Columns translated from City codes to readable labels.
LABEL_FIELDS = [
    "SUBTYPE", "STATUS", "OWNERSHIP", "MAINTENANCE", "WATERSHED", "MATERIAL",
    "STRUCT_SHAPE", "UP_NODE_TYPE", "DN_NODE_TYPE", "SLOPE_EST",
    "UP_ELEV_SOURCE", "DN_ELEV_SOURCE", "LOCATION_SOURCE", "DIMEN_SOURCE",
    "OBSERVATION", "MODELED", "REHAB_METHOD",
]

# Labels that a blank value falls back to.
BLANK_LABELS = {
    "WATERSHED": "No Data",
    "MATERIAL": "No Data",
    "STRUCT_SHAPE": "No Data",
    "OWNERSHIP": "No Data",
    "MAINTENANCE": "No Data",
}

CSV_FIELDS = [
    "OBJECTID", "DRAINAGE_ID", "SUBTYPE", "STATUS", "OWNERSHIP", "MAINTENANCE",
    "WATERSHED", "MATERIAL", "STRUCT_SHAPE", "WIDTH_in", "HEIGHT_in",
    "BOTTOM_WIDTH_in", "TOP_WIDTH_in", "DEPTH_in",
    "LENGTH_ft", "SHAPE_LEN_ft", "YEAR_BUILT", "DATE_BUILT",
    "UP_NODE_ID", "UP_NODE_TYPE", "DN_NODE_ID", "DN_NODE_TYPE",
    "SLOPE", "SLOPE_EST", "UP_INVERT_ft", "DN_INVERT_ft",
    "UP_ELEV_SOURCE", "DN_ELEV_SOURCE", "LOCATION_SOURCE", "DIMEN_SOURCE",
    "OBSERVATION", "MODELED", "REHAB_METHOD", "REHAB_DATE",
    "MAXIMO_ASSET_NUMBER", "MAXIMO_SITE_ID", "COMMENTS",
    "MAP_INDEX", "MAPSCO", "PLACE_ID", "JTX_JOBID", "ENABLED",
    "CREATED_BY", "CREATED_DATE", "MODIFIED_BY", "MODIFIED_DATE",
    "CHECKED_BY", "EDIT_STATUS", "FME_DATE", "GLOBALID",
    "START_LON", "START_LAT", "END_LON", "END_LAT", "SOURCE",
]


INLET_FIELDS = [
    "DRAINAGE_ID", "KIND", "STATUS", "INLET_TYPE", "YEAR_BUILT", "OWNERSHIP",
    "MAINTENANCE", "WATERSHED", "MATERIAL", "DEPTH_TO_BOTTOM", "COMMENTS", "LON", "LAT",
]


def load_features(path: Path) -> list[dict]:
    with gzip.open(path, "rt", encoding="utf-8") as f:
        payload = json.load(f)
    features = payload["features"]
    if len(features) != payload["count"]:
        raise ValueError(f"{path.name}: expected {payload['count']:,} features, got {len(features):,}")
    return features


def timestamp(ms) -> str | None:
    """ArcGIS epoch milliseconds to Austin local time. Handles years before 1970."""
    if ms is None:
        return None
    moment = EPOCH + timedelta(milliseconds=ms)
    return moment.astimezone(LOCAL_TZ).strftime("%Y-%m-%d %H:%M:%S")


def calendar_date(ms) -> str | None:
    """Date-only fields are stored as midnight UTC, so they must not be shifted
    to local time: that would show the day before."""
    if ms is None:
        return None
    return (EPOCH + timedelta(milliseconds=ms)).strftime("%Y-%m-%d")


def normalize_inlet(feature: dict, labels: Labels, kind: str) -> dict:
    p = feature["properties"]
    lon, lat = feature["geometry"]["coordinates"][:2]
    row = {field: _text(p.get(field)) for field in INLET_FIELDS}
    for field in ("STATUS", "INLET_TYPE", "OWNERSHIP", "MAINTENANCE", "WATERSHED", "MATERIAL"):
        row[field] = labels.get(field, p.get(field))
    # The City writes -1 for a depth that nobody measured.
    depth = p.get("DEPTH_TO_BOTTOM")
    row.update(KIND=kind, DEPTH_TO_BOTTOM=depth if depth and depth > 0 else None, LON=round(lon, 7), LAT=round(lat, 7))
    return row


class Labels:
    def __init__(self) -> None:
        self.maps: dict[str, dict[str, str]] = json.loads(DOMAINS_PATH.read_text(encoding="utf-8"))
        for field, extra in EXTRA_LABELS.items():
            self.maps.setdefault(field, {}).update(extra)
        self.unknown: dict[str, set[str]] = {}

    def get(self, field: str, value) -> str | None:
        text = "" if value is None else str(value).strip()
        if not text:
            return BLANK_LABELS.get(field)
        labels = self.maps[field]
        if text in labels:
            return labels[text]
        if text in labels.values():
            return text
        # A few node types and observations hold stray numbers (24, 30, -1).
        if text.lstrip("-").isdigit():
            return None
        self.unknown.setdefault(field, set()).add(text)
        return text


def _round(value, digits: int):
    return None if value is None else round(value, digits)


def _text(value) -> str | None:
    return (str(value).strip() or None) if value is not None else None


def normalize(feature: dict, labels: Labels, *, subtype: str | None = None) -> dict:
    """Turn one raw City feature into a row of the shared table layout.

    `subtype` names the line type for layers that have no SUBTYPE column.
    """
    p = feature["properties"]
    coords = feature["geometry"]["coordinates"]
    raw = dict(p)
    # Linear drains and channels name these columns differently.
    raw.setdefault("WIDTH", p.get("PIPE_WIDTH"))
    raw.setdefault("HEIGHT", p.get("PIPE_HEIGHT"))
    raw.setdefault("MATERIAL", p.get("PIPE_MATERIAL"))

    row = {field: _text(raw.get(field)) for field in CSV_FIELDS}
    for field in LABEL_FIELDS:
        if field == "STRUCT_SHAPE" and "DITCH_SHAPE" in p:
            row[field] = labels.get("DITCH_SHAPE", p["DITCH_SHAPE"]) or "No Data"
        elif field == "SUBTYPE" and subtype:
            row[field] = subtype
        else:
            row[field] = labels.get(field, raw.get(field))

    length = p.get("SHAPE.LEN")
    row.update(
        OBJECTID=p["OBJECTID"],
        DRAINAGE_ID=p["DRAINAGE_ID"],
        WIDTH_in=raw["WIDTH"],
        HEIGHT_in=raw["HEIGHT"],
        BOTTOM_WIDTH_in=p.get("BOTTOM_WIDTH"),
        TOP_WIDTH_in=p.get("TOP_WIDTH"),
        DEPTH_in=p.get("DEPTH"),
        LENGTH_ft=p.get("LENGTH"),
        SHAPE_LEN_ft=_round(length if length is not None else p.get("Shape__Length"), 2),
        UP_INVERT_ft=p.get("UP_INVERT"),
        DN_INVERT_ft=p.get("DN_INVERT"),
        DATE_BUILT=calendar_date(p.get("DATE_BUILT")),
        REHAB_DATE=calendar_date(p.get("REHAB_DATE")),
        CREATED_DATE=timestamp(p.get("CREATED_DATE")),
        MODIFIED_DATE=timestamp(p.get("MODIFIED_DATE")),
        FME_DATE=timestamp(p.get("FME_DATE")),
        START_LON=_round(coords[0][0], 7),
        START_LAT=_round(coords[0][1], 7),
        END_LON=_round(coords[-1][0], 7),
        END_LAT=_round(coords[-1][1], 7),
        SOURCE="Public" if p.get("OWNERSHIP") == "CITY" else "Private",
    )
    return row
