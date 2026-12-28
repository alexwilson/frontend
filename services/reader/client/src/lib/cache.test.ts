import { describe, expect, it, vi } from "vitest"

import { Unauthorized } from "./api"
import { swr, withFreshData } from "./cache"

describe("swr", () => {
  it("serves the cached value and revalidates in the background", async () => {
    const fetcher = vi.fn().mockResolvedValue("second").mockResolvedValueOnce("first")
    expect(await swr("background", fetcher)).toBe("first")
    expect(await swr("background", fetcher)).toBe("first")
    expect(await swr("background", fetcher)).toBe("second")
    expect(fetcher).toHaveBeenCalledWith(false)
  })

  it("waits for a fresh value during a refresh", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce("first").mockResolvedValueOnce("second")
    await swr("refresh", fetcher)
    let refreshed: unknown
    await withFreshData(async () => {
      refreshed = await swr("refresh", fetcher)
    })
    expect(refreshed).toBe("second")
    expect(fetcher).toHaveBeenLastCalledWith(true)
  })

  it("keeps the cached value when a refresh fails", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce("first").mockRejectedValueOnce(new Error("offline"))
    await swr("offline", fetcher)
    let refreshed: unknown
    await withFreshData(async () => {
      refreshed = await swr("offline", fetcher)
    })
    expect(refreshed).toBe("first")
  })

  it("reports a lost session during a refresh", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce("first").mockRejectedValueOnce(new Unauthorized())
    await swr("signed-out", fetcher)
    await expect(withFreshData(() => swr("signed-out", fetcher))).rejects.toBeInstanceOf(Unauthorized)
  })

  it("goes back to cached values after a refresh", async () => {
    const fetcher = vi.fn().mockResolvedValue("value")
    await withFreshData(() => swr("after", fetcher))
    await swr("after", fetcher)
    expect(fetcher).toHaveBeenLastCalledWith(false)
  })
})
