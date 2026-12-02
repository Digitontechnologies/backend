import nodemailer from 'nodemailer'
import { query } from '../config/db.js'
import { env } from '../config/env.js'
import { addDays, kolkataToday } from './autoInvoices.js'
import {
  adminEnquiryTemplate,
  adminInterviewTemplate,
  adminStudentTemplate,
  candidateInterviewConfirmTemplate,
  enquiryAckTemplate,
  feeReminderTemplate,
  interviewCancelTemplate,
  interviewReassignTemplate,
  interviewReminderTemplate,
  paymentConfirmTemplate,
  studentWelcomeTemplate,
} from './emailTemplates.js'
import { generatePaymentReceiptPdf } from './receiptPdf.js'
import { generateDailyInterviewsExcel, generateDailyInterviewsPng } from './interviewExports.js'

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

let smtpTransporter = null

function getSmtpTransporter() {
  if (!env.smtpHost || !env.smtpUser || !env.smtpPass) return null
  if (smtpTransporter) return smtpTransporter
  smtpTransporter = nodemailer.createTransport({
    host: env.smtpHost,
    port: env.smtpPort,
    secure: env.smtpSecure,
    auth: {
      user: env.smtpUser,
      pass: env.smtpPass,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  })
  return smtpTransporter
}

/** Verifies cPanel SMTP connectivity without exposing credentials. */
export async function verifySmtpConnection() {
  const baseInfo = {
    host: env.smtpHost,
    port: env.smtpPort,
    secure: env.smtpSecure,
    user: env.smtpUser,
    from: env.emailFrom,
  }
  if (!env.smtpHost || !env.smtpUser || !env.smtpPass) {
    return {
      ok: false,
      configured: false,
      ...baseInfo,
      error: 'SMTP credentials not configured (SMTP_PASS missing)',
    }
  }
  try {
    const tx = getSmtpTransporter()
    await tx.verify()
    return { ok: true, configured: true, ...baseInfo }
  } catch (err) {
    smtpTransporter = null
    return {
      ok: false,
      configured: true,
      ...baseInfo,
      error: err.message || 'SMTP verification failed',
    }
  }
}

/**
 * Sends an email via cPanel SMTP (Nodemailer) with deduplication (`eventKey`) and retry handling.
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

  const tx = getSmtpTransporter()
  if (!tx) {
    await query(
      `UPDATE email_logs SET status = 'skipped', last_error = 'SMTP credentials not configured' WHERE event_key = $1`,
      [eventKey],
    )
    return { ok: false, status: 'skipped', reason: 'SMTP credentials missing' }
  }

  const formattedAttachments = attachments.map((a) => ({
    filename: a.filename,
    content: Buffer.isBuffer(a.content) ? a.content : Buffer.from(String(a.content || ''), 'base64'),
  }))

  const maxAttempts = 3
  let lastError = ''
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const info = await tx.sendMail({
        from: env.emailFrom,
        to: recipient,
        subject,
        html,
        ...(formattedAttachments.length > 0 ? { attachments: formattedAttachments } : {}),
      })

      const providerId = info?.messageId || `smtp-${Date.now()}`
      await query(
        `UPDATE email_logs
            SET status = 'sent', provider_id = $1, attempts = $2, last_error = NULL, sent_at = NOW()
          WHERE event_key = $3`,
        [providerId.slice(0, 120), attempt, eventKey],
      )
      return { ok: true, status: 'sent', providerId, attempts: attempt }
    } catch (err) {
      lastError = err.message || 'SMTP send error'
      if (err.code === 'EAUTH') {
        smtpTransporter = null
        await query(
          `UPDATE email_logs SET status = 'failed', attempts = $1, last_error = $2 WHERE event_key = $3`,
          [attempt, lastError, eventKey],
        )
        return { ok: false, status: 'failed', error: lastError }
      }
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

export async function triggerInterviewScheduledEmail({
  interviewId, date, time, name, phone, candidateEmail, companyName, domain, round, hrName, hrPhone, hrEmail,
  trainerName, trainerEmail, trainerPhone, dailyCount, dayRows = [],
}) {
  const tpl = adminInterviewTemplate({
    interviewId, date, time, name, phone, companyName, domain, round, hrName, hrPhone, hrEmail, trainerName, dailyCount,
  })
  const attachments = []
  try {
    if (dayRows.length > 0) {
      attachments.push(generateDailyInterviewsExcel(date, dayRows))
      attachments.push(generateDailyInterviewsPng(date, dayRows))
    }
  } catch (err) {
    console.error('[interviewExports] attachment generation failed:', err.message)
  }

  const recipient = (process.env.INTERVIEW_REPORT_EMAIL || 'digitontechnologies@gmail.com').trim()
  void sendEmail({
    eventKey: `admin_interview:${interviewId}`,
    emailType: 'admin_interview',
    to: recipient,
    ...tpl,
    attachments,
  }).catch((e) => console.error('[email] admin_interview:', e.message))

  if (candidateEmail) {
    const candTpl = candidateInterviewConfirmTemplate({
      interviewId, candidateName: name, trainerName, trainerEmail, trainerPhone, date, time, companyName, domain, round,
    })
    void sendEmail({
      eventKey: `candidate_interview_confirm:${interviewId}`,
      emailType: 'candidate_interview_confirm',
      to: candidateEmail,
      ...candTpl,
    }).catch((e) => console.error('[email] candidate_interview_confirm:', e.message))
  }

  if (trainerEmail) {
    void sendEmail({
      eventKey: `trainer_interview:${interviewId}`,
      emailType: 'trainer_interview',
      to: trainerEmail,
      ...tpl,
    }).catch((e) => console.error('[email] trainer_interview:', e.message))
  }
}

export function triggerInterviewReassignEmails({
  interviewId, candidateName, candidateEmail, oldTrainerName, oldTrainerEmail, newTrainerName, newTrainerEmail,
  date, time, companyName, domain, round, versionKey = Date.now(),
}) {
  const tpl = interviewReassignTemplate({
    interviewId, candidateName, oldTrainerName, newTrainerName, date, time, companyName, domain, round,
  })
  const recipients = [
    ['candidate', candidateEmail],
    ['new_trainer', newTrainerEmail],
    ['old_trainer', oldTrainerEmail],
  ].filter(([, addr]) => Boolean(addr))
  for (const [roleTag, addr] of recipients) {
    void sendEmail({
      eventKey: `interview_reassign:${interviewId}:${roleTag}:${versionKey}`,
      emailType: 'interview_reassign',
      to: addr,
      ...tpl,
    }).catch((e) => console.error(`[email] interview_reassign(${roleTag}):`, e.message))
  }
}

export function triggerInterviewCancelEmails({
  interviewId, candidateName, candidateEmail, trainerName, trainerEmail, date, time, companyName, domain, round,
}) {
  const tpl = interviewCancelTemplate({
    interviewId, candidateName, trainerName, date, time, companyName, domain, round,
  })
  for (const [roleTag, addr] of [['candidate', candidateEmail], ['trainer', trainerEmail]]) {
    if (!addr) continue
    void sendEmail({
      eventKey: `interview_cancel:${interviewId}:${roleTag}`,
      emailType: 'interview_cancel',
      to: addr,
      ...tpl,
    }).catch((e) => console.error(`[email] interview_cancel(${roleTag}):`, e.message))
  }
}

export async function runInterview24hReminders() {
  const today = kolkataToday()
  const tomorrow = addDays(today, 1)
  const rows = await query(`
    SELECT pi.id, pi.interview_date, pi.interview_time, pi.candidate_name, pi.company_name,
           pi.domain, pi.round, s.email AS candidate_email,
           TRIM(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS trainer_name,
           st.email AS trainer_email
      FROM placement_interviews pi
      LEFT JOIN students s ON s.id = pi.student_id
      LEFT JOIN staff st ON st.id = pi.trainer_id
     WHERE pi.interview_date IN ($1::date, $2::date)
       AND COALESCE(pi.booking_status, 'Booked') IN ('Booked', 'Rescheduled')
  `, [today, tomorrow])

  let sent = 0
  for (const r of rows) {
    const interviewId = `INT-${r.id}`
    const dateStr = r.interview_date?.toISOString?.().slice(0, 10) ?? String(r.interview_date || '').slice(0, 10)
    const tpl = interviewReminderTemplate({
      interviewId,
      candidateName: r.candidate_name,
      trainerName: r.trainer_name || 'Assigned Trainer',
      date: dateStr,
      time: r.interview_time,
      companyName: r.company_name,
      domain: r.domain,
      round: r.round,
    })
    for (const [tag, addr] of [['candidate', r.candidate_email], ['trainer', r.trainer_email]]) {
      if (!addr) continue
      const res = await sendEmail({
        eventKey: `interview_24h_reminder:${interviewId}:${dateStr}:${tag}`,
        emailType: 'interview_24h_reminder',
        to: addr,
        ...tpl,
      })
      if (res.ok && res.status === 'sent') sent++
    }
  }
  return { checked: rows.length, sent }
}

export function triggerStudentRegistrationEmails({
  studentId, name, phone, email, purpose = 'TRAINING', course, batch, admissionDate, totalFee, paid, pending, initialPaymentId,
}) {
  void (async () => {
    const attachments = []
    if (initialPaymentId && Number(paid || 0) > 0) {
      try {
        const pdf = await generatePaymentReceiptPdf(initialPaymentId)
        if (pdf?.buffer) {
          attachments.push({
            filename: `${pdf.receiptNo}.pdf`,
            content: pdf.buffer,
          })
        }
      } catch (err) {
        console.error('[email] student_welcome receipt pdf:', err.message)
      }
    }

    if (email) {
      const welcome = studentWelcomeTemplate({ name, studentId, purpose, course, batch, admissionDate, totalFee, paid, pending })
      await sendEmail({
        eventKey: `student_welcome:${studentId}`,
        emailType: 'student_welcome',
        to: email,
        ...welcome,
        attachments,
      }).catch((e) => console.error('[email] student_welcome:', e.message))
    }

    const adminTpl = adminStudentTemplate({ studentId, name, phone, email, course, batch, totalFee, paid, pending })
    await sendEmail({
      eventKey: `admin_student:${studentId}`,
      emailType: 'admin_student',
      to: env.adminNotificationEmail,
      ...adminTpl,
    }).catch((e) => console.error('[email] admin_student:', e.message))
  })()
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
        programType: d.programType,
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
