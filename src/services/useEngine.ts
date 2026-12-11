import { useCallback, useEffect, useRef, useState } from 'react'
import type { Command, Frame, SolidRow } from '../types'
import { OfflineBackend, ReplayBackend, Recording } from './backends'

export function useEngine(solids: SolidRow[] | null) {
  const [frame, setFrame] = useState<Frame | null>(null),
    [replaying, setReplaying] = useState(false)
  const [message, setMessage] = useState('')
  const [progress, setProgress] = useState('')
  const live = useRef<OfflineBackend | null>(null),
    player = useRef<ReplayBackend | null>(null)
  const latest = useRef<Frame | null>(null),
    record = useRef(new Recording()),
    resume = useRef(false)
  useEffect(() => {
    if (!solids) return
    const backend = new OfflineBackend(solids)
    live.current = backend
    backend.open(
      (f) => {
        if (live.current !== backend) return
        latest.current = f
        if (!player.current) {
          setFrame(f)
          record.current.append(f)
        }
      },
      (err) => {
        if (live.current === backend) setMessage(err)
      },
      (msg) => {
        if (live.current === backend) setProgress(msg)
      },
    )
    return () => {
      live.current = null
      backend.close()
      player.current?.close()
      player.current = null
    }
  }, [solids])
  const send = useCallback((cmd: Command) => {
    if (cmd.type === 'reset' && !player.current)
      record.current = new Recording()
    ;(player.current || live.current)?.send(cmd)
  }, [])
  const replay = (frames: Frame[] = record.current.frames) => {
    if (frames.length < 2) {
      setMessage('至少需要两帧行走记录。')
      return
    }
    if (!player.current) {
      resume.current = latest.current?.status === 'running'
      live.current?.send({ type: 'pause' })
    }
    player.current?.close()
    const next = new ReplayBackend([...frames])
    player.current = next
    setReplaying(true)
    next.open(setFrame)
  }
  const returnLive = () => {
    player.current?.close()
    player.current = null
    setReplaying(false)
    setFrame(latest.current)
    if (resume.current) live.current?.send({ type: 'start' })
  }
  return {
    frame,
    replaying,
    send,
    replay,
    returnLive,
    record,
    message,
    progress,
    setMessage,
  }
}
