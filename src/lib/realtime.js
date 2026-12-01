import { query } from '../config/db.js'

const sseClients = new Set()

/** Registers an authenticated SSE response stream and cleans up on disconnect. */
export function addSseClient(res) {
  sseClients.add(res)
  const keepAlive = setInterval(() => {
    try {
      res.write(': keepalive\n\n')
    } catch {
      clearInterval(keepAlive)
      sseClients.delete(res)
    }
  }, 25000)

  res.on('close', () => {
    clearInterval(keepAlive)
    sseClients.delete(res)
  })
}

/** Broadcasts a named SSE event to all connected admin clients. */
export function broadcastEvent(eventName, payload = {}) {
  if (sseClients.size === 0) return
  const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`
  for (const res of sseClients) {
    try {
      res.write(msg)
    } catch {
      sseClients.delete(res)
    }
  }
}

/**
 * Persists an admin broadcast notification in `notifications` (after commit)
 * with duplicate prevention, then broadcasts `notification_created` over SSE.
 */
export async function createAdminNotification({ type = 'system', title, body, link = null }) {
  try {
    // Prevent duplicate notifications for the same event
    const existing = await query(
      `SELECT id FROM notifications
        WHERE type = $1 AND title = $2 AND body = $3
          AND created_at > NOW() - INTERVAL '10 minutes'
        LIMIT 1`,
      [type, title, body || ''],
    )
    if (existing.length > 0) return null

    const row = (await query(
      `INSERT INTO notifications (user_id, type, title, body, link, is_read)
       VALUES (NULL, $1, $2, $3, $4, FALSE)
       RETURNING id, type, title, body, link, is_read, created_at`,
      [type, title, body || '', link],
    ))[0]

    broadcastEvent('notification_created', {
      id: `n${row.id}`,
      type: row.type,
      title: row.title,
      body: row.body,
      link: row.link,
      read: false,
    })

    return row
  } catch (err) {
    console.error('[notification] create error:', err.message)
    return null
  }
}
