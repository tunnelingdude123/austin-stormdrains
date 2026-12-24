#!/usr/bin/env python3
"""Build a single-file interactive explorer for Austin drainage pipes.

Reads the CSV (attributes) and line geometry and writes a self-contained HTML
file with the data embedded. page.py does the packing and fills the template.

Usage:
    python build_explorer.py [floodpro|arcgis|private|all]

Defaults to floodpro, which also writes index.html.
"""

from __future__ import annotations

import csv
import gzip
import json
import math
import sys
from collections import Counter
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from page import write_page

ROOT = Path(__file__).resolve().parent.parent

LOCAL_TZ = ZoneInfo("America/Chicago")

# Categorical columns that are dictionary-encoded in the embedded data.
CAT_FIELDS = {
    "subtype": "SUBTYPE",
    "maintenance": "MAINTENANCE",
    "watershed": "WATERSHED",
    "material": "MATERIAL",
    "shape": "STRUCT_SHAPE",
    "upNodeType": "UP_NODE_TYPE",
    "dnNodeType": "DN_NODE_TYPE",
    "locSource": "LOCATION_SOURCE",
    "dimSource": "DIMEN_SOURCE",
}

# Dataset configurations
DATASETS = {
    "floodpro": {
        "csv": ROOT / "Austin_FloodPro_Drainage_Pipes.csv",
        "geojson": ROOT / "Austin_FloodPro_Drainage_Pipes.geojson",
        "raw": [ROOT / "_raw_features_public.json.gz", ROOT / "_raw_features.json.gz"],
        "meta": ROOT / "metadata_floodpro_merged.json",
        "headers_geojson": ROOT / "Austin_FloodPro_Headers.geojson",
        "manholes_geojson": ROOT / "Austin_FloodPro_Manholes.geojson",
        "output": ROOT / "Austin_FloodPro_Drainage_Pipes_Explorer.html",
        "copies": [ROOT / "index.html"],
        "title": "Austin FloodPro Drainage Pipes",
        "subtitle": "FloodPro layers 5-8 - interactive explorer",
        "source_page": "https://maps.austintexas.gov/floodpro/",
        "source_label": "FloodPro",
        "source_url": "https://maps.austintexas.gov/arcgis/rest/services/FloodPro/Stormdrain_Infrastructure/MapServer",
        "other_dataset": "arcgis",
        "other_label": "ArcGIS",
        "other_title": "Austin ArcGIS Drainage Pipes",
        "other_output": "Austin_ArcGIS_Drainage_Pipes_Explorer.html",
    },
    "arcgis": {
        "csv": ROOT / "Austin_ArcGIS_Drainage_Pipes.csv",
        "geojson": ROOT / "Austin_ArcGIS_Drainage_Pipes.geojson",
        "raw": [ROOT / "_raw_features_arcgis.json.gz"],
        "meta": ROOT / "metadata_arcgis.json",
        "output": ROOT / "Austin_ArcGIS_Drainage_Pipes_Explorer.html",
        "title": "Austin ArcGIS Drainage Pipes",
        "subtitle": "ArcGIS-hosted FeatureServer - interactive explorer",
        "source_page": "https://www.arcgis.com/home/item.html?id=c75669e7185b4a7593fb397b67cbaa43",
        "source_label": "ArcGIS",
        "source_url": "https://services.arcgis.com/0L95CJ0VTaxqcmED/arcgis/rest/services/UTILITIESCOMMUNICATION_DrainagePipe/FeatureServer/0",
        "other_dataset": "floodpro",
        "other_label": "FloodPro",
        "other_title": "Austin FloodPro Drainage Pipes",
        "other_output": "Austin_FloodPro_Drainage_Pipes_Explorer.html",
    },
    "private": {
        "csv": ROOT / "Austin_Private_Drainage_Pipes.csv",
        "geojson": ROOT / "Austin_Private_Drainage_Pipes.geojson",
        "raw": [ROOT / "_raw_features.json.gz"],
        "meta": ROOT / "metadata.json",
        "output": ROOT / "Austin_Private_Drainage_Pipes_Explorer.html",
        "title": "Austin Private Drainage Pipes",
        "subtitle": "FloodPro layer 8 - interactive explorer",
        "source_page": "https://maps.austintexas.gov/floodpro/",
        "source_label": "FloodPro",
        "source_url": "https://maps.austintexas.gov/arcgis/rest/services/FloodPro/Stormdrain_Infrastructure/MapServer/8",
        "other_dataset": "floodpro",
        "other_label": "All FloodPro",
        "other_title": "Austin FloodPro Drainage Pipes",
        "other_output": "Austin_FloodPro_Drainage_Pipes_Explorer.html",
    },
}


def clean(value: str | None) -> str:
    return (value or "").strip()


def number(value: str | None, *, zero_is_null: bool = False) -> int | float | None:
    text = clean(value)
    if not text:
        return None
    try:
        result = float(text)
    except ValueError:
        return None
    if not math.isfinite(result):
        return None
    if zero_is_null and result == 0:
        return None
    if result.is_integer():
        return int(result)
    return round(result, 2)


def parse_epoch(text: str) -> datetime | None:
    """ArcGIS dates are milliseconds since 1970, negative for earlier years."""
    if not text.lstrip("-").isdigit():
        return None
    return datetime(1970, 1, 1, tzinfo=timezone.utc) + timedelta(milliseconds=int(text))


def local_time(value: str | None) -> str | None:
    """A timestamp as Austin wall-clock time."""
    text = clean(value)
    moment = parse_epoch(text)
    return moment.astimezone(LOCAL_TZ).strftime("%Y-%m-%d %H:%M:%S") if moment else text or None


def built_date(value: str | None) -> str | None:
    """A calendar date. The service stores these as midnight UTC."""
    text = clean(value)
    moment = parse_epoch(text)
    return moment.strftime("%Y-%m-%d") if moment else text[:10] or None


def read_features(cfg: dict) -> list[dict]:
    """Line geometry, from the GeoJSON or else the cached raw downloads.

    The merged GeoJSON files are too large for GitHub, so a fresh clone only
    has the compressed downloads.
    """
    if cfg["geojson"].exists():
        print(f"Reading {cfg['geojson'].name} ...")
        with cfg["geojson"].open("r", encoding="utf-8") as f:
            return json.load(f)["features"]
    features: list[dict] = []
    for path in cfg["raw"]:
        print(f"Reading {path.name} ...")
        with gzip.open(path, "rt", encoding="utf-8") as f:
            features += json.load(f)["features"]
    return features


def build_dictionary(rows: list[dict[str, str]], column: str, *, alphabetical: bool = False) -> tuple[list[str], dict[str, int]]:
    counts = Counter()
    for row in rows:
        value = clean(row.get(column))
        if not value:
            if column == "WATERSHED":
                value = "No Data"
            else:
                continue
        counts[value] += 1

    if alphabetical:
        values = sorted(counts, key=lambda v: (v == "No Data", v.lower()))
    else:
        values = sorted(counts, key=lambda v: (v == "No Data", -counts[v], v.lower()))

    return values, {value: i for i, value in enumerate(values)}


def build_dataset(key: str) -> int:
    cfg = DATASETS[key]
    CSV_PATH = cfg["csv"]
    META_PATH = cfg["meta"]

    print(f"Building {key} dataset...")
    print(f"Reading {CSV_PATH.name} ...")
    with CSV_PATH.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        rows = list(reader)
    print(f"  {len(rows):,} attribute rows")

    features = read_features(cfg)
    print(f"  {len(features):,} geometry features")

    # Load point features (headers and manholes)
    header_features: list[dict] = []
    manhole_features: list[dict] = []
    headers_path = cfg.get("headers_geojson")
    manholes_path = cfg.get("manholes_geojson")
    if headers_path and headers_path.exists():
        with headers_path.open("r", encoding="utf-8") as f:
            headers_geojson = json.load(f)
        header_features = headers_geojson.get("features", [])
        print(f"  {len(header_features):,} header points")
    if manholes_path and manholes_path.exists():
        with manholes_path.open("r", encoding="utf-8") as f:
            manholes_geojson = json.load(f)
        manhole_features = manholes_geojson.get("features", [])
        print(f"  {len(manhole_features):,} manhole points")

    geom_by_oid: dict[int, list[list[float]]] = {}
    for feature in features:
        oid = int(feature["properties"]["OBJECTID"])
        geometry = feature.get("geometry") or {}
        if geometry.get("type") != "LineString":
            raise ValueError(f"OBJECTID {oid}: unexpected geometry {geometry.get('type')!r}")
        coords = geometry.get("coordinates") or []
        if len(coords) < 2:
            raise ValueError(f"OBJECTID {oid}: LineString has fewer than 2 points")
        geom_by_oid[oid] = coords

    if len(geom_by_oid) != len(features):
        raise ValueError("Duplicate OBJECTID values in GeoJSON")

    dicts: dict[str, list[str]] = {}
    indexes: dict[str, dict[str, int]] = {}
    for dict_key, column in CAT_FIELDS.items():
        values, index = build_dictionary(
            rows,
            column,
            alphabetical=(dict_key == "watershed"),
        )
        dicts[dict_key] = values
        indexes[dict_key] = index
        print(f"  {dict_key}: {len(values)} categories")

    out_rows: list[list] = []
    total_length = 0.0
    min_lat = min_lon = math.inf
    max_lat = max_lon = -math.inf
    year_min = math.inf
    year_max = -math.inf
    width_min = math.inf
    width_max = -math.inf
    height_min = math.inf
    height_max = -math.inf
    length_min = math.inf
    length_max = -math.inf
    created_min: str | None = None
    created_max: str | None = None
    modified_min: str | None = None
    modified_max: str | None = None
    missing_geometry = 0

    for row in rows:
        oid = int(row["OBJECTID"])
        coords = geom_by_oid.get(oid)
        if coords is None:
            missing_geometry += 1
            continue

        def cat(dict_key: str) -> int:
            value = clean(row.get(CAT_FIELDS[dict_key]))
            if not value and dict_key == "watershed":
                value = "No Data"
            return indexes[dict_key].get(value, -1)

        width = number(row.get("WIDTH_in") or row.get("WIDTH"), zero_is_null=True)
        height = number(row.get("HEIGHT_in") or row.get("HEIGHT"), zero_is_null=True)
        length = number(row.get("SHAPE_LEN_ft"))
        if length is None:
            length = number(row.get("Shape__Length"))
        if length is None:
            length = number(row.get("SHAPE.LEN"))
        year = number(row.get("YEAR_BUILT"))
        built = built_date(row.get("DATE_BUILT"))
        created = local_time(row.get("CREATED_DATE"))
        modified = local_time(row.get("MODIFIED_DATE"))
        comments = clean(row.get("COMMENTS")) or None
        up_node = number(row.get("UP_NODE_ID"))
        dn_node = number(row.get("DN_NODE_ID"))

        if year is not None:
            year_min = min(year_min, year)
            year_max = max(year_max, year)
        if width is not None:
            width_min = min(width_min, width)
            width_max = max(width_max, width)
        if height is not None:
            height_min = min(height_min, height)
            height_max = max(height_max, height)
        if length is not None:
            length_min = min(length_min, length)
            length_max = max(length_max, length)
            total_length += float(length)
        if created:
            created_min = created if created_min is None or created < created_min else created_min
            created_max = created if created_max is None or created > created_max else created_max
        if modified:
            modified_min = modified if modified_min is None or modified < modified_min else modified_min
            modified_max = modified if modified_max is None or modified > modified_max else modified_max

        for lon, lat in coords:
            lon = float(lon)
            lat = float(lat)
            if lon < min_lon:
                min_lon = lon
            if lon > max_lon:
                max_lon = lon
            if lat < min_lat:
                min_lat = lat
            if lat > max_lat:
                max_lat = lat

        out_rows.append(
            [
                oid,
                int(row["DRAINAGE_ID"]),
                cat("subtype"),
                cat("maintenance"),
                cat("watershed"),
                cat("material"),
                cat("shape"),
                width,
                height,
                length,
                year,
                built,
                created,
                modified,
                up_node,
                dn_node,
                cat("upNodeType"),
                cat("dnNodeType"),
                cat("locSource"),
                cat("dimSource"),
                comments,
                coords,
            ]
        )

    if missing_geometry:
        raise ValueError(f"{missing_geometry} CSV rows had no matching GeoJSON geometry")
    if len(out_rows) != len(rows):
        raise ValueError("Output row count does not match input row count")

    with META_PATH.open("r", encoding="utf-8") as f:
        source_meta = json.load(f)

    meta = {
        "count": len(out_rows),
        "uniqueIds": len({r[1] for r in out_rows}),
        "totalLengthFt": round(total_length, 2),
        "totalLengthMiles": round(total_length / 5280.0, 3),
        "meanLengthFt": round(total_length / len(out_rows), 2),
        "minLengthFt": round(length_min, 2),
        "maxLengthFt": round(length_max, 2),
        "yearMin": int(year_min),
        "yearMax": int(year_max),
        "widthMin": int(width_min) if float(width_min).is_integer() else round(width_min, 1),
        "widthMax": int(width_max) if float(width_max).is_integer() else round(width_max, 1),
        "heightMin": int(height_min) if float(height_min).is_integer() else round(height_min, 1),
        "heightMax": int(height_max) if float(height_max).is_integer() else round(height_max, 1),
        "createdMin": created_min,
        "createdMax": created_max,
        "modifiedMin": modified_min,
        "modifiedMax": modified_max,
        "bounds": [round(min_lat, 6), round(min_lon, 6), round(max_lat, 6), round(max_lon, 6)],
        "pulledAtLocal": source_meta.get("pulled_at_local"),
        "pulledAtUtc": source_meta.get("pulled_at_utc"),
        "sourcePage": cfg["source_page"],
        "serviceUrl": cfg["source_url"],
        "layerUrl": cfg["source_url"],
        "layerName": cfg["title"],
        "headerCount": len(header_features),
        "manholeCount": len(manhole_features),
    }

    # The order of the row values is documented in page.COLUMNS.
    payload = {
        "meta": meta,
        "dict": dicts,
        "rows": out_rows,
        "headers": header_features,
        "manholes": manhole_features,
    }
    write_page(payload, cfg)
    print(f"  {meta['count']:,} segments - {meta['totalLengthMiles']:,.2f} miles - {meta['yearMin']}-{meta['yearMax']}")
    return 0


def main() -> int:
    key = sys.argv[1] if len(sys.argv) > 1 else "floodpro"
    if key != "all" and key not in DATASETS:
        print(f"Unknown dataset: {key}. Choose from: {', '.join(DATASETS)}, all")
        return 1
    for name in DATASETS if key == "all" else [key]:
        build_dataset(name)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
