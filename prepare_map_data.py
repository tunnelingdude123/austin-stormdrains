#!/usr/bin/env python3
"""
Turn the cached City downloads into the two datasets behind the maps.

  floodpro  Everything in service: the FloodPro public and private pipes, plus
            the active open channels, bar ditches and linear drains.
  arcgis    The City's full inventory, including lines that are inactive,
            removed, under construction or never built.

Reads the _raw_*.json.gz caches and drainage_domains.json. For each dataset it
writes a CSV (attributes), a GeoJSON (geometry, not kept in git because of its
size) and a metadata file. Street inlets go to Austin_Drainage_Inlets.csv, which
both maps use. Then run build/build_explorer.py for the pages.

Usage:
    python prepare_map_data.py [floodpro|arcgis|inlets]     (default: all)
"""

from __future__ import annotations

import csv
import json
import sys
from collections import Counter
from datetime import datetime

from drainage_common import (
    CSV_FIELDS, INLET_FIELDS, LOCAL_TZ, ROOT, Labels, load_features, normalize, normalize_inlet,
)

OPEN_DRAINAGE = [
    ("_raw_open_channels.json.gz", "Open Channel"),
    ("_raw_bar_ditches.json.gz", "Bar Ditch"),
    ("_raw_linear_drains.json.gz", "Linear Drain"),
]

INLETS = [
    ("_raw_curb_inlets.json.gz", "Curb inlet"),
    ("_raw_grate_inlets.json.gz", "Grate inlet"),
    ("_raw_combo_inlets.json.gz", "Combo inlet"),
    ("_raw_bridge_inlets.json.gz", "Bridge inlet"),
]

DATASETS = {
    "floodpro": {
        "name": "Austin_FloodPro_Drainage_Pipes",
        "pipes": ["_raw_features_public.json.gz", "_raw_features.json.gz"],
        "active_only": True,
        "pulled_from": "metadata_public.json",
        "meta": "metadata_floodpro_merged.json",
        "source_page": "https://maps.austintexas.gov/floodpro/",
        "service_url": "https://maps.austintexas.gov/arcgis/rest/services/FloodPro/Stormdrain_Infrastructure/MapServer",
    },
    "arcgis": {
        "name": "Austin_ArcGIS_Drainage_Pipes",
        "pipes": ["_raw_features_arcgis.json.gz"],
        "active_only": False,
        "pulled_from": "metadata_arcgis.json",
        "meta": "metadata_arcgis.json",
        "source_page": "https://www.arcgis.com/home/item.html?id=c75669e7185b4a7593fb397b67cbaa43",
        "service_url": "https://services.arcgis.com/0L95CJ0VTaxqcmED/arcgis/rest/services/UTILITIESCOMMUNICATION_DrainagePipe/FeatureServer",
    },
}


def check_labels(labels: Labels) -> None:
    if labels.unknown:
        raise ValueError(f"Codes with no label (add them to EXTRA_LABELS in drainage_common.py): {labels.unknown}")


def prepare_inlets() -> None:
    labels = Labels()
    rows = [
        normalize_inlet(feature, labels, kind)
        for filename, kind in INLETS
        for feature in load_features(ROOT / filename)
    ]
    check_labels(labels)
    with (ROOT / "Austin_Drainage_Inlets.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=INLET_FIELDS, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    print(f"  inlets: {len(rows):,}, {dict(Counter(row['STATUS'] for row in rows).most_common())}")


def prepare(key: str) -> None:
    cfg = DATASETS[key]
    labels = Labels()
    rows: list[dict] = []
    shapes: list[dict] = []
    seen: set[int] = set()

    sources = [(name, None) for name in cfg["pipes"]] + OPEN_DRAINAGE
    for filename, subtype in sources:
        added = 0
        for feature in load_features(ROOT / filename):
            if cfg["active_only"] and feature["properties"]["STATUS"] != "ACTIVE":
                continue
            row = normalize(feature, labels, subtype=subtype)
            # DRAINAGE_ID is the City's own ID and is unique across all layers.
            if row["DRAINAGE_ID"] in seen:
                raise ValueError(f"{filename}: DRAINAGE_ID {row['DRAINAGE_ID']} is already in the {key} dataset")
            seen.add(row["DRAINAGE_ID"])
            rows.append(row)
            shapes.append(feature["geometry"])
            added += 1
        print(f"  {filename}: {added:,} segments")

    check_labels(labels)

    # Leave out columns that the City has never filled in.
    fields = [f for f in CSV_FIELDS if any(row[f] is not None for row in rows)]
    with (ROOT / f"{cfg['name']}.csv").open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore", lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)

    with (ROOT / f"{cfg['name']}.geojson").open("w", encoding="utf-8") as f:
        json.dump(
            {
                "type": "FeatureCollection",
                "name": cfg["name"],
                "features": [
                    {
                        "type": "Feature",
                        "id": row["DRAINAGE_ID"],
                        "geometry": shape,
                        "properties": {k: row[k] for k in ("OBJECTID", "DRAINAGE_ID", "SUBTYPE", "STATUS")},
                    }
                    for row, shape in zip(rows, shapes)
                ],
            },
            f,
        )

    pulled = json.loads((ROOT / cfg["pulled_from"]).read_text(encoding="utf-8"))
    total = sum(row["SHAPE_LEN_ft"] or 0 for row in rows)
    meta = {
        "source_page": cfg["source_page"],
        "service_url": cfg["service_url"],
        "other_drainage_source": "metadata_other_drainage.json",
        "feature_count": len(rows),
        "by_type": dict(Counter(row["SUBTYPE"] for row in rows).most_common()),
        "by_status": dict(Counter(row["STATUS"] for row in rows).most_common()),
        "pulled_at_utc": pulled["pulled_at_utc"],
        "pulled_at_local": pulled["pulled_at_local"],
        "prepared_at_local": datetime.now(LOCAL_TZ).strftime("%Y-%m-%d %I:%M:%S %p %Z"),
        "coordinate_system": "WGS84 / EPSG:4326",
        "total_shape_length_ft": round(total, 2),
        "total_shape_length_miles": round(total / 5280, 2),
        "outputs": {"csv": f"{cfg['name']}.csv", "geojson": f"{cfg['name']}.geojson"},
    }
    (ROOT / cfg["meta"]).write_text(json.dumps(meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"  {key}: {len(rows):,} segments, {total / 5280:,.2f} miles")


def main() -> int:
    keys = sys.argv[1:] or [*DATASETS, "inlets"]
    for key in keys:
        if key != "inlets" and key not in DATASETS:
            print(f"Unknown dataset: {key}. Choose from: {', '.join(DATASETS)}, inlets")
            return 1
        print(f"Preparing {key} ...")
        if key == "inlets":
            prepare_inlets()
        else:
            prepare(key)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
