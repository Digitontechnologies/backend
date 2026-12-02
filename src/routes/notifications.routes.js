import { Router } from 'express'
import { query } from '../config/db.js'
import { HttpError } from '../middleware/errorHandler.js'
import { addSseClient, broadcastEvent } from '../lib/realtime.js'

const router = Router()

// GET /api/notifications/stream — real-time Server-Sent Events for admin UI
router.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  res.flushHeaders?.()
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`)
  addSseClient(res)
})

function shape(r) {
  return {
    id: `n${r.id}`,
    title: r.title,
    body: r.body ?? '',
    time: formatTime(r.created_at),
    type: r.type ?? 'system',
    read: r.is_read ?? false,
    _dbId: r.id,
  }
}

function formatTime(ts) {
  if (!ts) return ''
  const diff = Date.now() - new Date(ts).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins} min ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs} hr${hrs > 1 ? 's' : ''} ago`
  const days = Math.floor(hrs / 24)
  if (days === 1) return 'Yesterday'
  return `${days} days ago`
}

router.get('/', async (_req, res) => {
  const rows = await query(`SELECT * FROM notifications ORDER BY created_at DESC LIMIT 100`)
  res.json(rows.map(shape))
})

router.put('/:id/read', async (req, res) => {
  const dbId = (req.params.id || '').replace('n', '')
  const result = await query(`UPDATE notifications SET is_read = TRUE WHERE id = $1 RETURNING id`, [dbId])
  if (!result.length) throw new HttpError(404, 'Notification not found', 'NOT_FOUND')
  broadcastEvent('notification_read', { id: req.params.id })
  res.json({ ok: true })
})

router.put('/mark-all-read', async (_req, res) => {
  await query(`UPDATE notifications SET is_read = TRUE WHERE is_read = FALSE`)
  broadcastEvent('notification_read', { all: true })
  res.json({ ok: true })
})

router.delete('/clear-all', async (_req, res) => {
  await query(`DELETE FROM notifications`)
  broadcastEvent('notification_deleted', { all: true })
  res.json({ ok: true })
})

router.delete('/:id', async (req, res) => {
  const dbId = Number((req.params.id || '').replace(/^n/i, ''))
  if (!dbId) throw new HttpError(400, 'Invalid notification ID', 'INVALID_ID')
  const result = await query(`DELETE FROM notifications WHERE id = $1 RETURNING id`, [dbId])
  if (!result.length) throw new HttpError(404, 'Notification not found', 'NOT_FOUND')
  broadcastEvent('notification_deleted', { id: req.params.id })
  res.json({ ok: true })
})

export default router
