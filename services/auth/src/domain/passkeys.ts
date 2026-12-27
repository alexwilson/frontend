// Passkey domain operations the plugin's own API does not cover: counts
// across users and removal by an admin.
import { count, eq } from 'drizzle-orm'
import { passkey, user } from '../schema'
import type { Db } from './db'

export async function countForEmail(db: Db, email: string): Promise<number> {
  const row = await db
    .select({ n: count() })
    .from(passkey)
    .innerJoin(user, eq(user.id, passkey.userId))
    .where(eq(user.email, email.toLowerCase()))
    .get()
  return row?.n ?? 0
}

export async function countAllByUser(db: Db): Promise<Map<string, number>> {
  const rows = await db
    .select({ userId: passkey.userId, n: count() })
    .from(passkey)
    .groupBy(passkey.userId)
    .all()
  return new Map(rows.map((r) => [r.userId, r.n]))
}

export async function deleteAllForUser(db: Db, userId: string): Promise<void> {
  await db.delete(passkey).where(eq(passkey.userId, userId)).run()
}
