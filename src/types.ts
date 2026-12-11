import presets from './layout/presets.json'
export type Vec = [number, number, number]
export type XY = [number, number]
export type SceneId = 'journey' | 'city' | 'crowd' | 'stairs' | 'passage'
export type Mode = keyof typeof presets
export const sceneInfo = {
  journey: { name: '连续行走', from: '环线', to: '', code: '' },
  city: { name: '步道', from: '', to: '', code: '' },
  crowd: { name: '交会', from: '', to: '', code: '' },
  stairs: { name: '阶梯', from: '', to: '', code: '' },
  passage: { name: '通行', from: '', to: '', code: '' },
} as const
export const modeNames: Record<Mode, string> = {
  CITY_WALK: '城市导航',
  STAIR_CLIMB: '地形导航',
  CROWD_AVOIDANCE: '人群避障',
  OBSTACLE_TRAVERSAL: '障碍穿越',
  PAUSED: '暂停 / 回放',
  OFFLINE: '离线仿真',
  ERROR: '安全告警',
}
export const actions: Record<string, string> = {
  reflex: '保持平衡',
  front: '前空翻',
  side: '侧空翻',
  back: '后空翻',
  balancing: '调整平衡',
  recovering: '自行起身',
  returning: '返回步行',
  stopped: '已停下',
  forward: '直行',
  errand: '靠近取货点',
  vision_0: '深度引导绕行',
  vision_1: '深度引导绕行',
  left_far: '向左绕行',
  right_far: '向右绕行',
  slow: '减速让行',
  left: '左侧绕行',
  right: '右侧绕行',
  wait: '等待',
  sidestep_left: '向左侧移',
  sidestep_right: '向右侧移',
  stairs: '上下阶梯',
  duck: '俯身通过',
  sideways: '侧身通过',
  step_over: '抬脚跨越',
  detour: '绕行',
}
export const states: Record<string, string> = {
  Idle: '待机',
  Walking: '行走',
  Turning: '转向',
  'Stair Climbing': '阶梯行走',
  'Obstacle Avoidance': '避障',
  Stopping: '制动',
  Recovery: '恢复步态',
}
export const layers = {
  buildings: '城市建筑',
  ground: '地面高程',
  roads: '道路与步道',
  cloud: '激光点云',
  semantic: '语义实例',
  people: '动态行人',
  obstacles: '场景障碍',
  global: '全局路径',
  local: '局部候选路径',
  footholds: '预测落脚点',
}
export type Layer = keyof typeof layers
export type CameraMode = 'block' | 'follow' | 'orbit' | 'top'
export type Layout = typeof presets.CITY_WALK
export { presets }
export interface Foot {
  foot: 'L' | 'R'
  position: Vec
  target: Vec
  contact: boolean
  support?: 'heel' | 'flat' | 'toe' | 'swing'
  predictionError: number
}
export interface Object3DData {
  id: string
  kind: string
  name?: string
  position: Vec
  velocity?: Vec
}
export interface Person extends Object3DData {
  role?: 'resident' | 'senior' | 'shopper'
  owner?: string
  yaw?: number
  phase?: number
  velocity: Vec
  prediction: Vec[]
}
export interface Instance extends Object3DData {
  state: 'observed' | 'occluded' | 'lost'
  moving: boolean
  firstSeen: number
  lastSeen: number
  history: Vec[]
}
export interface Fixture extends Object3DData {
  rails?: number[]
  landing?: boolean
  yaw: number
  station: number
  side?: number
  width: number
  height: number
  length: number
}
export type ErrandKind = 'parcel' | 'groceries'
export type ManeuverKind = 'front' | 'side' | 'back'
export interface Maneuver {
  kind: ManeuverKind | 'reflex'
  requestId: number
  phase:
    | 'waiting'
    | 'performing'
    | 'balancing'
    | 'recovering'
    | 'returning'
    | 'completed'
    | 'stopped'
    | 'cancelled'
    | 'unavailable'
    | 'skipped'
  passed: boolean | null
}
export interface Errand {
  kind: ErrandKind
  phase: 'outbound' | 'collecting' | 'returning' | 'completed' | 'cancelled'
  facility: string
  hand: 'L' | 'R'
  pickup: Vec
  remaining: number
  handoff: number
}
export interface Frame {
  errand?: Errand | null
  sensors?: { lidar: boolean; semantics: boolean; depth?: boolean }
  version: 1
  source: 'SIMULATION'
  maneuver?: Maneuver | null
  timestamp: number
  mode: Mode
  status: 'preview' | 'running' | 'paused' | 'complete'
  scene: SceneId
  rate: number
  duration: number
  robot: {
    model: string
    position: Vec
    rotation: Vec
    velocity: Vec
    baseHeight: number
    quaternion?: [number, number, number, number]
    jointStates: Record<string, number>
    state: string
    speed: number
    gaitPhase: number
    cadence?: number
    trackingPosition?: Vec
    midPose?: {
      quaternion?: [number, number, number, number]
      from: number
      position: Vec
      baseHeight: number
      rotation: Vec
      jointStates: Record<string, number>
    }
    policy: string
    target: string
    feet: Foot[]
    com: Vec
    motionError: number
  }
  perception: {
    actors?: Person[]
    depth?: {
      width: number
      height: number
      range: number
      bytes: number[]
      risk: number
      hits: number
    }
    pedestrians: Person[]
    pointCloud: Vec[]
    semanticMap: {
      objects: Instance[]
      relations: { source: string; relation: string; target: string }[]
      instances: number
      voxelCount: number
      points?: Vec[]
    }
  }
  navigation: {
    lap?: number
    distance?: number
    section?: string
    globalRoute: Vec[]
    localCandidates: { id: string; risk: number; path: Vec[] }[]
    selectedTrajectory: Vec[]
    selected: string
    station: number
    length: number
    history: Vec[]
    activeObstacle: string | null
  }
  terrain: {
    elevationMap: Vec[]
    predictedFootholds: {
      foot: 'L' | 'R'
      position: Vec
      confidence: number
      safe: boolean
      stepHeight: number
    }[]
    footTrails: Record<'L' | 'R', Vec[]>
    terrainRisk: number
    stepHeight: number
    predictedPose: Record<string, number>
  }
  safety: {
    clearance?: number | null
    bodyRadius?: number
    bodyHeight?: number
    obstacleKind?: string | null
    level: 'SAFE' | 'CAUTION' | 'STOP'
    minimumDistance: number | null
    predictedDistance: number | null
    risk: number
    riskZones: Vec[]
  }
  fixtures: Fixture[]
  events: { time: number; mode: Mode }[]
  layout: Layout
}
export type Command =
  | { type: 'start' | 'pause' | 'reset' | 'offline' | 'cancel_errand' }
  | { type: 'errand'; kind: ErrandKind }
  | { type: 'maneuver'; kind: ManeuverKind }
  | { type: 'scene'; scene: SceneId }
  | { type: 'seek' | 'rate'; value: number }
  | { type: 'sensor'; sensor: 'lidar' | 'semantics' | 'depth'; value: boolean }
export interface Grid {
  x: number
  y: number
  step: number
  cols: number
  rows: number
  values: number[]
  originAltitude: number
}
export interface Area {
  id: string
  name: string
  kind: string
  ring: XY[]
  holes: XY[][]
  height?: number
  base?: number
  color?: string
  roof?: string
  outline?: boolean
  part?: boolean
  heightSource?: string
}
export type SolidRow = [
  string,
  string,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]
export interface Circuit {
  sidewalk?: XY[]
  forecourt?: {
    start: number
    end: number
    taper: number
    setback: number
    risers: number
    paving?: number
    innerEdge?: number
  }
  frontage?: {
    building: string
    edge: number
    lintel: number
    bays: {
      use: string
      label: string
      width: number
      door: number
      floor: number
    }[]
  }
  serviceBays?: { station: number; side: number; depth: number }[]
  path: XY[]
  width: number
  stairsAt: number
  sections: [number, string][]
}
export interface City {
  circuit: Circuit
  bounds: [number, number, number, number]
  origin: XY
  metersPerDegree: XY
  dem: Grid
  deck: {
    path: Vec[]
    stations: number[]
    bridge: boolean[]
    wayIds: number[]
    width: number
  }
  buildings: Area[]
  land: Area[]
  roads: {
    id: number
    kind: string
    name: string
    width: number
    p: XY[]
    bridge: boolean
  }[]
  fixtures: { kind: string; p: XY }[]
}

export function formatTime(sec: number) {
  const t = Math.max(0, Math.floor(sec))
  const seconds = (t % 60).toString().padStart(2, '0')
  const minutes = (Math.floor(t / 60) % 60).toString().padStart(2, '0')
  return t >= 3600
    ? [Math.floor(t / 3600), minutes, seconds].join(':')
    : [minutes, seconds].join(':')
}
