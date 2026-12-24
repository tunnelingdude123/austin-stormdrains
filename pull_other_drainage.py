#!/usr/bin/env python3
"""
Pull the City of Austin drainage features that are not pipes: open channels, bar
ditches, linear drains and street inlets. Also saves the City's code lists,
which the map data uses for its labels.

Outputs (in this folder):
  _raw_open_channels.json.gz
  _raw_bar_ditches.json.gz
  _raw_linear_drains.json.gz
  _raw_curb_inlets.json.gz, _raw_grate_inlets.json.gz
  _raw_combo_inlets.json.gz, _raw_bridge_inlets.json.gz
  drainage_domains.json
  metadata_other_drainage.json

Requires: Python 3.9+
"""

from __future__ import annotations

import gzip
import json
from datetime import datetime, timezone

import pull_headers_manholes as arcgis
from drainage_common import DOMAINS_PATH, LOCAL_TZ, ROOT

SERVICE = (
    "https://services.arcgis.com/0L95CJ0VTaxqcmED/arcgis/rest/services/"
    "UTILITIESCOMMUNICATION_{}/FeatureServer/0"
)
LAYERS = [
    ("Open Channel", "OpenChannel", "_raw_open_channels.json.gz"),
    ("Bar Ditch", "BarDitch", "_raw_bar_ditches.json.gz"),
    ("Linear Drain", "LinearDrain", "_raw_linear_drains.json.gz"),
    ("Curb Inlet", "CurbInlet", "_raw_curb_inlets.json.gz"),
    ("Grate Inlet", "GrateInlet", "_raw_grate_inlets.json.gz"),
    ("Combo Inlet", "ComboInlet", "_raw_combo_inlets.json.gz"),
    ("Bridge Inlet", "BridgeInlet", "_raw_bridge_inlets.json.gz"),
]


def coded_values(layer_url: str) -> dict[str, dict[str, str]]:
    info = arcgis.arcgis_request(layer_url, {"f": "json"})
    return {
        field["name"]: {str(v["code"]): v["name"] for v in field["domain"]["codedValues"]}
        for field in info["fields"]
        if (field.get("domain") or {}).get("type") == "codedValue"
    }


def main() -> None:
    domains: dict[str, dict[str, str]] = {}
    for service in ["DrainagePipe", *(name for _, name, _ in LAYERS)]:
        for field, values in coded_values(SERVICE.format(service)).items():
            # Pipe labels win; other layers only add codes that pipes lack.
            domains[field] = {**values, **domains.get(field, {})}
    # Staff names are not needed for the maps.
    for field in ("CREATED_BY", "MODIFIED_BY", "CHECKED_BY", "COLLECTED_BY", "MEASURED_BY"):
        domains.pop(field, None)
    DOMAINS_PATH.write_text(json.dumps(domains, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {DOMAINS_PATH.name}")

    results = []
    for label, service, filename in LAYERS:
        layer_url = SERVICE.format(service)
        query_url = f"{layer_url}/query"
        count = arcgis.get_count(query_url)
        print(f"{label}: {count:,} features")
        features = arcgis.download_features(query_url, count)
        pulled = datetime.now(timezone.utc)
        with gzip.open(ROOT / filename, "wt", encoding="utf-8") as f:
            json.dump({"count": count, "pulled_at_utc": pulled.isoformat(), "features": features}, f)
        results.append({"name": label, "url": layer_url, "count": count, "cache": filename})

    now = datetime.now(timezone.utc)
    meta = {
        "pulled_at_utc": now.strftime("%Y-%m-%d %H:%M:%S UTC"),
        "pulled_at_local": now.astimezone(LOCAL_TZ).strftime("%Y-%m-%d %I:%M:%S %p %Z"),
        "layers": results,
    }
    (ROOT / "metadata_other_drainage.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
