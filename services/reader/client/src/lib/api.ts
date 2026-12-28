import { ensureToken } from "./auth"
import type { FeedEntry } from "./entries"

const API_BASE = "/reader/api"

export type LatestPost = { title: string | null; publishedAt: string | null }

export type Feed = {
  id: string
  title: string
  folders: string[]
  count: number
  postsPerWeek: number | null
  medianIntervalDays: number | null
  updatedAt: string | null
  latestPost: LatestPost | null
}

export type River = { generatedAt: string | null; entries: FeedEntry[] }
export type Index = { generatedAt: string | null; feeds: Feed[] }

export class Unauthorized extends Error {
  constructor() {
    super("unauthorized")
  }
}

// A fresh request uses cache mode "reload". The service worker answers those
// from the network instead of its stale-while-revalidate cache.
async function getJson<T>(path: string, fresh = false): Promise<T> {
  const token = await ensureToken()
  const res = await fetch(`${API_BASE}/${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    cache: fresh ? "reload" : "default",
  })
  if (res.status === 401) throw new Unauthorized()
  if (!res.ok) throw new Error(`reader api ${path}: ${res.status}`)
  return (await res.json()) as T
}

export const getRiver = (fresh?: boolean) => getJson<River>("river", fresh)
export const getIndex = (fresh?: boolean) => getJson<Index>("index", fresh)
export const getFeed = (id: string, fresh?: boolean) =>
  getJson<FeedEntry[]>(`feeds/${encodeURIComponent(id)}`, fresh)
