import { query } from '../config/db.js'
import { env } from '../config/env.js'
import { addDays, kolkataToday } from './autoInvoices.js'
import {
  adminEnquiryTemplate,
  adminStudentTemplate,
  enquiryAckTemplate,
  feeReminderTemplate,
  paymentConfirmTemplate,
  studentWelcomeTemplate,
} from './emailTemplates.js'
import { generatePaymentReceiptPdf } from './receiptPdf.js'

let logsEnsured = false
export async function ensureEmailLogsTable() {
  if (logsEnsured) return
  await query(`
    CREATE TABLE IF NOT EXISTS email_logs (
      id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      event_key   VARCHAR(160) NOT NULL UNIQUE,
      email_type  VARCHAR(60)  NOT NULL,
      recipient   VARCHAR(190) NOT NULL,
      subject     VARCHAR(255) NOT NULL,
      status      VARCHAR(30)  NOT NULL DEFAULT 'pending',
      provider_id VARCHAR(120),
      attempts    INTEGER      NOT NULL DEFAULT 0,
      last_error  TEXT,
      sent_at     TIMESTAMPTZ,
      created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
    )
  `)
  logsEnsured = true
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Sends an email via Resend REST API with deduplication (`eventKey`) and retry handling.
 * Never throws to callers when used in background triggers; logs every outcome in `email_logs`.
 */
export async function sendEmail({ eventKey, emailType, to, subject, html, attachments = [] }) {
  const recipient = (to || '').trim()
  if (!recipient || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    return { ok: false, status: 'skipped', reason: 'invalid_recipient' }
  }

  await ensureEmailLogsTable()

  // Prevent duplicate delivery for the same eventKey
  const existing = await query(
    `SELECT id, status, provider_id FROM email_logs WHERE event_key = $1 LIMIT 1`,
    [eventKey],
  )
  if (existing.length && existing[0].status === 'sent') {
    return { ok: true, status: 'duplicate_skipped', providerId: existing[0].provider_id }
  }

  if (!existing.length) {
    await query(
      `INSERT INTO email_logs (event_key, email_type, recipient, subject, status, attempts)
       VALUES ($1, $2, $3, $4, 'pending', 0)
       ON CONFLICT (event_key) DO NOTHING`,
      [eventKey, emailType, recipient, subject.slice(0, 255)],
    )
  }

  if (!env.resendApiKey) {
    await query(
      `UPDATE email_logs SET status = 'skipped', last_error = 'RESEND_API_KEY not configured' WHERE event_key = $1`,
      [eventKey],
    )
    return { ok: false, status: 'skipped', reason: 'RESEND_API_KEY missing' }
  }

  const maxAttempts = 3
  let lastError = ''
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const payload = {
        from: env.emailFrom,
        to: [recipient],
        subject,
        html,
      }
      if (attachments.length > 0) payload.attachments = attachments

      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      })

      const body = await res.json().catch(() => ({}))
      if (res.ok && body.id) {
        await query(
          `UPDATE email_logs
              SET status = 'sent', provider_id = $1, attempts = $2, last_error = NULL, sent_at = NOW()
            WHERE event_key = $3`,
          [body.id, attempt, eventKey],
        )
        return { ok: true, status: 'sent', providerId: body.id, attempts: attempt }
      }

      lastError = body.message || body.error || `Resend HTTP ${res.status}`
      // Do not retry 4xx client errors except 429 rate limit
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        await query(
          `UPDATE email_logs SET status = 'failed', attempts = $1, last_error = $2 WHERE event_key = $3`,
          [attempt, lastError, eventKey],
        )
        return { ok: false, status: 'failed', error: lastError }
      }
    } catch (err) {
      lastError = err.message || 'Network error'
    }

    if (attempt < maxAttempts) await sleep(attempt * 800)
  }

  await query(
    `UPDATE email_logs SET status = 'failed', attempts = $1, last_error = $2 WHERE event_key = $3`,
    [maxAttempts, lastError, eventKey],
  )
  return { ok: false, status: 'failed', error: lastError }
}

// ── High-level triggers (fire-and-forget safe) ───────────────────────────────

export function triggerEnquiryEmails({ enquiryId, name, phone, email, course, purpose, source }) {
  if (email) {
    const ack = enquiryAckTemplate({ name, enquiryId, course, purpose })
    void sendEmail({
      eventKey: `enquiry_ack:${enquiryId}`,
      emailType: 'enquiry_ack',
      to: email,
      ...ack,
    }).catch((e) => console.error('[email] enquiry_ack:', e.message))
  }

  const adminTpl = adminEnquiryTemplate({ enquiryId, name, phone, email, course, purpose, source })
  void sendEmail({
    eventKey: `admin_enquiry:${enquiryId}`,
    emailType: 'admin_enquiry',
    to: env.adminNotificationEmail,
    ...adminTpl,
  }).catch((e) => console.error('[email] admin_enquiry:', e.message))
}

export function triggerStudentRegistrationEmails({
  studentId, name, phone, email, course, batch, admissionDate, totalFee, paid, pending, initialPaymentId,
}) {
  if (email) {
    const welcome = studentWelcomeTemplate({ name, studentId, course, batch, admissionDate, totalFee, paid, pending })
    void sendEmail({
      eventKey: `student_welcome:${studentId}`,
      emailType: 'student_welcome',
      to: email,
      ...welcome,
    }).catch((e) => console.error('[email] student_welcome:', e.message))
  }

  const adminTpl = adminStudentTemplate({ studentId, name, phone, email, course, batch, totalFee, paid, pending })
  void sendEmail({
    eventKey: `admin_student:${studentId}`,
    emailType: 'admin_student',
    to: env.adminNotificationEmail,
    ...adminTpl,
  }).catch((e) => console.error('[email] admin_student:', e.message))

  if (initialPaymentId && Number(paid || 0) > 0) {
    triggerPaymentReceiptEmail(initialPaymentId)
  }
}

export function triggerPaymentReceiptEmail(paymentNumericId) {
  if (!paymentNumericId) return
  void (async () => {
    try {
      const pdf = await generatePaymentReceiptPdf(paymentNumericId)
      if (!pdf || !pdf.detail.studentEmail) return

      const d = pdf.detail
      const tpl = paymentConfirmTemplate({
        name: d.studentName,
        studentId: d.studentId,
        receiptNo: d.receiptNo,
        paymentId: d.paymentId,
        paymentDate: d.paymentDate,
        amountPaid: d.currentPaid,
        paymentMethod: d.paymentMethod,
        totalPaid: d.totalPaidTillDate,
        remainingBalance: d.remaining,
        status: d.status,
      })

      await sendEmail({
        eventKey: `payment_confirm:${d.paymentId}`,
        emailType: 'payment_confirm',
        to: d.studentEmail,
        subject: tpl.subject,
        html: tpl.html,
        attachments: [
          {
            filename: `${d.receiptNo}.pdf`,
            content: pdf.buffer.toString('base64'),
          },
        ],
      })
    } catch (err) {
      console.error('[email] payment_confirm:', err.message)
    }
  })()
}

/**
 * Sends automated fee due-date reminders for active enrollments due within 3 days
 * (or already overdue) with pending balance > 0. Deduplicated once per day per fee account.
 */
export async function runFeeReminderJob() {
  const today = kolkataToday()
  const reminderCutoff = addDays(today, 3)

  const dueRows = await query(`
    SELECT e.id AS enrollment_id,
           s.student_no,
           s.email,
           TRIM(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')) AS student_name,
           c.name AS course_name,
           GREATEST(0, e.total_fee - e.discount_amount) AS net_fee,
           COALESCE(SUM(i.amount_paid), 0) AS total_paid,
           MIN(CASE WHEN i.status IN ('pending', 'partial', 'overdue') THEN i.due_date END) AS next_due
      FROM enrollments e
      JOIN students s ON s.id = e.student_id AND s.deleted_at IS NULL
      LEFT JOIN courses c ON c.id = e.course_id
      LEFT JOIN student_fee_installments i ON i.enrollment_id = e.id
     WHERE e.status = 'active'
       AND s.email IS NOT NULL
     GROUP BY e.id, s.student_no, s.email, s.first_name, s.last_name, c.name, e.total_fee, e.discount_amount
    HAVING GREATEST(0, e.total_fee - e.discount_amount) - COALESCE(SUM(i.amount_paid), 0) > 0
       AND MIN(CASE WHEN i.status IN ('pending', 'partial', 'overdue') THEN i.due_date END) <= $1::date
  `, [reminderCutoff])

  let sent = 0
  for (const row of dueRows) {
    const netFee = Number(row.net_fee || 0)
    const paidAmount = Number(row.total_paid || 0)
    const pendingAmount = Math.max(0, netFee - paidAmount)
    if (pendingAmount <= 0) continue

    const dueDate = row.next_due?.toISOString?.().slice(0, 10) ?? String(row.next_due).slice(0, 10)
    const tpl = feeReminderTemplate({
      name: row.student_name,
      studentId: row.student_no,
      course: row.course_name,
      dueDate,
      pendingAmount,
      totalFee: netFee,
      paidAmount,
    })

    const res = await sendEmail({
      eventKey: `fee_reminder:FEE-${row.enrollment_id}:${today}`,
      emailType: 'fee_reminder',
      to: row.email,
      ...tpl,
    })
    if (res.ok && res.status === 'sent') sent++
  }

  return { ok: true, checked: dueRows.length, sent, date: today }
}
