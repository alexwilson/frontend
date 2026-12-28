import { Unauthorized } from "./api"

const store = new Map<string, unknown>()
let refreshing = false

// Stale-while-revalidate, keyed per endpoint — so the manifest is fetched once
// and shared across views, and revisits are instant. During a refresh the
// fetcher is awaited instead, and a failed fetch keeps what is on screen.
export async function swr<T>(key: string, fetcher: (fresh: boolean) => Promise<T>): Promise<T> {
  const hit = store.get(key) as T | undefined
  if (hit !== undefined && !refreshing) {
    void fetcher(false)
      .then((fresh) => store.set(key, fresh))
      .catch(() => {})
    return hit
  }
  try {
    const fresh = await fetcher(refreshing)
    store.set(key, fresh)
    return fresh
  } catch (error) {
    if (hit === undefined || error instanceof Unauthorized) throw error
    return hit
  }
}

export async function withFreshData<T>(run: () => Promise<T>): Promise<T> {
  refreshing = true
  try {
    return await run()
  } finally {
    refreshing = false
  }
}
