import { Router } from 'express'
import { query } from '../config/db.js'
import { configProblems, env } from '../config/env.js'
import { HttpError } from '../middleware/errorHandler.js'
import { requireAuth, requireRole } from '../middleware/auth.js'
import { getAppSettings, saveAppSettings } from '../lib/settings.js'
import { ensureEmailLogsTable, sendEmail, verifySmtpConnection } from '../lib/emailService.js'

const router = Router()

// GET /api/health — is the API process alive? (does not touch the database)
router.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'institute-pro-api',
    environment: env.nodeEnv,
    database: 'postgresql',
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  })
})

// GET /api/db-test — can the API connect to Neon PostgreSQL? (requires auth)
router.get('/db-test', requireAuth, async (_req, res) => {
  const problems = configProblems()
  if (problems.length) {
    throw new HttpError(
      503,
      `Database is not configured: ${problems.join('; ')}. Fix backend/.env and restart.`,
      'DB_NOT_CONFIGURED',
    )
  }
  const rows = await query(
    'SELECT current_database() AS database, version() AS pg_version, NOW() AS server_time',
  )
  const row = rows[0]
  res.json({
    status: 'ok',
    message: 'Connected to Neon PostgreSQL successfully',
    database: row.database,
    postgresVersion: row.pg_version.split(' ').slice(0, 2).join(' '),
    serverTime: row.server_time,
  })
})

// GET /api/settings — fetch editable receipt terms & branch settings (authenticated)
router.get('/settings', requireAuth, async (_req, res) => {
  res.json(await getAppSettings())
})

// PUT /api/settings — update receipt terms & branch settings (admin only)
router.put('/settings', requireAuth, requireRole('admin'), async (req, res) => {
  const { receiptTerms, branchName } = req.body || {}
  res.json(await saveAppSettings({ receiptTerms, branchName }))
})

// GET /api/email-logs — inspect recent automated email delivery logs (admin only)
router.get('/email-logs', requireAuth, requireRole('admin'), async (_req, res) => {
  await ensureEmailLogsTable()
  const rows = await query(
    `SELECT id, event_key, email_type, recipient, subject, status, provider_id, attempts, last_error, sent_at, created_at
       FROM email_logs
      ORDER BY created_at DESC
      LIMIT 100`,
  )
  res.json(rows)
})

// GET /api/email-verify — verify cPanel SMTP connection (admin only, never exposes password)
router.get('/email-verify', requireAuth, requireRole('admin'), async (_req, res) => {
  const result = await verifySmtpConnection()
  res.status(result.ok ? 200 : 503).json(result)
})

// POST /api/email-test — send a test email via cPanel SMTP (admin only)
router.post('/email-test', requireAuth, requireRole('admin'), async (req, res) => {
  const to = String(req.body?.to || env.adminNotificationEmail || '').trim()
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    throw new HttpError(400, 'Valid recipient email address is required.', 'INVALID_EMAIL')
  }
  const result = await sendEmail({
    eventKey: `smtp_test:${Date.now()}`,
    emailType: 'smtp_test',
    to,
    subject: 'Digiton Technologies — cPanel SMTP Test Email',
    html: `<p>This is a test email from <strong>Institute Pro</strong> confirming cPanel SMTP delivery via <code>${env.smtpHost}:${env.smtpPort}</code>.</p>`,
  })
  res.status(result.ok ? 200 : 502).json(result)
})

export default router
