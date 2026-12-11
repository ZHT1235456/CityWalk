"""The service owns panel selection, order, density and suggested scene layers."""

PRESETS = {
    "CITY_WALK": (
        "city_walk",
        ["robot", "navigation"],
        ["semantics", "diagnostics"],
        ["global", "people"],
    ),
    "CROWD_AVOIDANCE": (
        "crowd_prediction",
        ["safety", "crowd", "navigation"],
        ["robot", "diagnostics"],
        ["people", "local", "semantic"],
    ),
    "STAIR_CLIMB": (
        "terrain_navigation",
        ["footholds", "terrain", "robot"],
        ["navigation", "diagnostics"],
        ["footholds", "local"],
    ),
    "OBSTACLE_TRAVERSAL": (
        "obstacle_motion",
        ["traversal", "safety", "robot"],
        ["terrain", "diagnostics"],
        ["obstacles", "local"],
    ),
    "PAUSED": (
        "trajectory_replay",
        ["replay", "robot"],
        ["navigation", "diagnostics"],
        ["global"],
    ),
    "OFFLINE": (
        "offline_simulation",
        ["connection", "navigation"],
        ["robot", "diagnostics"],
        ["global"],
    ),
    "ERROR": (
        "system_alert",
        ["safety", "diagnostics"],
        ["robot"],
        ["local", "obstacles"],
    ),
}


def layout(mode):
    preset, panels, collapsed, layers = PRESETS[mode]
    return dict(
        preset=preset,
        focus="three_scene",
        visiblePanels=panels,
        collapsedPanels=collapsed,
        priority=["three_scene", *panels],
        density="compact" if len(panels) > 2 else "normal",
        layers=layers,
        alertPosition="scene" if mode in ("ERROR", "CROWD_AVOIDANCE") else "panel",
    )
