"""Train a compact conditional flow for lateral path proposals from metric depth images."""

import json
from pathlib import Path
import torch
from train_depth import scenes, OFFSETS

ROOT = Path(__file__).resolve().parents[1]
HIDDEN = 48
QUANTILES = (-0.95, 0.95)
STEPS = 5


class Steering(torch.nn.Module):
    def __init__(self):
        super().__init__()
        self.image = torch.nn.Linear(68, HIDDEN)
        self.state = torch.nn.Linear(2, HIDDEN, bias=False)
        self.out = torch.nn.Linear(HIDDEN, 1)

    def forward(self, features, z, t):
        v = self.image(features) + self.state(torch.stack([z, t], 1))
        return self.out(torch.tanh(v)).flatten()

    def proposals(self, x):
        result = []
        for seed in QUANTILES:
            z = torch.full((len(x),), seed)
            for i in range(STEPS):
                z = z + self(x, z, torch.full_like(z, i / STEPS)) / STEPS
            result.append(1.55 * z.clamp(-1, 1))
        return torch.stack(result, 1)


def main():
    torch.manual_seed(1977)
    torch.set_num_threads(4)
    x, margins = scenes(9615, 32000, steering=True)
    xt, mt = scenes(6044, 6000, steering=True)
    offsets = torch.tensor(OFFSETS, dtype=torch.float32)
    # Expert preference balances route deviation and a 19 cm comfort margin.
    penalty = 9 * torch.relu(0.83 - margins) + 0.20 * offsets.abs()
    choices = torch.softmax(-penalty / 0.16, dim=1)
    model = Steering()
    optim = torch.optim.AdamW(model.parameters(), lr=0.002)
    for _ in range(85):
        for idx in torch.randperm(len(x)).split(384):
            target = offsets[choices[idx].multinomial(1).flatten()] / 1.55
            noise = torch.randn_like(target)
            time = torch.rand_like(target)
            sample = (1 - time) * noise + time * target
            velocity = model(x[idx], sample, time)
            loss = torch.nn.functional.mse_loss(velocity, target - noise)
            optim.zero_grad()
            loss.backward()
            optim.step()
    with torch.no_grad():
        proposed = model.proposals(xt)
        # Score the nearest teacher-evaluated trajectory for each proposal.
        indices = (proposed[:, :, None] - offsets[None, None, :]).abs().argmin(2)
        drivable = mt.max(1).values > 0.73
        blocked = (mt[:, 4] <= 0.73) & drivable
        covered = mt.gather(1, indices).max(1).values > 0.73
        result = dict(
            image=model.image.weight.tolist(),
            bias=model.image.bias.tolist(),
            state=model.state.weight.tolist(),
            out=model.out.weight.flatten().tolist(),
            intercept=model.out.bias.item(),
            seeds=list(QUANTILES),
            steps=STEPS,
            train=len(x),
            test=len(xt),
            testDetours=int(blocked.sum()),
            coveredDetours=int((covered & blocked).sum()),
        )
        (ROOT / "backend/steering_policy.json").write_text(
            json.dumps(result, separators=(",", ":")), encoding="utf8"
        )
        print(
            f"{result['coveredDetours']}/{result['testDetours']} feasible blocked-center cases covered by a generated offset.",
            flush=True,
        )


if __name__ == "__main__":
    main()
