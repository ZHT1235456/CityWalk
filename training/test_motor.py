"""Regression checks for signed rotations, real contacts and independent standing criteria."""

import unittest
import math
import sys
from pathlib import Path
from types import SimpleNamespace
import numpy as np
from motor import (
    DT,
    Trial,
    extend_policy,
    initial_policy,
    measure,
    simulate,
    trajectory,
)


sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.maneuvers import Maneuver
from backend.sensing import SolidIndex, Solid
from backend.impacts import detect_contact


class MotorCriteria(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.trial = Trial("balance", 15040)

    def motion(self, axis, sign=1):
        n = 440
        state = np.zeros((n, 62))
        sensors = np.zeros((n, self.trial.model.nsensordata))
        state[:, 0] = np.arange(1, n + 1) * DT
        state[:, 3] = 0.82
        theta = np.clip((np.arange(n) - 60) / 150, 0, 1) * 2 * math.pi * sign
        state[:, 4] = np.cos(theta / 2)
        state[:, 5 + axis] = np.sin(theta / 2)
        feet, _ = self.trial.sensor_indices
        sensors[:, feet] = 1
        sensors[55:216, feet] = 0
        return state, sensors

    def test_three_directions(self):
        for task, axis, sign in (("front", 1, 1), ("back", 1, -1), ("side", 0, 1)):
            st, se = self.motion(axis, sign)
            stats = measure(task, self.trial, st, se)[1]
            self.assertTrue(stats["success"])
            self.assertAlmostEqual(stats["airDegrees"], 360)
            self.assertAlmostEqual(stats["flight"], 161 * DT, places=3)

    def test_fast_landing_excludes_late_recovery(self):
        st, se = self.motion(1)
        st[216:266, 32] = 0.8
        r = measure("front", self.trial, st, se)[1]
        self.assertTrue(r["success"] and r["fast"])
        st[216:298, 32] = 0.8
        r = measure("front", self.trial, st, se)[1]
        self.assertTrue(r["success"])
        self.assertFalse(r["fast"])
        self.assertGreater(r["landingLag"], 0.25)

    def test_wrong_axis_direction_contact_and_hold(self):
        state, readings = self.motion(1, 1)
        for wrong in ("side", "back"):
            self.assertFalse(measure(wrong, self.trial, state, readings)[1]["success"])
        _, body = self.trial.sensor_indices
        readings[150, body[0]] = 1
        self.assertFalse(measure("front", self.trial, state, readings)[1]["success"])
        readings[150, body[0]] = 0
        state[-40, 32] = 1.1
        self.assertFalse(measure("front", self.trial, state, readings)[1]["success"])

    def test_contact_and_base_actuation(self):
        t = self.trial
        self.assertEqual(t.model.nu, 24)
        self.assertEqual(t.model.nq, 31)
        self.assertTrue((t.model.actuator_trnid[:, 0] > 0).all())
        self.assertTrue((t.model.actuator_forcerange[:, 1] <= 164).all())
        st, se = self.motion(1)
        se[:, t.sensor_indices[0]] = 1
        self.assertFalse(measure("front", t, st, se)[1]["success"])

    def test_street_waits_for_clear_space(self):
        m = Maneuver("side", 1)
        m.parts = [{}]
        m.space = [(0, 0, 0), (1.2, 0, 1)]
        scene = SimpleNamespace(
            scene="journey",
            station=0,
            side=0,
            level="SAFE",
            pose={},
            index=SolidIndex([["p", "column", 0.6, 0, 0.06, 0.15, 0.15, 1.4, 0]]),
            mobile_solids=[],
            actors={},
            world=SimpleNamespace(
                surface=lambda *args: ([0.0, 0.0, 0.06], 0.0),
                ground=lambda *p: 0.0,
                tread=lambda s: None,
            ),
        )
        self.assertFalse(m.prepare(scene))
        scene.index = SolidIndex([])
        scene.mobile_solids = [
            Solid("person", "pedestrian", 1.2, 2, 0.06, 0.4, 0.4, 1.8)
        ]
        scene.actors = {"person": {"velocity": [0, -2, 0]}}
        self.assertFalse(m.prepare(scene))
        scene.mobile_solids = []
        self.assertTrue(m.prepare(scene))
        m.support_path = [(0.5, 0)]
        scene.world.ground = lambda x, y: 0.12 * x
        self.assertFalse(m.prepare(scene))

    def test_fresh_impact_during_recovery(self):
        pose = dict(
            position=[0, 0, 0.06],
            rotation=[0, 0, 0],
            jointStates={"knee": 0.2},
            baseHeight=0.72,
        )
        e = SimpleNamespace(
            maneuver=None,
            contacting=set(),
            pose=pose,
            previous_body_pose=pose,
            velocity=[0, 0, 0],
            impact_serial=0,
            mobile_solids=[],
            actors={},
        )
        for key, side in [("first", -1), ("second", 1)]:
            actor = Solid(key, "pedestrian", side * 0.3, 0, 0.06, 0.35, 0.35, 1.7, 0)
            e.mobile_solids.append(actor)
            e.actors[key] = {"velocity": [-side, 0, 0]}
            detect_contact(e)
            self.assertEqual(e.impact_serial, len(e.mobile_solids))
            e.maneuver.phase = "recovering"
            detect_contact(e)
            self.assertEqual(e.impact_serial, len(e.mobile_solids))
        self.assertLess(abs(abs(e.maneuver.collision["azimuth"]) - math.pi), 1e-8)

    def test_landing_feedback_preserves_takeoff(self):
        trial = Trial("front", 151202)
        launch, _ = initial_policy("front")
        standing = extend_policy("balance", initial_policy("balance")[0])
        bent = standing.copy()
        bent[1] += 0.65
        states, _ = simulate(
            "front", [launch, launch], [trial, trial], landings=[standing, bent]
        )
        start = trajectory("front", launch)[2]
        self.assertEqual(states.shape[1], round(3 / DT))
        np.testing.assert_array_equal(states[0, :start], states[1, :start])
        self.assertGreater(
            np.max(abs(states[0, start:, 8:32] - states[1, start:, 8:32])), 0.05
        )


if __name__ == "__main__":
    unittest.main()
