
"""Produce CreatureModelData tables with stock-sized ground effects on HD players."""

import argparse
from functools import cache
from pathlib import Path
import struct
import subprocess


MODEL_TABLE = r"DBFilesClient\CreatureModelData.dbc"
MODEL_ROW_SIZE = 112
WORLD_EFFECT_SCALE_OFFSET = 23 * 4
STOCK_MODELS = ("patch-4.MPQ", "patch-3.MPQ", "patch-2.MPQ", "patch.MPQ", "common-2.MPQ")


def model_rows(data):
    magic, count, columns, width, strings = struct.unpack_from("<4s4I", data)
    strings_at = 20 + count * width
    if (magic, columns, width, len(data)) != (b"WDBC", 28, MODEL_ROW_SIZE, strings_at + strings):
        raise ValueError("Unexpected CreatureModelData layout")
    for offset in range(20, strings_at, width):
        name = strings_at + struct.unpack_from("<I", data, offset + 8)[0]
        path = data[name:data.index(0, name)].decode("ascii", "replace").lower().replace("/", "\\")
        if path.endswith((".mdx", ".mdl")):
            path = path[:-4] + ".m2"
        yield path, offset + WORLD_EFFECT_SCALE_OFFSET


def bounds_scale(data):
    if len(data) < 184 or data[:8] != b"MD20\x08\x01\x00\x00":
        raise ValueError("Expected a 3.3.5 M2 model")
    min_x, min_y, _, max_x, max_y, _ = struct.unpack_from("<6f", data, 0xA0)
    return max(1.0, min(max_x - min_x, max_y - min_y) * 0.3)


def read_asset(tool, archive, path):
    result = subprocess.run([tool, "view", archive, path], capture_output=True, check=True)
    if result.stderr.rstrip().endswith(b"File not found"):
        raise FileNotFoundError(f"{path} in {archive.name}")
    if result.stderr or not result.stdout:
        raise ValueError(f"Cannot read {path} from {archive}: {result.stderr.decode(errors='replace')}")
    return result.stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--client", type=Path, required=True)
    parser.add_argument("--mpqtool", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()

    data = args.client / "Data"
    profiles = args.client / "CenturionOptions/ModelProfiles"
    stock_table = read_asset(args.mpqtool, data / "patch-W.MPQ", MODEL_TABLE)
    stock_scales = {
        path: struct.unpack_from("<f", stock_table, offset)[0]
        for path, offset in model_rows(stock_table) if path.startswith("character\\")
    }

    @cache
    def scale_for(hd_path):
        stock_path = hd_path.replace("\\hd\\", "\\")
        for name in STOCK_MODELS:
            try:
                stock = read_asset(args.mpqtool, data / name, stock_path)
            except FileNotFoundError:
                continue
            break
        else:
            raise FileNotFoundError(stock_path)
        hd = read_asset(args.mpqtool, data / "patch-V.MPQ", hd_path)
        # The client multiplies WorldEffectScale by the target's M2 bounds factor.
        return stock_scales[stock_path] * bounds_scale(stock) / bounds_scale(hd)

    payloads = {}
    for profile in ("all", "players"):
        table = bytearray(read_asset(args.mpqtool, profiles / f"{profile}.MPQ", MODEL_TABLE))
        paths = []
        for path, offset in model_rows(table):
            if path.startswith("character\\") and "\\hd\\" in path:
                struct.pack_into("<f", table, offset, scale_for(path))
                paths.append(path)
        if len(paths) != 20 or len(set(paths)) != len(paths):
            raise ValueError(f"Expected 20 unique HD player models in the {profile} profile")
        payloads[profile] = table

    for profile, table in payloads.items():
        path = args.output / profile / "CreatureModelData.dbc"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(table)


if __name__ == "__main__":
    main()
