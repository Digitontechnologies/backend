import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import PDFDocument from 'pdfkit'
import { query } from '../config/db.js'
import { getAppSettings } from './settings.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const LOGO_PATH = path.resolve(here, '../assets/digiton-logo.png')

const fmtMethod = (m) => {
  const map = { upi: 'UPI', cash: 'Cash', card: 'Card', bank_transfer: 'Bank Transfer', cheque: 'Cheque', online: 'Online' }
  return map[(m || '').toLowerCase()] ?? (m ? m.charAt(0).toUpperCase() + m.slice(1) : 'Cash')
}
const fmtDate = (iso) => {
  if (!iso) return '—'
  const dt = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`)
  if (Number.isNaN(dt.getTime())) return String(iso)
  return dt.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
}
const money = (n) => `Rs. ${Number(n || 0).toLocaleString('en-IN')}`

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten',
  'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']
const twoDigits = (n) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : ''))
const threeDigits = (n) => (n === 0 ? '' : n < 100 ? twoDigits(n) : `${ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${twoDigits(n % 100)}` : ''}`)

function amountInWords(amount) {
  const whole = Math.floor(Math.max(0, amount))
  if (whole === 0) return 'Rupees Zero Only'
  const crore = Math.floor(whole / 10000000)
  const lakh = Math.floor((whole % 10000000) / 100000)
  const thousand = Math.floor((whole % 100000) / 1000)
  const rest = whole % 1000
  const parts = []
  if (crore) parts.push(`${twoDigits(crore)} Crore`)
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`)
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`)
  if (rest) parts.push(threeDigits(rest))
  return `Rupees ${parts.join(' ')} Only`
}

/**
 * Fetches confirmed payment & receipt data from PostgreSQL and builds an A4 PDF Buffer
 * matching the website FeeReceipt layout, branding, calculations, and footer.
 */
export async function generatePaymentReceiptPdf(paymentNumericId) {
  const payRows = await query(`
    SELECT p.id AS payment_id,
           p.student_id,
           p.payment_date,
           p.amount,
           p.method,
           p.reference_no,
           p.remarks,
           r.receipt_no,
           s.student_no,
           s.program_type,
           COALESCE(NULLIF(TRIM(s.placement_target_role), ''), NULLIF(TRIM(s.placement_role), ''), '') AS placement_role,
           s.email AS student_email,
           TRIM(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')) AS student_name
      FROM payments p
      JOIN students s ON s.id = p.student_id
      LEFT JOIN receipts r ON r.payment_id = p.id
     WHERE p.id = $1 AND p.status = 'completed' AND s.deleted_at IS NULL
     LIMIT 1
  `, [paymentNumericId])

  if (!payRows.length) return null
  const p = payRows[0]
  const receiptNo = p.receipt_no || `PAY-${p.payment_id}`

  const enrollRow = (await query(`
    SELECT e.total_fee, e.discount_amount, c.name AS course_name, b.name AS batch_name
      FROM enrollments e
      LEFT JOIN courses c ON c.id = e.course_id
      LEFT JOIN batches b ON b.id = e.batch_id
     WHERE e.student_id = $1 AND e.status IN ('active', 'completed')
     ORDER BY e.id DESC LIMIT 1
  `, [p.student_id]))[0]

  const prevRow = (await query(`
    SELECT COALESCE(SUM(amount), 0) AS prev_paid
      FROM payments
     WHERE student_id = $1 AND status = 'completed'
       AND (payment_date < $2::date OR (payment_date = $2::date AND id < $3))
  `, [p.student_id, p.payment_date, p.payment_id]))[0]

  const settings = await getAppSettings()
  const isPlacement = (p.program_type || '').toUpperCase() === 'PLACEMENT'
  const totalCourseFee = Math.max(0, Number(enrollRow?.total_fee ?? 0) - Number(enrollRow?.discount_amount ?? 0))
  const previousPaid = Number(prevRow?.prev_paid ?? 0)
  const currentPaid = Number(p.amount)
  const totalPaidTillDate = previousPaid + currentPaid
  const remaining = Math.max(0, totalCourseFee - totalPaidTillDate)
  const status = isPlacement
    ? 'Paid'
    : remaining === 0
      ? 'Paid'
      : totalPaidTillDate > 0
        ? 'Partially Paid'
        : 'Pending'
  const payDateStr = p.payment_date?.toISOString?.().slice(0, 10) ?? String(p.payment_date || '').slice(0, 10)

  const detail = {
    receiptNo,
    paymentId: `PAY-${p.payment_id}`,
    paymentDate: payDateStr,
    branchName: settings.branchName,
    programType: isPlacement ? 'PLACEMENT' : 'TRAINING',
    studentName: p.student_name,
    studentId: p.student_no,
    studentEmail: p.student_email,
    courseName: isPlacement ? (p.placement_role || 'Placement Program') : (enrollRow?.course_name ?? '—'),
    batchName: isPlacement ? 'Placement' : (enrollRow?.batch_name ?? '—'),
    totalCourseFee,
    previousPaid,
    currentPaid,
    totalPaidTillDate,
    remaining,
    paymentMethod: fmtMethod(p.method),
    transactionId: p.reference_no || '—',
    paymentNotes: p.remarks || '—',
    status,
  }

  const buffer = await new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 36 })
    const chunks = []
    doc.on('data', (c) => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    const W = doc.page.width - 72

    // Top Digiton Green bar
    doc.rect(0, 0, doc.page.width, 6).fill('#00BF63')

    // Header: Official Logo + Official Fee Receipt pill & Receipt No
    if (fs.existsSync(LOGO_PATH)) {
      doc.image(LOGO_PATH, 36, 26, { height: 34 })
    } else {
      doc.fillColor('#00BF63').font('Helvetica-Bold').fontSize(20).text('Digiton.', 36, 30)
    }

    doc.roundedRect(36 + W - 140, 24, 140, 18, 9).fill('#E8F8F0')
    doc.fillColor('#00A956').font('Helvetica-Bold').fontSize(8)
      .text('OFFICIAL FEE RECEIPT', 36 + W - 140, 29, { width: 140, align: 'center' })
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(13)
      .text(receiptNo, 36, 46, { width: W, align: 'right' })

    doc.moveTo(36, 70).lineTo(36 + W, 70).strokeColor('#E7EAF0').lineWidth(1).stroke()

    // Two-column Receipt & Student Information cards
    const cardY = 84
    const colW = (W - 14) / 2
    doc.roundedRect(36, cardY, colW, 102, 8).fillAndStroke('#F6F8FC', '#E7EAF0')
    doc.roundedRect(36 + colW + 14, cardY, colW, 102, 8).fillAndStroke('#F6F8FC', '#E7EAF0')

    const drawCardRows = (x, title, rows) => {
      doc.roundedRect(x + 12, cardY + 12, 3, 10, 1.5).fill('#00BF63')
      doc.fillColor('#172033').font('Helvetica-Bold').fontSize(9).text(title.toUpperCase(), x + 20, cardY + 13)
      rows.forEach(([k, v], idx) => {
        const y = cardY + 32 + idx * 17
        doc.fillColor('#667085').font('Helvetica').fontSize(8.5).text(k, x + 12, y)
        doc.fillColor('#172033').font('Helvetica-Bold').fontSize(8.5).text(String(v || '—'), x + 12, y, { width: colW - 24, align: 'right' })
      })
    }

    drawCardRows(36, 'Receipt Information', [
      ['Receipt Number', receiptNo],
      ['Payment ID', detail.paymentId],
      ['Payment Date', fmtDate(payDateStr)],
      ['Branch Name', detail.branchName],
    ])
    drawCardRows(36 + colW + 14, 'Student Information', isPlacement ? [
      ['Student Name', detail.studentName],
      ['Student ID', detail.studentId],
      ['Program', 'Training & Placement'],
      ['Target Role', detail.courseName],
    ] : [
      ['Student Name', detail.studentName],
      ['Student ID', detail.studentId],
      ['Course Name', detail.courseName],
      ['Batch Name', detail.batchName],
    ])

    // Fee Summary
    let y = cardY + 118
    doc.roundedRect(36, y, W, 24, 6).fillAndStroke('#F6F8FC', '#E7EAF0')
    doc.roundedRect(48, y + 7, 3, 10, 1.5).fill('#00BF63')
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(9).text(isPlacement ? 'PAYMENT SUMMARY' : 'FEE SUMMARY', 56, y + 8)
    y += 24

    const summaryRows = isPlacement
      ? [['Paid Amount', money(currentPaid), 'green']]
      : [
          ['Total Course Fee', money(totalCourseFee), 'normal'],
          ['Previous Paid Amount', money(previousPaid), 'normal'],
          ['Current Payment Amount', money(currentPaid), 'green'],
          ['Total Paid Till Date', money(totalPaidTillDate), 'normal'],
          ['Remaining Pending Balance', remaining > 0 ? money(remaining) : `${money(0)} (Cleared)`, remaining > 0 ? 'due' : 'cleared'],
        ]

    summaryRows.forEach(([label, val, mode]) => {
      const rowH = mode === 'green' ? 28 : 24
      if (mode === 'green') {
        doc.rect(36, y, W, rowH).fill('#E8F8F0')
        doc.rect(36, y, 4, rowH).fill('#00BF63')
      } else if (mode === 'due') {
        doc.rect(36, y, W, rowH).fillAndStroke('#FFF1F2', '#E7EAF0')
      } else if (mode === 'cleared') {
        doc.rect(36, y, W, rowH).fillAndStroke('#F2FBF6', '#E7EAF0')
      } else {
        doc.rect(36, y, W, rowH).strokeColor('#E7EAF0').lineWidth(0.5).stroke()
      }

      doc.fillColor(mode === 'green' ? '#00A956' : mode === 'due' || mode === 'cleared' ? '#172033' : '#667085')
        .font(mode === 'green' || mode === 'due' || mode === 'cleared' ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(mode === 'green' ? 10 : 9)
        .text(label, 48, y + (mode === 'green' ? 9 : 7))

      doc.fillColor(mode === 'green' || mode === 'cleared' ? '#00A956' : mode === 'due' ? '#E11D48' : '#172033')
        .font('Helvetica-Bold')
        .fontSize(mode === 'green' ? 11 : 9.5)
        .text(val, 36, y + (mode === 'green' ? 8 : 7), { width: W - 12, align: 'right' })
      y += rowH
    })

    // Payment Information
    y += 14
    doc.roundedRect(36, y, W, 62, 8).strokeColor('#E7EAF0').stroke()
    doc.roundedRect(48, y + 10, 3, 10, 1.5).fill('#00BF63')
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(9).text('PAYMENT INFORMATION', 56, y + 11)
    doc.fillColor('#667085').font('Helvetica').fontSize(8.5)
      .text(`Payment Method: `, 48, y + 29, { continued: true })
      .fillColor('#172033').font('Helvetica-Bold').text(detail.paymentMethod)
    doc.fillColor('#667085').font('Helvetica').fontSize(8.5)
      .text(`Transaction ID / Reference: ${detail.transactionId}`, 48, y + 29, { width: W - 24, align: 'right' })
    doc.fillColor('#667085').font('Helvetica').fontSize(8.5)
      .text(`Payment Notes: `, 48, y + 44, { continued: true })
      .fillColor('#172033').font('Helvetica-Bold').text(detail.paymentNotes)
    y += 76

    // Amount in words & Payment Status
    doc.roundedRect(36, y, W, 38, 8).fillAndStroke('#F6F8FC', '#E7EAF0')
    doc.fillColor('#667085').font('Helvetica-Bold').fontSize(7.5).text('AMOUNT RECEIVED IN WORDS', 48, y + 8)
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(9).text(amountInWords(currentPaid), 48, y + 20)
    const statusColor = status === 'Paid' ? '#00A956' : '#D97706'
    doc.fillColor('#667085').font('Helvetica-Bold').fontSize(7.5).text('PAYMENT STATUS', 36, y + 8, { width: W - 12, align: 'right' })
    doc.fillColor(statusColor).font('Helvetica-Bold').fontSize(9.5).text(status, 36, y + 20, { width: W - 12, align: 'right' })
    y += 52

    // Terms & Conditions
    const termsH = 26 + settings.receiptTerms.length * 16
    doc.roundedRect(36, y, W, termsH, 8).strokeColor('#E7EAF0').stroke()
    doc.roundedRect(48, y + 10, 3, 10, 1.5).fill('#00BF63')
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(9).text('TERMS & CONDITIONS', 56, y + 11)
    let ty = y + 26
    settings.receiptTerms.forEach((clause, idx) => {
      const isNonRef = /non[- ]?refundable/i.test(clause)
      if (isNonRef) {
        doc.rect(48, ty - 2, W - 24, 15).fill('#FFFBEB')
        doc.rect(48, ty - 2, 2.5, 15).fill('#F59E0B')
      }
      doc.fillColor(isNonRef ? '#172033' : '#667085')
        .font(isNonRef ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(8.5)
        .text(`${idx + 1}. ${clause}`, isNonRef ? 56 : 48, ty, { width: W - 28 })
      ty += 16
    })
    y += termsH + 16

    // Footer (No Authorized Signature — Computer-generated notice)
    doc.moveTo(36, y).lineTo(36 + W, y).strokeColor('#E7EAF0').stroke()
    y += 12
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(9.5).text('Thank you for your payment!', 36, y)
    y += 14
    doc.fillColor('#667085').font('Helvetica').fontSize(8.5)
      .text('This is a computer-generated receipt and does not require a physical signature.', 36, y, { width: W })

    doc.end()
  })

  return { receiptNo, paymentId: detail.paymentId, buffer, detail }
}
