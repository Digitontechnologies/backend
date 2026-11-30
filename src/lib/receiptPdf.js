import PDFDocument from 'pdfkit'
import { query } from '../config/db.js'
import { getAppSettings } from './settings.js'

const fmtMethod = (m) => {
  const map = { upi: 'UPI', cash: 'Cash', card: 'Card', bank_transfer: 'Bank Transfer', cheque: 'Cheque', online: 'Online' }
  return map[(m || '').toLowerCase()] ?? (m ? m.charAt(0).toUpperCase() + m.slice(1) : 'Cash')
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
 * Fetches confirmed payment & receipt data from PostgreSQL and builds an A4 PDF Buffer.
 * Returns `{ receiptNo, paymentId, buffer, detail }` or `null` if payment not found.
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
  const totalCourseFee = Math.max(0, Number(enrollRow?.total_fee ?? 0) - Number(enrollRow?.discount_amount ?? 0))
  const previousPaid = Number(prevRow?.prev_paid ?? 0)
  const currentPaid = Number(p.amount)
  const totalPaidTillDate = previousPaid + currentPaid
  const remaining = Math.max(0, totalCourseFee - totalPaidTillDate)
  const status = remaining === 0 ? 'Paid' : totalPaidTillDate > 0 ? 'Partially Paid' : 'Pending'
  const payDateStr = p.payment_date?.toISOString?.().slice(0, 10) ?? String(p.payment_date || '').slice(0, 10)

  const detail = {
    receiptNo,
    paymentId: `PAY-${p.payment_id}`,
    paymentDate: payDateStr,
    branchName: settings.branchName,
    studentName: p.student_name,
    studentId: p.student_no,
    studentEmail: p.student_email,
    courseName: enrollRow?.course_name ?? '—',
    batchName: enrollRow?.batch_name ?? '—',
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
    const doc = new PDFDocument({ size: 'A4', margin: 40 })
    const chunks = []
    doc.on('data', (c) => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    const W = doc.page.width - 80

    // Top green bar
    doc.rect(0, 0, doc.page.width, 8).fill('#00BF63')

    // Header
    doc.fillColor('#00BF63').font('Helvetica-Bold').fontSize(22).text('Digiton.', 40, 32, { continued: true })
    doc.fillColor('#172033').fontSize(10).text(' TECHNOLOGIES', { baseline: 'alphabetic' })
    doc.fillColor('#00A956').font('Helvetica-Bold').fontSize(12).text('OFFICIAL FEE RECEIPT', 40, 32, { width: W, align: 'right' })
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(13).text(receiptNo, 40, 48, { width: W, align: 'right' })

    doc.moveTo(40, 74).lineTo(40 + W, 74).strokeColor('#E7EAF0').lineWidth(1).stroke()

    // Two-column info cards
    const cardY = 90
    const colW = (W - 14) / 2
    doc.roundedRect(40, cardY, colW, 102, 8).fillAndStroke('#F6F8FC', '#E7EAF0')
    doc.roundedRect(40 + colW + 14, cardY, colW, 102, 8).fillAndStroke('#F6F8FC', '#E7EAF0')

    const drawCardRows = (x, title, rows) => {
      doc.fillColor('#172033').font('Helvetica-Bold').fontSize(9).text(title.toUpperCase(), x + 12, cardY + 12)
      rows.forEach(([k, v], idx) => {
        const y = cardY + 30 + idx * 17
        doc.fillColor('#667085').font('Helvetica').fontSize(9).text(k, x + 12, y)
        doc.fillColor('#172033').font('Helvetica-Bold').fontSize(9).text(String(v || '—'), x + 12, y, { width: colW - 24, align: 'right' })
      })
    }

    drawCardRows(40, 'Receipt Information', [
      ['Receipt Number', receiptNo],
      ['Payment ID', detail.paymentId],
      ['Payment Date', payDateStr],
      ['Branch', detail.branchName],
    ])
    drawCardRows(40 + colW + 14, 'Student Information', [
      ['Student Name', detail.studentName],
      ['Student ID', detail.studentId],
      ['Course', detail.courseName],
      ['Batch', detail.batchName],
    ])

    // Fee Summary
    let y = cardY + 120
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(10).text('FEE SUMMARY', 40, y)
    y += 16

    const summaryRows = [
      ['Total Course Fee', money(totalCourseFee), false],
      ['Previous Paid Amount', money(previousPaid), false],
      ['Current Payment Amount', money(currentPaid), true],
      ['Total Paid Till Date', money(totalPaidTillDate), false],
      ['Remaining Pending Balance', remaining > 0 ? money(remaining) : `${money(0)} (Cleared)`, false],
    ]

    summaryRows.forEach(([label, val, highlight]) => {
      if (highlight) {
        doc.rect(40, y, W, 26).fill('#E8F8F0')
        doc.rect(40, y, 4, 26).fill('#00BF63')
      } else {
        doc.rect(40, y, W, 24).strokeColor('#E7EAF0').lineWidth(0.5).stroke()
      }
      doc.fillColor(highlight ? '#00A956' : '#667085')
        .font(highlight ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(highlight ? 10 : 9.5)
        .text(label, 52, y + 7)
      doc.fillColor(highlight ? '#00A956' : '#172033')
        .font('Helvetica-Bold')
        .fontSize(highlight ? 11 : 9.5)
        .text(val, 40, y + 7, { width: W - 12, align: 'right' })
      y += highlight ? 26 : 24
    })

    // Payment Information
    y += 16
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(10).text('PAYMENT INFORMATION', 40, y)
    y += 16
    doc.roundedRect(40, y, W, 56, 8).strokeColor('#E7EAF0').stroke()
    doc.fillColor('#667085').font('Helvetica').fontSize(9).text(`Method: ${detail.paymentMethod}`, 52, y + 12)
    doc.text(`Transaction Ref: ${detail.transactionId}`, 52, y + 12, { width: W - 24, align: 'right' })
    doc.text(`Notes: ${detail.paymentNotes}`, 52, y + 32)
    y += 72

    // Amount in words & status
    doc.roundedRect(40, y, W, 34, 8).fillAndStroke('#F6F8FC', '#E7EAF0')
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(9).text(`Amount in Words: ${amountInWords(currentPaid)}`, 52, y + 12)
    doc.fillColor('#00A956').text(`Status: ${status}`, 40, y + 12, { width: W - 12, align: 'right' })
    y += 50

    // Terms & Conditions
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(9.5).text('TERMS & CONDITIONS', 40, y)
    y += 14
    settings.receiptTerms.forEach((clause, idx) => {
      doc.fillColor(/non[- ]?refundable/i.test(clause) ? '#172033' : '#667085')
        .font(/non[- ]?refundable/i.test(clause) ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(8.5)
        .text(`${idx + 1}. ${clause}`, 40, y, { width: W })
      y += 14
    })

    // Footer & Signature
    y += 22
    doc.moveTo(40, y).lineTo(40 + W, y).strokeColor('#E7EAF0').stroke()
    y += 14
    doc.fillColor('#667085').font('Helvetica').fontSize(8.5)
      .text('Thank you for your payment. Official computer-generated receipt from Digiton Technologies.', 40, y, { width: 300 })
    doc.moveTo(40 + W - 150, y + 18).lineTo(40 + W, y + 18).strokeColor('#667085').dash(3, { space: 2 }).stroke()
    doc.undash()
    doc.fillColor('#172033').font('Helvetica-Bold').fontSize(8.5)
      .text('Authorized Signature', 40 + W - 150, y + 23, { width: 150, align: 'center' })

    doc.end()
  })

  return { receiptNo, paymentId: detail.paymentId, buffer, detail }
}
