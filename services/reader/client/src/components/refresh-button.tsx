import React from "react"

import { useRefresh } from "../lib/refresh"

export function RefreshButton() {
  const { refresh, refreshing } = useRefresh()
  return (
    <button type="button" className="reader-refresh" onClick={refresh} disabled={refreshing}>
      {refreshing ? "Refreshing…" : "Refresh"}
    </button>
  )
}
