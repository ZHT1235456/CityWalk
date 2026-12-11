"""Derive a reusable walking reference from CMU trial 07_01 at 120 Hz."""

import hashlib
import json
from pathlib import Path
from urllib.request import urlopen

import c3d
import numpy as np
from scipy.signal import find_peaks, savgol_filter

ROOT = Path(__file__).resolve().parents[1]
URL = "https://mocap.cs.cmu.edu/subjects/07/07_01.c3d"
DIGEST = "995a448a7cc362a192186a12a60ee2adc0743e9b4dca0448b720eacff5aa9060"
SAMPLES = 48


def build():
    source = ROOT / ".cache/source/cmu07/07_01.c3d"
    source.parent.mkdir(exist_ok=True, parents=True)
    if not source.is_file():
        with urlopen(URL, timeout=40) as response:
            source.write_bytes(response.read())
    if hashlib.sha256(source.read_bytes()).hexdigest() != DIGEST:
        raise ValueError("Unexpected CMU motion file")
    with source.open("rb") as stream:
        reader = c3d.Reader(stream)
        labels = [s.strip().split(":")[-1] for s in reader.point_labels]
        rate, first = float(reader.point_rate), int(reader.first_frame)
        raw = np.array([points.copy() for _, points, _ in reader.read_frames()])

    def marker(name):
        points = raw[:, labels.index(name)]
        if np.any(points[:, 3] < 0):
            raise ValueError(f"Incomplete trajectory for {name}")
        return savgol_filter(points[:, :3].astype(float) / 1000, 9, 3, axis=0)

    waist = {s: (marker(s + "FWT") + marker(s + "BWT")) / 2 for s in "LR"}
    pelvis = (waist["L"] + waist["R"]) / 2
    forward = pelvis[-1] - pelvis[0]
    forward[2] = 0
    forward /= np.linalg.norm(forward)
    left = np.array([-forward[1], forward[0], 0.0])
    waist_axis = waist["L"] - waist["R"]

    def yaw(axis):
        return np.unwrap(np.arctan2(-axis @ forward, axis @ left))

    cycles, rows = [], []
    for leg, sign in (("L", 1), ("R", -1)):
        heel, toe = marker(leg + "HEE"), marker(leg + "TOE")
        shoulder, elbow = marker(leg + "SHO"), marker(leg + "ELB")
        wrist = (marker(leg + "WRA") + marker(leg + "WRB")) / 2
        thigh_arm, forearm = elbow - shoulder, wrist - elbow
        strikes = find_peaks(
            (heel - pelvis) @ forward, prominence=0.11, distance=int(0.65 * rate)
        )[0]
        for start, end in zip(strikes, strikes[1:]):
            length = end - start
            phase = np.arange(length + 1) / length
            ticks = np.arange(start, end + 1)
            flat = slice(start + int(0.23 * length), start + int(0.40 * length))
            toe_flat, heel_flat = np.median(toe[flat, 2]), np.median(heel[flat, 2])
            off = next(
                k
                for k in range(int(0.51 * length), int(0.75 * length))
                if toe[start + k, 2] > toe_flat + 0.006
                and toe[start + k + 1, 2] > toe[start + k, 2]
            )
            center = (heel + toe) / 2 @ forward
            travel = np.clip(
                (center[ticks] - center[start + off])
                / (center[end] - center[start + off]),
                0,
                1,
            )
            travel[:off] = 0.0
            # The capture floor rises slightly along the travel direction.
            floor_delta = heel[end, 2] - heel[start, 2]
            clearance = (
                np.minimum(heel[ticks, 2] - heel_flat, toe[ticks, 2] - toe_flat)
                - travel * floor_delta
            )
            clearance[: off + 1] = 0.0
            clearance[-1] = 0.0
            pitch = -np.arctan2(toe[:, 2] - heel[:, 2], (toe - heel) @ forward)

            def periodic(values):
                v = values[ticks]
                v = v - phase * (v[-1] - v[0])
                return v - v[:-1].mean()

            dot = np.sum(thigh_arm * forearm, axis=1) / (
                np.linalg.norm(thigh_arm, axis=1) * np.linalg.norm(forearm, axis=1)
            )
            values = {
                "footPitch": pitch[ticks] - np.median(pitch[flat]),
                "swingAdvance": travel,
                "clearance": np.maximum(0, clearance),
                "shoulder": -np.arctan2(thigh_arm @ forward, -thigh_arm[:, 2])[ticks],
                "elbow": np.arccos(np.clip(dot, -1, 1))[ticks],
                "abduction": np.arctan2(sign * (thigh_arm @ left), -thigh_arm[:, 2])[
                    ticks
                ],
                "rise": periodic(pelvis[:, 2]),
                "sway": sign * periodic(pelvis @ left),
                "pelvisYaw": sign * periodic(yaw(waist_axis)),
                "roll": sign
                * periodic(np.arctan2(waist_axis[:, 2], waist_axis @ left)),
                "chestYaw": sign * periodic(yaw(marker("LSHO") - marker("RSHO"))),
                "headYaw": sign * periodic(yaw(marker("LFHD") - marker("RFHD"))),
            }
            cycles.append(
                {
                    "foot": leg,
                    "strike": int(start + first),
                    "toeOff": int(start + off + first),
                    "nextStrike": int(end + first),
                    "duration": length / rate,
                    "support": off / length,
                }
            )
            rows.append(
                {
                    k: np.interp(np.arange(SAMPLES) / SAMPLES, phase, v)
                    for k, v in values.items()
                }
            )
    if len(rows) < 2:
        raise ValueError("Two complete left/right cycles are required")
    curves = {}
    for name in rows[0]:
        arr = np.mean([r[name] for r in rows], axis=0)
        if name in {"rise", "sway", "pelvisYaw", "roll", "chestYaw", "headYaw"}:
            other = np.roll(arr, SAMPLES // 2)
            arr = (arr + other) / 2 if name == "rise" else (arr - other) / 2
        curves[name] = np.round(arr, 6).tolist()
    result = {
        "source": URL,
        "sha256": DIGEST,
        "rate": rate,
        "cycles": cycles,
        "duration": np.mean([c["duration"] for c in cycles]),
        "support": np.mean([c["support"] for c in cycles]),
        "curves": curves,
    }
    (ROOT / "backend/walk_reference.json").write_text(
        json.dumps(result, separators=(",", ":")) + "\n", encoding="utf-8"
    )
    print(
        f"{len(cycles)} measured cycles, {result['duration']:.3f} s, support fraction {result['support']:.3f}"
    )


if __name__ == "__main__":
    build()
