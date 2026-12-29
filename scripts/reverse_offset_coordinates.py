#!/usr/bin/env python3
"""Infer and reverse the coordinate offset in a directory of JSON files."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
from typing import Any

import numpy as np


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def load_reference(path: Path) -> dict[str, tuple[float, float]]:
    reference: dict[str, tuple[float, float]] = {}
    with path.open("r", encoding="utf-8-sig", newline="") as handle:
        for row in csv.DictReader(handle):
            name = (row.get("名称") or "").strip()
            longitude = (row.get("经度") or "").strip()
            latitude = (row.get("纬度") or "").strip()
            if name and longitude and latitude:
                reference[name] = (float(longitude), float(latitude))
    return reference


def point_coordinates(document: dict[str, Any]) -> tuple[float, float] | None:
    geom = document.get("geom")
    if not isinstance(geom, dict) or geom.get("type") != "Point":
        return None
    coordinates = geom.get("coordinates")
    if (
        not isinstance(coordinates, list)
        or len(coordinates) < 2
        or not all(isinstance(value, (int, float)) for value in coordinates[:2])
    ):
        return None
    return float(coordinates[0]), float(coordinates[1])


def fit_axis(source: np.ndarray, target: np.ndarray) -> tuple[float, float]:
    slope, intercept = np.polyfit(source, target, 1)
    return float(slope), float(intercept)


def predict(value: float, coefficients: tuple[float, float]) -> float:
    slope, intercept = coefficients
    return slope * value + intercept


def transform_geometries(value: Any, x_coefficients: tuple[float, float], y_coefficients: tuple[float, float]) -> int:
    changed = 0
    if isinstance(value, dict):
        coordinates = value.get("coordinates")
        if (
            value.get("type") == "Point"
            and isinstance(coordinates, list)
            and len(coordinates) >= 2
            and all(isinstance(item, (int, float)) for item in coordinates[:2])
        ):
            coordinates[0] = round(predict(float(coordinates[0]), x_coefficients), 6)
            coordinates[1] = round(predict(float(coordinates[1]), y_coefficients), 6)
            changed += 1
        for child in value.values():
            changed += transform_geometries(child, x_coefficients, y_coefficients)
    elif isinstance(value, list):
        for child in value:
            changed += transform_geometries(child, x_coefficients, y_coefficients)
    return changed


def leave_one_out_errors(calibration: np.ndarray) -> np.ndarray:
    errors: list[list[float]] = []
    for index in range(len(calibration)):
        keep = np.arange(len(calibration)) != index
        x_coefficients = fit_axis(calibration[keep, 0], calibration[keep, 2])
        y_coefficients = fit_axis(calibration[keep, 1], calibration[keep, 3])
        errors.append(
            [
                calibration[index, 2] - predict(calibration[index, 0], x_coefficients),
                calibration[index, 3] - predict(calibration[index, 1], y_coefficients),
            ]
        )
    return np.asarray(errors)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("reference_csv", type=Path)
    parser.add_argument("input_directory", type=Path)
    parser.add_argument("output_directory", type=Path)
    args = parser.parse_args()

    reference = load_reference(args.reference_csv)
    documents: list[tuple[Path, dict[str, Any]]] = []
    calibration_rows: list[tuple[float, float, float, float, str]] = []

    for path in sorted(args.input_directory.glob("*.json")):
        with path.open("r", encoding="utf-8") as handle:
            document = json.load(handle)
        documents.append((path, document))
        name = str(document.get("name") or "").strip()
        coordinates = point_coordinates(document)
        if name in reference and coordinates is not None:
            calibration_rows.append((*coordinates, *reference[name], name))

    if len(calibration_rows) < 3:
        raise RuntimeError(f"Only {len(calibration_rows)} matching control points were found")

    calibration = np.asarray([row[:4] for row in calibration_rows], dtype=float)
    x_coefficients = fit_axis(calibration[:, 0], calibration[:, 2])
    y_coefficients = fit_axis(calibration[:, 1], calibration[:, 3])
    predicted = np.column_stack(
        [
            [predict(value, x_coefficients) for value in calibration[:, 0]],
            [predict(value, y_coefficients) for value in calibration[:, 1]],
        ]
    )
    fit_errors = calibration[:, 2:4] - predicted
    loo_errors = leave_one_out_errors(calibration)
    metres_per_degree = np.asarray([91_000.0, 111_000.0])

    args.output_directory.mkdir(parents=True, exist_ok=False)
    geometry_count = 0
    files_with_no_geometry = 0
    for input_path, document in documents:
        changed = transform_geometries(document, x_coefficients, y_coefficients)
        geometry_count += changed
        if changed == 0:
            files_with_no_geometry += 1
        output_path = args.output_directory / input_path.name
        with output_path.open("w", encoding="utf-8") as handle:
            json.dump(document, handle, ensure_ascii=False, indent=2)
            handle.write("\n")

    audit_path = args.output_directory / "逆向坐标_控制点校验.csv"
    with audit_path.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(
            [
                "名称",
                "偏移经度",
                "偏移纬度",
                "CSV经度",
                "CSV纬度",
                "拟合经度",
                "拟合纬度",
                "经度残差_米",
                "纬度残差_米",
            ]
        )
        for index, row in enumerate(calibration_rows):
            writer.writerow(
                [
                    row[4],
                    row[0],
                    row[1],
                    row[2],
                    row[3],
                    round(float(predicted[index, 0]), 8),
                    round(float(predicted[index, 1]), 8),
                    round(float(fit_errors[index, 0] * metres_per_degree[0]), 2),
                    round(float(fit_errors[index, 1] * metres_per_degree[1]), 2),
                ]
            )

    loo_metres = loo_errors * metres_per_degree
    report = {
        "method": "Independent ordinary least-squares linear inverse transform for longitude and latitude",
        "formula": {
            "longitude": f"corrected = {x_coefficients[0]:.12f} * shifted + {x_coefficients[1]:.12f}",
            "latitude": f"corrected = {y_coefficients[0]:.12f} * shifted + {y_coefficients[1]:.12f}",
        },
        "reference_csv": str(args.reference_csv),
        "reference_csv_sha256": sha256(args.reference_csv),
        "input_directory": str(args.input_directory),
        "json_files": len(documents),
        "matching_control_points": len(calibration_rows),
        "point_geometries_transformed": geometry_count,
        "files_with_no_point_geometry": files_with_no_geometry,
        "cross_validation": {
            "longitude_rmse_metres": round(float(math.sqrt(np.mean(loo_metres[:, 0] ** 2))), 2),
            "latitude_rmse_metres": round(float(math.sqrt(np.mean(loo_metres[:, 1] ** 2))), 2),
            "longitude_median_absolute_error_metres": round(float(np.median(np.abs(loo_metres[:, 0]))), 2),
            "latitude_median_absolute_error_metres": round(float(np.median(np.abs(loo_metres[:, 1]))), 2),
            "longitude_max_absolute_error_metres": round(float(np.max(np.abs(loo_metres[:, 0]))), 2),
            "latitude_max_absolute_error_metres": round(float(np.max(np.abs(loo_metres[:, 1]))), 2),
        },
        "notes": [
            "The source JSON files were not overwritten.",
            "All Point geometries, including nested member geometries, were transformed.",
            "Coordinates were rounded to six decimal places.",
            "Accuracy outside the geographic range of the control points is an extrapolation.",
        ],
    }
    report_path = args.output_directory / "逆向坐标_校准报告.json"
    with report_path.open("w", encoding="utf-8") as handle:
        json.dump(report, handle, ensure_ascii=False, indent=2)
        handle.write("\n")

    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
