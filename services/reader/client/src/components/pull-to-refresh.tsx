import React, { useEffect, useState } from "react"

import { useRefresh } from "../lib/refresh"

const TRIGGER_PX = 64
const MAX_PX = 96

// A drag inside a nested scroller (the calendar) scrolls that, not the page.
function startsInScroller(target: EventTarget | null) {
  for (let el = target as Element | null; el && el !== document.body; el = el.parentElement) {
    const scrolls = /auto|scroll/.test(getComputedStyle(el).overflowY)
    if (scrolls && el.scrollHeight > el.clientHeight) return true
  }
  return false
}

export function PullToRefresh() {
  const { refresh } = useRefresh()
  const [pull, setPull] = useState(0)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let startY: number | null = null
    let distance = 0

    const onStart = (event: TouchEvent) => {
      const atTop = window.scrollY <= 0 && event.touches.length === 1
      const pullsPage = atTop && !startsInScroller(event.target)
      startY = pullsPage ? event.touches[0].clientY : null
    }
    const onMove = (event: TouchEvent) => {
      if (startY === null) return
      // Half speed, so the indicator feels like it resists the finger.
      distance = Math.min(MAX_PX, Math.max(0, (event.touches[0].clientY - startY) / 2))
      setPull(distance)
    }
    const onEnd = () => {
      if (distance >= TRIGGER_PX) {
        setBusy(true)
        void refresh().finally(() => setBusy(false))
      }
      startY = null
      distance = 0
      setPull(0)
    }

    window.addEventListener("touchstart", onStart, { passive: true })
    window.addEventListener("touchmove", onMove, { passive: true })
    window.addEventListener("touchend", onEnd)
    window.addEventListener("touchcancel", onEnd)
    return () => {
      window.removeEventListener("touchstart", onStart)
      window.removeEventListener("touchmove", onMove)
      window.removeEventListener("touchend", onEnd)
      window.removeEventListener("touchcancel", onEnd)
    }
  }, [refresh])

  if (pull === 0 && !busy) return null

  const offset = busy ? TRIGGER_PX : pull
  return (
    <div
      className="reader-pull"
      style={{ transform: `translateY(${offset}px)`, opacity: offset / TRIGGER_PX }}
    >
      <progress className="reader-spinner" aria-label="Refreshing" />
    </div>
  )
}
