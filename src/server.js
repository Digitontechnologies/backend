import { app } from './app.js'
import { pool } from './config/db.js'
import { configProblems, describeDb, describeSmtp, env } from './config/env.js'
import { runAutoInvoiceJob } from './lib/autoInvoices.js'
import { runFeeReminderJob, verifySmtpConnection } from './lib/emailService.js'

const problems = configProblems()
if (problems.length) {
  console.error('Configuration problems detected:')
  problems.forEach((p) => console.error(`  - ${p}`))
  process.exit(1)
}

let autoInvoiceTimer = null

const server = app.listen(env.port, async () => {
  console.log(`Institute Pro API running at http://localhost:${env.port}`)
  console.log(`  Database: ${describeDb()}`)
  console.log(`  SMTP: ${describeSmtp()}`)

  verifySmtpConnection()
    .then((r) => {
      if (r.ok) console.log(`  SMTP connection (${r.host}:${r.port}): OK`)
      else console.warn(`  SMTP connection (${r.host}:${r.port}): ${r.error}`)
    })
    .catch((err) => console.warn(`  SMTP connection: ${err.message}`))

  try {
    await pool.query('SELECT 1')
    console.log('  PostgreSQL (Neon) connection: OK')

    // Run automatic due-date invoice generation & fee reminders immediately and every 15 minutes (Asia/Kolkata)
    const initialRun = await runAutoInvoiceJob()
    console.log(`  Auto-invoice job (${initialRun.date} Asia/Kolkata): ${initialRun.created} generated`)
    runFeeReminderJob()
      .then((r) => console.log(`  Fee reminder job (${r.date} Asia/Kolkata): ${r.sent}/${r.checked} sent`))
      .catch((err) => console.error('  Fee reminder job error:', err.message))

    autoInvoiceTimer = setInterval(() => {
      runAutoInvoiceJob()
        .then((r) => { if (r.created > 0) console.log(`[auto-invoice] ${r.date} Asia/Kolkata: ${r.created} generated`) })
        .catch((err) => console.error('[auto-invoice] error:', err.message))
      runFeeReminderJob()
        .then((r) => { if (r.sent > 0) console.log(`[fee-reminder] ${r.date} Asia/Kolkata: ${r.sent} sent`) })
        .catch((err) => console.error('[fee-reminder] error:', err.message))
    }, 15 * 60 * 1000)
  } catch (err) {
    console.error(`  PostgreSQL connection: FAILED — ${err.message}`)
  }
})

server.on('error', (err) => {
  console.error(
    err.code === 'EADDRINUSE'
      ? `Port ${env.port} is already in use. Change PORT in backend/.env.`
      : err,
  )
  process.exit(1)
})

async function shutdown(signal) {
  console.log(`\n${signal} received, shutting down gracefully...`)
  if (autoInvoiceTimer) clearInterval(autoInvoiceTimer)
  server.close(async () => {
    await pool.end().catch(() => {})
    process.exit(0)
  })
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))