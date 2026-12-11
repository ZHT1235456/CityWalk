"""Build the contact model from the same BSD-licensed URDF and shoe geometry as the viewer."""

from pathlib import Path
from xml.etree import ElementTree as ET
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / ".cache/source"
sub = ET.SubElement


def vec(values):
    return " ".join(f"{v:.8g}" for v in values)


def shoe_hull(name):
    points = []
    for mesh in ET.parse(SOURCE / (name + ".dae")).findall(".//{*}mesh"):
        vertex = mesh.find("{*}vertices/{*}input").get("source")[1:]
        array = mesh.find("{*}source[@id='" + vertex + "']/{*}float_array")
        points.extend(np.fromstring(array.text, sep=" ").reshape(-1, 3))
    points = np.array(points)
    directions = [
        (x, y, z)
        for x in (-1, -0.35, 0, 0.35, 1)
        for y in (-1, 0, 1)
        for z in (-1, -0.28, 0, 0.28, 1)
        if (x, y, z) != (0, 0, 0)
    ]
    return np.unique(points[(points @ np.array(directions).T).argmax(0)], axis=0)


def build():
    robot = ET.parse(SOURCE / "serial_pm01_edu.urdf").getroot()
    model = ET.Element("mujoco", model="CityWalk motor training")
    model.append(
        ET.Comment(
            " Derived from the PM01-EDU URDF. BSD-3-Clause attribution in public/notices.html. "
        )
    )
    sub(
        model,
        "compiler",
        angle="radian",
        autolimits="true",
        eulerseq="XYZ",
        balanceinertia="true",
    )
    sub(
        model,
        "option",
        timestep="0.004",
        gravity="0 0 -9.81",
        integrator="implicitfast",
        iterations="18",
        cone="pyramidal",
    )
    defaults = sub(model, "default")
    sub(defaults, "joint", damping="0.32", armature="0.055")
    sub(
        defaults,
        "geom",
        friction="0.85 0.012 0.001",
        condim="3",
        solref="0.012 1",
        solimp="0.92 0.97 0.001",
    )
    assets = sub(model, "asset")
    world = sub(model, "worldbody")
    sub(world, "geom", name="floor", type="plane", size="12 12 0.1")
    actuators, sensors = sub(model, "actuator"), sub(model, "sensor")
    links = {link.get("name"): link for link in robot.findall("link")}
    joints = robot.findall("joint")

    def body(parent, name, joint=None):
        link = links[name]
        origin = joint.find("origin") if joint is not None else None
        node = sub(
            parent,
            "body",
            name=name,
            **(
                {"pos": origin.get("xyz"), "euler": origin.get("rpy")}
                if origin is not None
                else {}
            ),
        )
        if joint is None:
            sub(node, "freejoint", name="pelvis")
        elif joint.get("type") == "revolute":
            limit = joint.find("limit")
            sub(
                node,
                "joint",
                name=joint.get("name"),
                axis=joint.find("axis").get("xyz"),
                range=limit.get("lower") + " " + limit.get("upper"),
            )
        inertia = link.find("inertial")
        if inertia is not None:
            moment = inertia.find("inertia")
            origin = inertia.find("origin")
            sub(
                node,
                "inertial",
                pos=origin.get("xyz") if origin is not None else "0 0 0",
                mass=inertia.find("mass").get("value"),
                fullinertia=" ".join(
                    moment.get(k) for k in ("ixx", "iyy", "izz", "ixy", "ixz", "iyz")
                ),
            )
        for i, c in enumerate(link.findall("collision")):
            g = c.find("geometry")[0]
            origin = c.find("origin")
            shape = dict(type=g.tag, pos=origin.get("xyz"), euler=origin.get("rpy"))
            if g.tag == "cylinder":
                shape["size"] = vec(
                    [float(g.get("radius")), float(g.get("length")) / 2]
                )
            elif g.tag == "sphere":
                shape["size"] = g.get("radius")
            elif g.tag == "box":
                shape["size"] = vec(np.fromstring(g.get("size"), sep=" ") / 2)
            elif g.tag == "mesh":
                shape["mesh"] = name + "-hull"
                sub(
                    assets,
                    "mesh",
                    name=shape["mesh"],
                    vertex=vec(shoe_hull(name).ravel()),
                )
            sub(node, "geom", name=name + "-" + str(i), **shape)
        if link.findall("collision"):
            sensor = (
                "foot" + name[-1]
                if name.startswith("LINK_ANKLE_ROLL_")
                else "ground_" + name
            )
            sub(
                sensors,
                "contact",
                name=sensor,
                geom1="floor",
                body2=name,
                data="found",
                num="1",
            )
        for child in joints:
            childname = child.find("child").get("link")
            if child.find("parent").get("link") == name and "camera" not in childname:
                body(node, childname, child)

    body(world, "LINK_BASE")
    for j in sorted(
        (j for j in joints if j.get("type") == "revolute"), key=lambda j: j.get("name")
    ):
        name = j.get("name")
        limit = j.find("limit")
        torque = limit.get("effort")
        kp, kv = (
            (320, 12)
            if any(s in name for s in ("HIP_PITCH", "KNEE_PITCH", "HIP_ROLL"))
            else (165, 7)
            if "ANKLE" in name
            else (100, 4)
        )
        sub(
            actuators,
            "position",
            name=name,
            joint=name,
            kp=str(kp),
            kv=str(kv),
            ctrlrange=limit.get("lower") + " " + limit.get("upper"),
            forcerange="-" + torque + " " + torque,
        )
    sub(sensors, "subtreecom", name="com", body="LINK_BASE")
    for side in "LR":
        sub(
            sensors,
            "framepos",
            name="p" + side,
            objtype="body",
            objname="LINK_FOOT_" + side,
        )
    ET.indent(model, space="  ")
    ET.ElementTree(model).write(
        ROOT / "training/walker.xml", encoding="utf-8", xml_declaration=True
    )


if __name__ == "__main__":
    build()
