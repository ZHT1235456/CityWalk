"""Deterministic closed-loop CityWalk state, shared by CPython and the offline worker."""

import json
import math
from .layout import layout
from .locomotion import KinematicMotion
from .mapping import SpatialMemory
from .maneuvers import Maneuver
from .impacts import detect_contact, start_reflex
from .planning import TerrainFootholds
from .navigation import choose, fixture_rows, pedestrian_solid, lateral_motion
from .sensing import (
    SolidIndex,
    lateral_proposals,
    observe,
    swept_clearance,
    BODY_RADIUS,
    BODY_HEIGHT,
    SHOE_RADIUS,
    BUFFER,
    RANGE,
)
from .world import SCENES, STEP_RUN, World, clamp
from .walking import Footsteps, smooth, stride_length
from .street_life import StreetLife

DT = 0.1
NOMINAL = 1.12


def prepare_model(manifest):
    joints = manifest["joints"]
    motors = [j for j in joints if j["type"] == "revolute"]
    return dict(
        motors=motors,
        limits={j["name"]: j["limits"] for j in motors},
        legs={
            side: [
                j
                for j in joints
                if j["name"].endswith("_" + side)
                and (j["name"].startswith("J_FIXED_FOOT") or j in motors[:12])
            ]
            for side in ("L", "R")
        },
    )


class Engine:
    def __init__(
        self,
        data,
        model,
        *,
        motion=None,
        footholds=None,
        mapping_factory=SpatialMemory,
    ):
        self.world, self.model = World(data), prepare_model(model)
        self.motion = motion or KinematicMotion()
        self.footholds = footholds or TerrainFootholds()
        self.scene = "journey"
        self.route = self.world.route
        self.fixtures = self.world.fixtures(self.scene)
        self.index = SolidIndex(data.get("solids", []) + fixture_rows(self.fixtures))
        self.street_life = StreetLife(self.world, self.index)
        self.stair_sensors = SolidIndex(
            [
                [
                    f["id"] + "-tread",
                    "tread",
                    *f["position"],
                    f["length"],
                    f["width"],
                    f["height"],
                    f["yaw"],
                ]
                for f in self.fixtures
                if f["kind"] == "step"
            ]
        )
        self.global_path = [
            self.world.surface(self.scene, v)[0] for v in self.route.stations
        ]
        self.mapping_factory = mapping_factory
        self.sensors = {"lidar": True, "semantics": True, "depth": True}
        self.rate = 1.0
        self.reset("journey", "running")

    def reset(self, scene, status="paused"):
        if scene not in SCENES:
            raise ValueError("unknown scene")
        self.scene, self.status, self.offline = scene, status, False
        self.route = self.world.routes[scene]
        self.fixtures = self.world.fixtures(scene)
        self.time = self.station = self.side = self.phase = self.speed = 0.0
        self.phase = 0.14
        self.steps = Footsteps(self.world, scene)
        self.midpoint = None
        self.yaw = self.route.sample(0)[1]
        self.last_yaw = self.yaw
        self.yaw_rate = self.lateral_speed = 0.0
        self.errand = None
        self.maneuver = self.motor_mid = None
        self.impact_serial = getattr(self, "impact_serial", 0)
        self.contacting = set()
        self.previous_body_pose = None
        self.tick_id = 0
        self.memory = self.mapping_factory()
        self.trace = []
        self.cloud = []
        self.targets = {}
        self.actual_errors = {"L": 0.0, "R": 0.0}
        self.contacts = {"L": False, "R": False}
        self.foot_trails = {"L": [], "R": []}
        self.events = []
        self.last_mode = None
        self.duration = 1.0
        self.people = []
        self.actors = {}
        self.street_life.reset()
        self.mobile_solids = []
        self.returns = []
        self.risks = [0.0] * 3
        self.nearby = []
        self.observed = []
        self.selected = "forward"
        self.blocked_by = None
        self.clearance = math.inf
        self.minimum_seen = math.inf
        self.odometer = 0.0
        self.velocity = [0.0, 0.0, 0.0]
        self._perceive()
        self._scan()
        self._plan()
        self.steps.update(
            self.station,
            self.side,
            self.phase,
            self.stride,
            self.goal_side,
            self.speed,
            self.goal_speed,
            self.action,
        )
        self._update_pose()

    def command(self, cmd):
        kind = cmd.get("type")
        if kind == "scene":
            self.reset(cmd["scene"])
        elif kind == "start":
            if self.status in ("complete", "preview"):
                self.reset(self.scene)
            self.status = "running"
            self.offline = False
        elif kind == "pause":
            self.status = "paused"
        elif kind == "reset":
            self.reset(self.scene)
        elif kind == "errand":
            self.dispatch(cmd.get("kind"))
        elif kind == "impact":
            start_reflex(
                self,
                float(cmd["azimuth"]),
                float(cmd["impulse"]),
                cmd.get("site", "torso"),
                bool(cmd.get("twice")),
            )
        elif kind == "maneuver":
            if (not self.maneuver or not self.maneuver.active) and (
                not self.errand or self.errand["phase"] in ("cancelled", "completed")
            ):
                self.maneuver = Maneuver(
                    cmd["kind"], cmd.get("requestId", self.tick_id)
                )
                self.errand = None
        elif kind in ("maneuver_ready", "maneuver_unavailable", "maneuver_skipped"):
            if (
                self.maneuver
                and self.maneuver.phase == "waiting"
                and self.maneuver.request == cmd["requestId"]
            ):
                if kind == "maneuver_ready":
                    self.maneuver.install(cmd)
                else:
                    self.maneuver.phase = (
                        "skipped"
                        if kind == "maneuver_skipped"
                        else "stopped"
                        if self.maneuver.kind == "reflex"
                        else "unavailable"
                    )
        elif kind == "cancel_errand":
            if (
                self.maneuver
                and self.maneuver.kind != "reflex"
                and self.maneuver.phase == "waiting"
            ):
                self.maneuver.phase = "cancelled"
            if self.errand and self.errand["phase"] == "outbound":
                self.errand["phase"] = "cancelled"
                self._plan()
        elif kind == "rate":
            rate = float(cmd["value"])
            if rate not in (0.5, 1.0, 2.0, 4.0, 8.0):
                raise ValueError("invalid playback rate")
            self.rate = rate
        elif kind == "offline":
            self.offline = True
        elif kind == "sensor":
            if cmd.get("sensor") not in self.sensors or not isinstance(
                cmd.get("value"), bool
            ):
                raise ValueError("invalid sensor")
            self.sensors[cmd["sensor"]] = cmd["value"]
            self._scan()
        elif kind == "seek":
            target = max(0.0, float(cmd["value"]))
            if not math.isfinite(target):
                raise ValueError("invalid time")
            status = self.status
            if target < self.time:
                self.reset("journey")
            self.status = "running"
            while self.tick_id < round(target / DT):
                self.step()
            self.status = status
        else:
            raise ValueError("unknown command")

    def advance(self, count=1):
        if self.status in ("preview", "running"):
            for _ in range(count):
                self.step()
                if self.status == "complete":
                    break

    def _perceive(self):
        # Walkers remain physical actors even when their range returns are occluded.
        at, _ = self.world.surface(self.scene, self.station, self.side)
        if self.maneuver and self.maneuver.phase in (
            "performing",
            "balancing",
            "recovering",
            "returning",
            "stopped",
        ):
            at = self.pose["position"]
        self.nearby = self.index.near(at, 10.0)
        self.actors = self.street_life.update(at, self.time, DT)
        self.mobile_solids = [
            pedestrian_solid(o)
            for o in self.actors.values()
            if math.hypot(at[0] - o["position"][0], at[1] - o["position"][1]) < 11.0
        ]

    def _scan(self):
        p, yaw = self.world.surface(self.scene, self.station, self.side)
        ground = self.world.ground
        gradient = (
            (ground(p[0] + 0.2, p[1]) - ground(p[0] - 0.2, p[1])) / 0.4,
            (ground(p[0], p[1] + 0.2) - ground(p[0], p[1] - 0.2)) / 0.4,
        )
        self.depth, self.cloud, seen, self.risks = observe(
            p,
            self.yaw,
            self.nearby + self.mobile_solids + self.stair_sensors.near(p, 10.0),
            self.sensors["depth"],
            self.sensors["lidar"],
            gradient,
        )
        self.proposals = (
            lateral_proposals(self.depth)
            if self.sensors["depth"] and max(self.risks) > 0.22
            else []
        )
        self.returns = seen
        self.observed = [
            o for o in seen if o.id not in self.actors and o.kind != "tread"
        ]
        self.people = [self.actors[o.id] for o in seen if o.id in self.actors]
        things = [
            dict(id=o.id, kind=o.kind, position=[o.x, o.y, o.bottom])
            for o in seen
            if o.id not in self.actors
        ] + self.people
        self.memory.observe(
            p, self.time, things if self.sensors["semantics"] else [], self.cloud
        )

    def dispatch(self, kind):
        if kind not in ("parcel", "groceries"):
            raise ValueError("unknown errand")
        if self.errand and self.errand["phase"] not in ("completed", "cancelled"):
            return
        if self.maneuver and self.maneuver.active:
            return
        self.maneuver = None
        facility = "locker" if kind == "parcel" else "market"
        stops = [f for f in self.fixtures if f["kind"] == facility]
        if not stops:
            raise ValueError("当前路线没有可用的取货点")

        def ahead(f):
            return 5.0 + (f["station"] - self.station - 5.0) % self.route.length

        stop = min(stops, key=ahead)
        side = 1 if stop["side"] > 0 else -1
        lane = stop["side"] - side * (stop["width"] * 0.5 + 0.842)
        lane_pos, _ = self.world.surface(self.scene, stop["station"], lane)
        # The service shelf extends towards the stationary hand. Both stations
        # use the approach-side ground so a road crossfall cannot raise the parcel.
        yaw = stop["yaw"]
        outward = side * (stop["width"] * 0.5 + 0.305)
        grip_height = 0.966
        item_height = 0.128 if kind == "parcel" else 0.22
        point = [
            stop["position"][0] + 0.074 * math.cos(yaw) + outward * math.sin(yaw),
            stop["position"][1] + 0.074 * math.sin(yaw) - outward * math.cos(yaw),
            lane_pos[2] + grip_height - item_height,
        ]
        self.errand = dict(
            kind=kind,
            phase="outbound",
            facility=stop["id"],
            at=self.station + ahead(stop),
            lane=lane,
            pickup=point,
            started=self.time,
            arrived=None,
        )
        self._plan()

    def preferred_lane(self):
        task = self.errand
        if not task or task["phase"] not in ("outbound", "collecting"):
            return 0.0
        distance = task["at"] - self.station
        return task["lane"] * clamp((14.5 - distance) / 6.5, 0.0, 1.0)

    def advance_errand(self):
        t = self.errand
        if not t:
            return
        if (
            t["phase"] == "outbound"
            and t["at"] - self.station < 0.085
            and abs(self.side - t["lane"]) < 0.065
            and abs(self.lateral_speed) < 0.16
            and abs(math.remainder(self.yaw - self.route.sample(t["at"])[1], math.tau))
            < 0.14
            and self.speed < 0.14
        ):
            t["phase"], t["arrived"] = "collecting", self.time
        elif (
            t["phase"] == "collecting"
            and self.time - t["arrived"] >= 2.8
            and self.steps.settled
        ):
            t["phase"] = "returning"
        elif (
            t["phase"] == "returning"
            and self.station >= t["at"] + 4.0
            and abs(self.side) < 0.38
        ):
            t["phase"] = "completed"
        else:
            return
        self._plan()

    def errand_frame(self):
        t = self.errand
        if not t:
            return None
        distance = t["at"] - self.station
        if t["phase"] == "returning":
            distance += 4.0
        moving = t["phase"] in ("outbound", "returning")
        handoff = (
            clamp((self.time - t["arrived"]) / 2.8, 0, 1)
            if t["arrived"] is not None
            else 0.0
        )
        return dict(
            kind=t["kind"],
            phase=t["phase"],
            facility=t["facility"],
            pickup=t["pickup"],
            hand="L" if t["lane"] > 0 else "R",
            remaining=max(0, distance) if moving else 0,
            handoff=handoff,
        )

    def service_arm(self, pose, at):
        task = self.errand
        if not task or task["phase"] not in ("collecting", "returning", "completed"):
            return
        u = clamp((at - task["arrived"]) / 2.8, 0, 1)
        extend = smooth(clamp((u - 0.12) / 0.38, 0, 1))
        carry = smooth(clamp((u - 0.61) / 0.39, 0, 1))
        sign = 1 if task["lane"] > 0 else -1
        side, start = ("L", 13) if sign > 0 else ("R", 18)
        carry_elbow = -0.88 if task["kind"] == "parcel" else -0.38
        targets = (
            ("SHOULDER_PITCH", -0.24, -0.21),
            ("SHOULDER_ROLL", sign * 1.15, sign * 0.24),
            ("SHOULDER_YAW", sign * 0.03, sign * 0.08),
            ("ELBOW_PITCH", -0.43, carry_elbow),
        )
        for i, (joint, reach, hold) in enumerate(targets):
            name = f"J{start + i:02}_{joint}_{side}"
            angles = pose["jointStates"]
            target = reach + (hold - reach) * carry
            angles[name] += extend * (target - angles[name])

    def _plan(self):
        self.action = (
            "stairs"
            if self.world.stairs_at - 1.5
            < self.station % self.route.length
            < self.world.stairs_at + self.world.risers * STEP_RUN + 1.1
            else "forward"
        )
        self.steps.fit_ground(self.station, self.side, self.action)
        pace = (0.56 if self.action == "stairs" else NOMINAL) * self.steps.terrain_scale
        selected, self.candidates = choose(
            self.world,
            self.scene,
            self.station,
            self.side,
            pace,
            self.observed,
            self.people,
            self.risks,
            self.selected,
            self.proposals,
            self.lateral_speed,
            self.preferred_lane(),
        )
        original = next(c for c in self.candidates if c["id"] == "forward")
        self.active = original["hit"] if original["margin"] < 0.48 else None
        self.goal_side, self.goal_speed, self.selected = (
            selected["side"],
            selected["speed"],
            selected["id"],
        )
        if self.errand:
            t = self.errand
            if t["phase"] == "outbound":
                remaining = max(0.0, t["at"] - self.station)
                lane_error = abs(t["lane"] - self.side)
                if remaining < 6.5 and lane_error > 0.11:
                    # Leave enough walking distance to line up after yielding
                    # to people beside the counter.
                    approach = max(0.07, (remaining - 0.22) / (1.0 + 3.0 * lane_error))
                    self.goal_speed = min(self.goal_speed, approach)
                self.goal_speed = min(
                    self.goal_speed, math.sqrt(1.2 * remaining), max(0.065, remaining)
                )
            elif t["phase"] == "collecting":
                self.goal_side, self.goal_speed = self.side, 0.0
        self.blocked_by = self.active.id if self.active else None
        self.level = (
            "STOP"
            if self.selected == "wait"
            else "CAUTION"
            if self.selected != "forward" or self.active
            else "SAFE"
        )
        self.predicted = selected["margin"]
        self.zone = None
        if self.active:
            self.zone = (self.active.x, self.active.y)
        self.distance = min(
            (
                math.dist(
                    self.route.sample(self.station, self.side)[0], a["position"][:2]
                )
                for a in self.people
            ),
            default=math.inf,
        )
        self.stride = stride_length(self.action, self.speed, self.steps.terrain_scale)

    def step(self):
        old_station, old_side, old_phase, old_speed, old_yaw = (
            self.station,
            self.side,
            self.phase,
            self.speed,
            self.yaw,
        )
        self.tick_id += 1
        self.time = round(self.tick_id * DT, 2)
        self._perceive()
        if self.tick_id % 3 == 1:
            self._scan()
            self._plan()
        self.motor_mid = None
        detect_contact(self)
        self.previous_body_pose = self.pose
        if self.maneuver and self.maneuver.active and self.maneuver.step(self, DT):
            return
        sidestepping = self.selected.startswith("sidestep_")
        if self.level == "STOP" or sidestepping:
            self.speed = 0.0
        else:
            self.speed += clamp(self.goal_speed - self.speed, -2.0 * DT, 0.85 * DT)
        ds = self.speed * DT
        if self.errand and self.errand["phase"] == "outbound":
            ds = min(ds, max(0, self.errand["at"] - self.station))
        if self.errand and self.errand["phase"] == "collecting":
            ds = self.speed = 0.0
        if self.level == "STOP":
            side, lane_speed = self.side, 0.0
        else:
            side, lane_speed = lateral_motion(
                self.side, self.lateral_speed, self.goal_side, DT
            )
        if abs(side - self.side) > 0.0001:
            phase = self.phase + math.hypot(ds, 1.18 * (side - self.side)) / self.stride
            side = self.steps.supported_offset(
                self.station + ds, self.side, side, phase, self.stride
            )
        start = self.world.surface(self.scene, self.station, self.side)[0]
        end = self.world.surface(self.scene, self.station + ds, side)[0]
        # On the outside of a turn a metre of centreline can span much farther
        # on the pavement. Bound the physical step, including its lateral part.
        reach = math.hypot(self.speed, abs(lane_speed)) * DT + 0.015
        if math.dist(start[:2], end[:2]) > reach:
            lo, hi = 0.0, 1.0
            for _ in range(7):
                mid = (lo + hi) / 2
                probe = self.world.surface(
                    self.scene,
                    self.station + mid * ds,
                    self.side + mid * (side - self.side),
                )[0]
                if math.dist(start[:2], probe[:2]) <= reach:
                    lo = mid
                else:
                    hi = mid
            ds *= lo
            side = self.side + lo * (side - self.side)
            end = self.world.surface(self.scene, self.station + ds, side)[0]
        phase_step = math.hypot(ds, 1.18 * (side - self.side)) / self.stride
        docking = bool(
            self.errand
            and self.errand["phase"] == "outbound"
            and self.errand["at"] - self.station < 0.65
        )
        side_step = (
            (docking or sidestepping)
            and self.selected != "wait"
            and abs(self.goal_side - self.side) > 0.045
        )
        if side_step:
            # Continue exchanging support feet while aligning sideways, even
            # when the counter has stopped forward travel.
            phase_step = max(phase_step, 0.055)
        support = self.steps.support_progress(start, end, self.phase + phase_step)
        if support < 1.0:
            ds *= support
            side = self.side + support * (side - self.side)
            end = self.world.surface(self.scene, self.station + ds, side)[0]
        occupants = self.nearby + self.mobile_solids
        margin, obj = swept_clearance(start, end, occupants)
        if margin < BUFFER:
            ds = 0.0
            phase_step = 0.0
            side = self.side
            self.speed = 0.0
            self.goal_speed = 0.0
            self.level = "STOP"
            self.blocked_by = obj.id
            end = start
            margin, _ = swept_clearance(start, start, occupants)
        self.clearance = margin
        self.minimum_seen = min(self.minimum_seen, margin)
        backup_steps = self.steps.snapshot() if margin < 1.0 else None
        self.velocity = [(b - a) / DT for a, b in zip(start, end)]
        travel = math.dist(start, end)
        self.odometer += travel
        self.station += ds
        self.lateral_speed = lane_speed if abs(side - old_side) > 0.00005 else 0.0
        self.side = side
        self.stride = stride_length(self.action, self.speed, self.steps.terrain_scale)
        self.phase += phase_step
        self.last_yaw = self.yaw
        behind, _ = self.route.sample(self.station - 0.13)
        ahead, _ = self.route.sample(self.station + 0.22)
        heading = math.atan2(ahead[1] - behind[1], ahead[0] - behind[0])
        heading += clamp(
            math.atan2(self.lateral_speed, max(0.26, self.speed)), -0.64, 0.64
        )
        delta = math.atan2(math.sin(heading - self.yaw), math.cos(heading - self.yaw))
        turn_rate = (
            clamp(4.8 * delta, -1.55, 1.55) if travel > 0.0001 or docking else 0.0
        )
        self.yaw_rate += clamp(turn_rate - self.yaw_rate, -4.1 * DT, 4.1 * DT)
        self.yaw += self.yaw_rate * DT
        self.duration = max(1.0, self.time)
        self.midpoint = None
        if (
            self.speed > 0.015
            and self.steps.rest is None
            and hasattr(self.motion, "pose_planned")
        ):
            avg_speed = (old_speed + self.speed) * 0.5
            self.midpoint = (
                self.model,
                self.world,
                self.scene,
                (old_station + self.station) * 0.5,
                (old_side + self.side) * 0.5,
                (old_phase + self.phase) * 0.5,
                stride_length(self.action, avg_speed, self.steps.terrain_scale),
                (old_yaw + self.yaw) * 0.5,
                self.action,
                avg_speed,
                self.steps.snapshot(),
            )
        if (
            self.speed < 0.001
            and self.goal_speed < 0.001
            and not (side_step and self.level != "STOP")
        ):
            self.speed = 0.0
            self.steps.settle(self.station, self.side, self.pose["feet"], DT)
        else:
            if self.steps.rest is not None:
                self.phase = math.floor(self.phase) + 1.08
                self.steps.resume(self.phase)
            self.steps.update(
                self.station,
                self.side,
                self.phase,
                self.stride,
                self.goal_side,
                max(0.22, self.speed) if side_step else self.speed,
                self.goal_speed,
                self.action,
            )
        proposed = self._pose_at(self.station, self.phase)
        if backup_steps is not None:
            # Check the swinging shoe separately. Its toe can extend beyond the
            # trunk envelope on a stair or an abrupt change of direction.
            poses = [self.pose]
            if self.midpoint:
                poses.append(self.motion.pose_planned(*self.midpoint))
            poses.append(proposed)
            for first, second in zip(poses, poses[1:]):
                closest, barrier = min(
                    (
                        swept_clearance(
                            a["position"],
                            b["position"],
                            occupants,
                            radius=SHOE_RADIUS,
                            height=0.16,
                            below=0.085,
                        )
                        for a, b in zip(first["feet"], second["feet"])
                    ),
                    key=lambda item: item[0],
                )
                if closest < BUFFER:
                    self.station, self.side, self.phase, self.yaw = (
                        old_station,
                        old_side,
                        old_phase,
                        old_yaw,
                    )
                    self.speed = self.goal_speed = self.lateral_speed = (
                        self.yaw_rate
                    ) = 0.0
                    self.level = "STOP"
                    self.blocked_by = barrier.id
                    self.active = barrier
                    self.steps = backup_steps
                    self.midpoint = None
                    self.velocity = [0.0, 0.0, 0.0]
                    self.odometer -= travel
                    self.clearance = swept_clearance(start, start, occupants)[0]
                    proposed = self.pose
                    break
        if self.tick_id % 3 == 0:
            p, _ = self.world.surface(self.scene, self.station, self.side)
            self.trace = (self.trace + [p])[-70:]
        self.advance_errand()
        self._update_pose(proposed)
        self._remember_mode(self._mode())

    def _pose_at(self, station, phase):
        args = (
            self.model,
            self.world,
            self.scene,
            station,
            self.side,
            phase,
            self.stride,
            self.yaw,
            self.action,
            self.speed,
        )
        planned = getattr(self.motion, "pose_planned", None)
        return planned(*args, self.steps) if planned else self.motion.pose(*args)

    def _update_pose(self, proposed=None):
        self.pose = proposed or self._pose_at(self.station, self.phase)
        self.service_arm(self.pose, self.time)
        args = (
            self.world,
            self.scene,
            self.station,
            self.side,
            self.phase,
            self.stride,
        )
        planned = getattr(self.footholds, "targets_planned", None)
        self.holds = (
            planned(*args, self.steps) if planned else self.footholds.targets(*args)
        )
        for foot in self.pose["feet"]:
            k = foot["foot"]
            if foot["contact"] and not self.contacts[k] and k in self.targets:
                measured = foot["position"]
                if "landingPosition" in foot and "contactPoint" in foot:
                    measured = [
                        v + a - b
                        for v, a, b in zip(
                            foot["landingPosition"],
                            foot["contactPoint"],
                            foot["contactTarget"],
                        )
                    ]
                self.actual_errors[k] = math.dist(measured, self.targets[k])
            if not foot["contact"] and self.contacts[k]:
                self.targets[k] = next(
                    h["position"] for h in self.holds if h["foot"] == k
                )
            self.contacts[k] = foot["contact"]
            self.foot_trails[k] = (self.foot_trails[k] + [foot["position"]])[-16:]
            foot["predictionError"] = self.actual_errors[k]

    def _mode(self):
        active = self.status in ("running", "preview")
        crowd = self.active is not None and self.active.kind in (
            "pedestrian",
            "dog",
            "leash",
        )
        return (
            "OFFLINE"
            if self.offline
            else "ERROR"
            if self.level == "STOP"
            else "PAUSED"
            if not active
            else "STAIR_CLIMB"
            if self.action == "stairs"
            else "CROWD_AVOIDANCE"
            if crowd or self.level == "CAUTION" and not self.active
            else "OBSTACLE_TRAVERSAL"
            if self.active
            else "CITY_WALK"
        )

    def _remember_mode(self, mode):
        if mode != self.last_mode:
            self.events = (self.events + [dict(time=self.time, mode=mode)])[-12:]
            self.last_mode = mode

    def frame(self):
        p, heading = self.world.surface(self.scene, self.station, self.side)
        mode = self._mode()
        self._remember_mode(mode)
        active = self.status in ("running", "preview")
        robot = self.pose.copy()
        if self.motor_mid:
            robot["midPose"] = {
                key: self.motor_mid[key]
                for key in (
                    "position",
                    "rotation",
                    "baseHeight",
                    "quaternion",
                    "jointStates",
                )
            }
            robot["midPose"]["from"] = round(self.time - DT, 2)
        elif self.midpoint:
            mid = self.motion.pose_planned(*self.midpoint)
            self.service_arm(mid, self.time - DT / 2)
            robot["midPose"] = {
                key: mid[key]
                for key in ("position", "baseHeight", "rotation", "jointStates")
            }
            robot["midPose"]["from"] = round(self.time - DT, 2)
        holds = self.holds
        moving = active and self.speed > 0.02
        state = (
            "Idle"
            if not active
            else "Stopping"
            if self.level == "STOP" or self.selected == "wait"
            else "Stair Climbing"
            if self.action == "stairs"
            else "Obstacle Avoidance"
            if self.active or self.selected != "forward"
            else "Turning"
            if abs(self.yaw - self.last_yaw) > 0.075
            else "Recovery"
            if self.goal_speed - self.speed > 0.35
            else "Walking"
            if moving
            else "Idle"
        )
        robot.update(
            state=state,
            speed=math.hypot(*self.velocity[:2]) if active else 0.0,
            velocity=self.velocity.copy() if active else [0.0, 0.0, 0.0],
            policy=getattr(self.motion, "name", "约束逆运动学"),
            target=self.action if self.action != "forward" else self.selected,
        )
        if self.maneuver and self.maneuver.phase in (
            "performing",
            "recovering",
            "balancing",
            "returning",
            "stopped",
        ):
            robot["state"] = (
                "Recovery"
                if self.maneuver.phase in ("recovering", "balancing")
                else "Idle"
            )
            robot["target"] = (
                self.maneuver.kind
                if self.maneuver.phase == "performing"
                else self.maneuver.phase
            )

        candidates = [
            dict(id=c["id"], risk=c["risk"], path=c["path"]) for c in self.candidates
        ]
        area = []
        for hold in holds:
            dx, dy = hold["position"][0] - p[0], hold["position"][1] - p[1]
            s = self.station + dx * math.cos(heading) + dy * math.sin(heading)
            side = self.side - dx * math.sin(heading) + dy * math.cos(heading)
            for i in (-1, 0, 1):
                for j in (-2, -1, 0, 1, 2):
                    area.append(
                        self.world.surface(self.scene, s + i * 0.12, side + j * 0.07)[0]
                    )
        lead = self.speed * 0.18
        future = (
            self._pose_at(self.station + lead, self.phase + lead / self.stride)
            if lead
            else self.pose
        )
        risk = clamp((0.45 - self.predicted) / 0.65, 0.0, 1.0)
        return dict(
            version=1,
            source="SIMULATION",
            errand=self.errand_frame(),
            maneuver=self.maneuver.info() if self.maneuver else None,
            timestamp=self.time,
            mode=mode,
            status=self.status,
            scene=self.scene,
            rate=self.rate,
            duration=self.duration,
            robot=robot,
            layout=layout(mode),
            events=self.events,
            sensors=self.sensors.copy(),
            perception=dict(
                pedestrians=[o for o in self.people if o["kind"] == "pedestrian"],
                actors=[o for o in self.actors.values() if o["kind"] != "leash"],
                depth=dict(
                    width=49,
                    height=9,
                    range=RANGE,
                    bytes=[
                        round(255 * v / RANGE)
                        for row in reversed(self.depth)
                        for v in reversed(row)
                    ]
                    if self.sensors["depth"]
                    else [],
                    risk=self.risks[1],
                    hits=len(self.returns),
                ),
                semanticMap=self.memory.frame(p),
                pointCloud=self.cloud,
            ),
            navigation=dict(
                globalRoute=self.global_path,
                lap=1 + int(self.station // self.route.length),
                distance=self.odometer,
                section=next(
                    name
                    for begin, name in reversed(self.world.course["sections"])
                    if self.station % self.route.length >= begin
                ),
                localCandidates=candidates,
                selected=self.selected,
                selectedTrajectory=next(
                    c["path"] for c in candidates if c["id"] == self.selected
                ),
                station=self.station % self.route.length,
                length=self.route.length,
                history=self.trace,
                activeObstacle=self.blocked_by,
            ),
            terrain=dict(
                elevationMap=area,
                predictedFootholds=holds,
                footTrails=self.foot_trails,
                stepHeight=0.145
                if self.action == "stairs"
                else max(h["stepHeight"] for h in holds),
                terrainRisk=1 - min(h["confidence"] for h in holds),
                predictedPose=future["jointStates"],
            ),
            safety=dict(
                level=self.level,
                clearance=self.clearance if math.isfinite(self.clearance) else None,
                bodyRadius=BODY_RADIUS,
                bodyHeight=BODY_HEIGHT,
                obstacleKind=self.active.kind if self.active else None,
                minimumDistance=self.distance if math.isfinite(self.distance) else None,
                predictedDistance=self.predicted
                if math.isfinite(self.predicted)
                else None,
                risk=risk,
                riskZones=[[*self.zone, self.world.ground(*self.zone)]]
                if self.zone and risk > 0.08
                else [],
            ),
            fixtures=self.fixtures,
        )


def wire_json(data):
    # Bounded precision preserves the metric detail while keeping local recordings compact.
    def pack(value):
        if isinstance(value, float):
            return round(value, 4)
        if isinstance(value, list):
            return [pack(v) for v in value]
        if isinstance(value, dict):
            return {k: pack(v) for k, v in value.items()}
        return value

    return json.dumps(
        pack(data), ensure_ascii=False, separators=(",", ":"), allow_nan=False
    )
