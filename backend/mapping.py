"""Persistent semantic instances and a rolling sparse LiDAR occupancy map."""

import math
from typing import Protocol


class MappingAdapter(Protocol):
    def observe(self, position, time, objects, cloud): ...


class SpatialMemory:
    def __init__(self):
        self.objects = {}
        self.voxels = {}
        self.relations = []

    def observe(self, position, time, objects, cloud):
        seen = set()
        for obj in objects:
            ident = obj["id"]
            seen.add(ident)
            previous = self.objects.get(ident, {})
            history = previous.get("history", [])
            if not history or math.dist(history[-1], obj["position"]) > 0.36:
                history = (history + [obj["position"]])[-12:]
            self.objects[ident] = dict(
                id=ident,
                kind=obj["kind"],
                name=obj.get("name", ""),
                position=obj["position"],
                moving=math.hypot(*obj.get("velocity", [0, 0])[:2]) > 0.06,
                state="observed",
                firstSeen=previous.get("firstSeen", time),
                lastSeen=time,
                history=history,
            )
        for ident, obj in self.objects.items():
            if ident not in seen:
                obj["state"] = "occluded" if time - obj["lastSeen"] < 4 else "lost"
        for p in cloud:
            key = tuple(math.floor(x / 0.35) for x in p)
            if key in self.voxels:
                self.voxels.pop(key)
            self.voxels[key] = p
        while len(self.voxels) > 6000:
            self.voxels.pop(next(iter(self.voxels)))
        active = [x for x in self.objects.values() if x["state"] == "observed"]
        self.relations = [
            dict(source="walker", relation="near", target=x["id"])
            for x in active
            if math.dist(position, x["position"]) < 9
        ]
        for i, a in enumerate(active):
            for b in active[i + 1 :]:
                if math.dist(a["position"], b["position"]) < 3:
                    self.relations.append(
                        dict(source=a["id"], relation="near", target=b["id"])
                    )

    def frame(self, position):
        objects = sorted(
            self.objects.values(), key=lambda o: math.dist(position, o["position"])
        )[:28]
        recent = list(self.voxels.values())[-1400::5]
        return dict(
            objects=objects,
            relations=self.relations,
            voxelCount=len(self.voxels),
            instances=len(self.objects),
            points=recent,
        )
