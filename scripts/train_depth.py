"""Distil a geometric swept-volume teacher into a small offline depth-image student."""

from pathlib import Path
import json
import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[1]
OFFSETS = np.array([-1.55, -1.20, -0.85, -0.45, 0.0, 0.45, 0.85, 1.20, 1.55])


def scenes(seed, count, steering=False):
    rng = np.random.default_rng(seed)
    rays = np.deg2rad(np.arange(-32, 33, 4))
    vertical = np.tan(np.deg2rad([-20, -12, -4, 4]))[:, None]
    along = np.linspace(0, 2.8, 26)

    def batch(n):
        shape = (n, 4, 17)
        dx = np.cos(rays)[None, None, :]
        dy = np.sin(rays)[None, None, :]
        tilt = rng.uniform(-0.13, 0.13, (n, 1, 1))
        slope = tilt * dx + rng.uniform(-0.1, 0.1, (n, 1, 1)) * dy
        depth = (
            np.broadcast_to(
                np.where(
                    slope > vertical, 1.34 / np.maximum(0.0001, slope - vertical), 9.0
                ),
                shape,
            )
            .copy()
            .clip(0.12, 9)
        )
        clearance = np.full(n, 9.0)
        if steering:
            # Each path turns at a feasible lateral speed before reaching the offset.
            lateral = np.clip(
                OFFSETS[None, :, None],
                -0.72 * along[None, None, :],
                0.72 * along[None, None, :],
            )
            margins = np.full((n, len(OFFSETS)), 9.0)

        for _ in range(4):
            x = rng.uniform(0.35, 8.6, (n, 1, 1))
            y = rng.uniform(-3.2, 3.2, (n, 1, 1))
            a = rng.uniform(0.07, 0.74, (n, 1, 1))
            b = rng.uniform(0.07, 0.72, (n, 1, 1))
            yaw = rng.uniform(-np.pi, np.pi, (n, 1, 1))
            c, s = np.cos(yaw), np.sin(yaw)
            base = tilt * x + rng.uniform(-0.08, 0.08, (n, 1, 1))
            h = rng.uniform(0.35, 2.2, (n, 1, 1))
            u = -x * c - y * s
            v = x * s - y * c
            du = dx * c + dy * s
            dv = -dx * s + dy * c
            za = (base - 1.34) / vertical
            zb = (base + h - 1.34) / vertical
            lo = np.maximum(
                np.maximum(
                    np.minimum((-a - u) / du, (a - u) / du),
                    np.minimum((-b - v) / dv, (b - v) / dv),
                ),
                np.minimum(za, zb),
            )
            hi = np.minimum(
                np.minimum(
                    np.maximum((-a - u) / du, (a - u) / du),
                    np.maximum((-b - v) / dv, (b - v) / dv),
                ),
                np.maximum(za, zb),
            )
            depth = np.minimum(depth, np.where((lo >= 0) & (lo <= hi), lo, 9))
            lx = (
                np.abs(
                    (along - x.ravel()[:, None]) * c.ravel()[:, None]
                    - y.ravel()[:, None] * s.ravel()[:, None]
                )
                - a.ravel()[:, None]
            )
            ly = (
                np.abs(
                    -(along - x.ravel()[:, None]) * s.ravel()[:, None]
                    - y.ravel()[:, None] * c.ravel()[:, None]
                )
                - b.ravel()[:, None]
            )
            clearance = np.minimum(
                clearance,
                (
                    np.hypot(np.maximum(0, lx), np.maximum(0, ly))
                    + np.minimum(0, np.maximum(lx, ly))
                ).min(axis=1),
            )
            if steering:
                px = along[None, None, :] - x
                py = lateral - y
                ux = np.abs(px * c + py * s) - a
                uy = np.abs(-px * s + py * c) - b
                distances = np.hypot(np.maximum(0, ux), np.maximum(0, uy)) + np.minimum(
                    0, np.maximum(ux, uy)
                )
                margins = np.minimum(margins, distances.min(axis=2))
        depth += rng.normal(0, 0.025, shape)
        depth[rng.random(shape) < 0.012] = 9.0
        if steering:
            return (1 - depth.clip(0, 9).reshape(n, -1) / 9).astype(
                "float32"
            ), margins.astype("float32")
        return (1 - depth.clip(0, 9).reshape(n, -1) / 9).astype("float32"), (
            1 / (1 + np.exp(np.clip((clearance - 0.64) / 0.075, -50, 50)))
        ).astype("float32")

    x, y = zip(*(batch(min(512, count - i)) for i in range(0, count, 512)))
    return torch.from_numpy(np.concatenate(x)), torch.from_numpy(np.concatenate(y))


def main():
    torch.manual_seed(113)
    torch.set_num_threads(3)
    x, y = scenes(917, 32000)
    xt, yt = scenes(4171, 6000)
    model = torch.nn.Sequential(
        torch.nn.Linear(68, 32), torch.nn.ReLU(), torch.nn.Linear(32, 1)
    )
    opt = torch.optim.AdamW(model.parameters(), lr=0.003)
    for _ in range(48):
        for indices in torch.randperm(len(y)).split(384):
            pred = model(x[indices]).flatten()
            loss = torch.nn.functional.binary_cross_entropy_with_logits(
                pred, y[indices]
            )
            opt.zero_grad()
            loss.backward()
            opt.step()
    with torch.no_grad():
        prediction = model(xt).flatten().sigmoid() > 0.45
        truth = yt > 0.5
        recall = float((prediction & truth).sum() / truth.sum())
        precision = float((prediction & truth).sum() / prediction.sum())
        result = dict(
            hidden=model[0].weight.tolist(),
            bias=model[0].bias.tolist(),
            out=model[2].weight[0].tolist(),
            intercept=model[2].bias.item(),
            train=32000,
            test=6000,
            recall=round(recall, 4),
            precision=round(precision, 4),
            threshold=0.45,
        )
        (ROOT / "backend/depth_policy.json").write_text(
            json.dumps(result, separators=(",", ":")), encoding="utf-8"
        )
        print("Held-out obstacle recall", recall, "precision", precision)


if __name__ == "__main__":
    main()
