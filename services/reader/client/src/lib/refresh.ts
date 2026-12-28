import { useCallback } from "react"
import { useRevalidator } from "react-router-dom"

import { refreshToken } from "./auth"
import { withFreshData } from "./cache"

// A revalidation (not a navigation) so the page stays put.
export function useRefresh() {
  const { revalidate, state } = useRevalidator()
  const refresh = useCallback(async () => {
    await refreshToken()
    await withFreshData(revalidate)
  }, [revalidate])
  return { refresh, refreshing: state === "loading" }
}
