import { gzipSync, strToU8, strFromU8 } from 'fflate'
import { presets, type Command, type Frame, type SolidRow } from '../types'
import { readFrame } from './protocol'

export type Source = 'live' | 'replay'
export type Stream = (frame: Frame) => void
export type Failure = (reason: string) => void
export interface Backend {
  open(on: Stream, fail: Failure): void
  send(cmd: Command): void
  close(): void
}

export class OfflineBackend implements Backend {
  constructor(private solids: SolidRow[]) {}
  private worker?: Worker
  private physics?: Worker
  open(on: Stream, fail: Failure, progress?: (message: string) => void) {
    const worker = (this.worker = new Worker('/simulation-worker.js'))
    worker.onmessage = ({ data }) => {
      try {
        if (data.type === 'progress') progress?.(data.message)
        else if (data.type === 'error') fail(data.message)
        else if (data.type === 'solve_motion') this.solveMotion(data, worker)
        else if (data.type === 'frame') on(readFrame(data.data))
      } catch (error) {
        fail(String(error))
      }
    }
    worker.onerror = (e) => fail(e.message || '离线仿真线程启动失败')
    worker.postMessage({ type: 'init', solids: this.solids })
  }
  send(cmd: Command) {
    this.worker?.postMessage(cmd)
  }
  private solveMotion(
    request: {
      task?: string
      requestId: number
      sequence?: number
      operation?: string
    },
    street: Worker,
  ) {
    const unavailable = () =>
      street.postMessage({
        type: 'solved_motion',
        result: { type: 'error', requestId: request.requestId },
      })
    try {
      const physics = (this.physics ??= new Worker('/motor-worker.js', {
        type: 'module',
      }))
      physics.onmessage = ({ data }) => {
        const buffers =
          data.type === 'motion'
            ? data.parts.flatMap(
                (part: {
                  samples: Float32Array
                  contacts: Uint8Array
                  support: Float32Array
                }) => [
                  part.samples.buffer,
                  part.contacts.buffer,
                  part.support.buffer,
                ],
              )
            : []
        street.postMessage({ type: 'solved_motion', result: data }, buffers)
      }
      physics.onerror = () => {
        physics.terminate()
        this.physics = undefined
        unavailable()
      }
      physics.postMessage({ ...request, type: request.operation ?? 'perform' })
    } catch {
      unavailable()
    }
  }
  close() {
    this.physics?.terminate()
    this.worker?.terminate()
  }
}
export class Recording {
  frames: Frame[] = []
  append(f: Frame) {
    const previous = this.frames.at(-1)
    if (
      previous &&
      (f.scene !== previous.scene || f.timestamp < previous.timestamp - 0.01)
    )
      this.frames = []
    const last = this.frames.at(-1)
    const taskChanged =
      last?.errand?.phase !== f.errand?.phase ||
      last?.errand?.facility !== f.errand?.facility ||
      last?.maneuver?.phase !== f.maneuver?.phase ||
      last?.maneuver?.requestId !== f.maneuver?.requestId
    const observationChanged =
      taskChanged || last?.sensors?.depth !== f.sensors?.depth
    if (last && f.timestamp === last.timestamp && observationChanged) {
      this.frames[this.frames.length - 1] = f
    } else if (
      !last ||
      f.timestamp - last.timestamp >=
        (f.robot.quaternion || last.robot.quaternion ? 0.085 : 0.38) ||
      (f.timestamp > last.timestamp &&
        (f.mode !== last.mode || observationChanged || f.status === 'complete'))
    ) {
      this.frames.push(f)
    }
    while (
      this.frames.length > 1 &&
      f.timestamp - this.frames[0].timestamp > 120
    )
      this.frames.shift()
  }
  export() {
    const bytes = gzipSync(
      strToU8(JSON.stringify({ format: 'citywalk/1', frames: this.frames })),
      { level: 2 },
    )
    const url = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], { type: 'application/gzip' }),
    )
    const a = document.createElement('a')
    a.href = url
    a.download = 'CityWalk-' + (this.frames[0]?.scene || 'route') + '.json.gz'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  static async import(file: File) {
    if (file.size > 100_000_000) throw Error('录制文件超过 100 MB')
    const b = new Uint8Array(await file.arrayBuffer())
    let buffer = b as Uint8Array
    if (b[0] === 31 && b[1] === 139) {
      const stream = new Blob([b])
        .stream()
        .pipeThrough(new DecompressionStream('gzip'))
        .getReader()
      const pieces: Uint8Array[] = []
      let total = 0
      for (;;) {
        const part = await stream.read()
        if (part.done) break
        total += part.value.length
        if (total > 150_000_000) {
          await stream.cancel()
          throw Error('展开的录制文件超过 150 MB')
        }
        pieces.push(part.value)
      }
      buffer = new Uint8Array(total)
      let pos = 0
      for (const part of pieces) {
        buffer.set(part, pos)
        pos += part.length
      }
    }
    const d = JSON.parse(strFromU8(buffer))
    if (
      d.format !== 'citywalk/1' ||
      !Array.isArray(d.frames) ||
      d.frames.length < 2 ||
      d.frames.length > 4000
    )
      throw Error('请选择 CityWalk 导出的录制文件')
    const frames: Frame[] = d.frames.map(readFrame)
    if (
      frames.some(
        (f, i) =>
          i > 0 &&
          (f.scene !== frames[0].scene ||
            f.timestamp <= frames[i - 1].timestamp),
      )
    )
      throw Error('录制时间轴不连续')
    return frames
  }
}

export class ReplayBackend implements Backend {
  private position = 0
  private playing = true
  private rate = 1
  private timer?: number
  private emit?: Stream
  constructor(private frames: Frame[]) {}
  private get duration() {
    return this.frames.at(-1)!.timestamp - this.frames[0].timestamp
  }
  private draw() {
    const target = this.frames[0].timestamp + this.position
    let lo = 0,
      hi = this.frames.length - 1
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2)
      if (this.frames[mid].timestamp <= target) lo = mid
      else hi = mid - 1
    }
    const f = this.frames[lo]
    this.emit?.({
      ...f,
      timestamp: this.position,
      duration: this.duration,
      rate: this.rate,
      status: this.playing
        ? 'running'
        : this.position === this.duration
          ? 'complete'
          : 'paused',
      ...(this.playing ? {} : { mode: 'PAUSED', layout: presets.PAUSED }),
    })
  }
  open(on: Stream) {
    this.emit = on
    let last = performance.now()
    this.draw()
    this.timer = window.setInterval(() => {
      const now = performance.now()
      if (this.playing) {
        this.position = Math.min(
          this.duration,
          this.position + ((now - last) / 1000) * this.rate,
        )
        if (this.position >= this.duration) this.playing = false
        this.draw()
      }
      last = now
    }, 80)
  }
  send(c: Command) {
    if (c.type === 'start') {
      if (this.position >= this.duration) this.position = 0
      this.playing = true
    }
    if (c.type === 'pause') this.playing = false
    if (c.type === 'rate') this.rate = c.value
    if (c.type === 'reset') {
      this.playing = false
      this.position = 0
    }
    if (c.type === 'seek')
      this.position = Math.max(0, Math.min(this.duration, c.value))
    this.draw()
  }
  close() {
    clearInterval(this.timer)
  }
}
