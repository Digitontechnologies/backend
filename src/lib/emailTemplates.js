const LOGO_URL = (process.env.LOGO_URL || 'https://student-frontend-rouge.vercel.app/digiton-logo.png').trim()

const money = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`
const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')

function wrapLayout({ title, badge, bodyHtml }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F6F8FC;font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#172033;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#F6F8FC;padding:28px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#FFFFFF;border:1px solid #E7EAF0;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="height:5px;background-color:#00BF63;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:22px 28px 18px 28px;border-bottom:1px solid #E7EAF0;">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
                <tr>
                  <td>
                    <img src="${esc(LOGO_URL)}" alt="Digiton Technologies" height="38" style="display:block;height:38px;width:auto;border:0;" />
                  </td>
                  <td align="right">
                    <span style="display:inline-block;background-color:#E8F8F0;color:#00A956;font-size:11px;font-weight:700;padding:5px 12px;border-radius:999px;text-transform:uppercase;letter-spacing:0.6px;">
                      ${esc(badge)}
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:26px 28px;">
              ${bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 28px;background-color:#F6F8FC;border-top:1px solid #E7EAF0;font-size:12px;color:#667085;line-height:1.6;">
              <strong style="color:#172033;font-size:13px;">Digiton Technologies</strong><br />
              Email: <a href="mailto:admin@digitontechnologies.com" style="color:#00A956;text-decoration:none;">admin@digitontechnologies.com</a><br />
              Phone: <a href="tel:04442035371" style="color:#172033;text-decoration:none;">044 42035371</a><br />
              Website: <a href="https://digitontechnologies.com" style="color:#00A956;text-decoration:none;">digitontechnologies.com</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`
}

function detailRows(rows) {
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:16px 0;border:1px solid #E7EAF0;border-radius:12px;overflow:hidden;border-collapse:separate;">
    ${rows
      .map(
        ([k, v], i) => `<tr>
      <td style="padding:10px 14px;font-size:13px;color:#667085;background-color:#F6F8FC;${i > 0 ? 'border-top:1px solid #E7EAF0;' : ''}width:42%;">${esc(k)}</td>
      <td style="padding:10px 14px;font-size:13px;font-weight:600;color:#172033;background-color:#FFFFFF;${i > 0 ? 'border-top:1px solid #E7EAF0;' : ''}text-align:right;">${esc(v)}</td>
    </tr>`,
      )
      .join('')}
  </table>`
}

export function studentWelcomeTemplate({ name, studentId, purpose = 'TRAINING', course, batch, admissionDate, totalFee, paid, pending }) {
  const isPlacement = String(purpose || '').toUpperCase() === 'PLACEMENT'
  const subject = `Welcome to Digiton Technologies — Admission Confirmed (${studentId})`
  const rows = isPlacement
    ? [
        ['Student ID', studentId],
        ['Program', 'Training & Placement'],
        ['Target Job Role', course || '—'],
        ['Admission Date', admissionDate || '—'],
        ['Paid Amount', money(paid)],
      ]
    : [
        ['Student ID', studentId],
        ['Course', course || '—'],
        ['Batch', batch || '—'],
        ['Admission Date', admissionDate || '—'],
        ['Total Course Fee', money(totalFee)],
        ['Amount Paid', money(paid)],
        ['Pending Balance', money(pending)],
      ]
  const html = wrapLayout({
    title: subject,
    badge: 'Welcome',
    bodyHtml: `
      <h1 style="margin:0 0 10px 0;font-size:20px;color:#172033;">Welcome, ${esc(name)}!</h1>
      <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#667085;">
        Your student registration at <strong style="color:#172033;">Digiton Technologies</strong> has been confirmed. Below are your enrollment details:
      </p>
      ${detailRows(rows)}
      <p style="margin:14px 0 0 0;font-size:13px;line-height:1.6;color:#667085;">
        If you have any questions about your batch schedule or fees, please reply to <strong style="color:#172033;">admin@digitontechnologies.com</strong>.
      </p>
    `,
  })
  return { subject, html }
}

const formatPurposeLabel = (purpose) =>
  String(purpose || '').trim().toUpperCase() === 'PLACEMENT' ? 'Training & Placement' : (purpose || 'Training')

export function enquiryAckTemplate({ name, enquiryId, course, purpose }) {
  const subject = `Enquiry Received (${enquiryId}) — Digiton Technologies`
  const html = wrapLayout({
    title: subject,
    badge: 'Enquiry Received',
    bodyHtml: `
      <h1 style="margin:0 0 10px 0;font-size:20px;color:#172033;">Thank you, ${esc(name)}!</h1>
      <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#667085;">
        We have received your registration enquiry at <strong style="color:#172033;">Digiton Technologies</strong>. Our admissions team will review your details and contact you shortly.
      </p>
      ${detailRows([
        ['Enquiry Reference ID', enquiryId],
        ['Course / Area of Interest', course || '—'],
        ['Purpose', formatPurposeLabel(purpose)],
        ['Status', 'New'],
      ])}
      <p style="margin:14px 0 0 0;font-size:13px;line-height:1.6;color:#667085;">
        Please keep your reference ID <strong style="color:#00A956;">${esc(enquiryId)}</strong> handy for future communication.
      </p>
    `,
  })
  return { subject, html }
}

export function adminEnquiryTemplate({ enquiryId, name, phone, email, course, purpose, source }) {
  const subject = `[Admin] New Enquiry ${enquiryId} — ${name}`
  const html = wrapLayout({
    title: subject,
    badge: 'New Enquiry',
    bodyHtml: `
      <h1 style="margin:0 0 10px 0;font-size:19px;color:#172033;">New Student Enquiry Submitted</h1>
      <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#667085;">
        A prospective student submitted a new enquiry. Log in to the Admin Portal to review or approve &amp; admit.
      </p>
      ${detailRows([
        ['Enquiry ID', enquiryId],
        ['Name', name],
        ['Mobile', phone],
        ['Email', email || '—'],
        ['Course Interest', course || '—'],
        ['Purpose', formatPurposeLabel(purpose)],
        ['Source', source || 'Website'],
      ])}
    `,
  })
  return { subject, html }
}

export function adminStudentTemplate({ studentId, name, phone, email, course, batch, totalFee, paid, pending }) {
  const subject = `[Admin] New Student Registered ${studentId} — ${name}`
  const html = wrapLayout({
    title: subject,
    badge: 'New Admission',
    bodyHtml: `
      <h1 style="margin:0 0 10px 0;font-size:19px;color:#172033;">New Student Registered</h1>
      <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#667085;">
        A new student admission has been recorded in the system.
      </p>
      ${detailRows([
        ['Student ID', studentId],
        ['Name', name],
        ['Mobile', phone],
        ['Email', email || '—'],
        ['Course', course || '—'],
        ['Batch', batch || '—'],
        ['Total Fee', money(totalFee)],
        ['Initial Paid', money(paid)],
        ['Pending Balance', money(pending)],
      ])}
    `,
  })
  return { subject, html }
}

export function feeReminderTemplate({ name, studentId, course, dueDate, pendingAmount, totalFee, paidAmount }) {
  const subject = `Fee Payment Reminder (${studentId}) — Due ${dueDate}`
  const html = wrapLayout({
    title: subject,
    badge: 'Fee Reminder',
    bodyHtml: `
      <h1 style="margin:0 0 10px 0;font-size:20px;color:#172033;">Fee Due Date Reminder</h1>
      <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#667085;">
        Dear <strong style="color:#172033;">${esc(name)}</strong>, this is a friendly reminder regarding your upcoming/pending course fee balance at Digiton Technologies.
      </p>
      <div style="margin:14px 0;padding:14px 16px;background-color:#E8F8F0;border-left:4px solid #00BF63;border-radius:8px;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#00A956;">Pending Amount Due</div>
        <div style="font-size:22px;font-weight:800;color:#172033;margin-top:2px;">${money(pendingAmount)}</div>
      </div>
      ${detailRows([
        ['Student ID', studentId],
        ['Course', course || '—'],
        ['Due Date', dueDate],
        ['Total Course Fee', money(totalFee)],
        ['Paid So Far', money(paidAmount)],
        ['Remaining Balance', money(pendingAmount)],
      ])}
      <p style="margin:14px 0 0 0;font-size:13px;line-height:1.6;color:#667085;">
        Please clear your pending fee by the due date. If you have already paid, kindly disregard this message.
      </p>
    `,
  })
  return { subject, html }
}

export function paymentConfirmTemplate({
  name, studentId, programType = 'TRAINING', receiptNo, paymentId, paymentDate, amountPaid, paymentMethod, totalPaid, remainingBalance, status,
}) {
  const isPlacement = String(programType || '').toUpperCase() === 'PLACEMENT'
  const subject = `Payment Confirmation & Receipt (${receiptNo}) — Digiton Technologies`
  const rows = isPlacement
    ? [
        ['Receipt Number', receiptNo],
        ['Payment ID', paymentId],
        ['Student ID', studentId],
        ['Program', 'Training & Placement'],
        ['Payment Date', paymentDate],
        ['Payment Method', paymentMethod],
        ['Payment Status', status],
      ]
    : [
        ['Receipt Number', receiptNo],
        ['Payment ID', paymentId],
        ['Student ID', studentId],
        ['Payment Date', paymentDate],
        ['Payment Method', paymentMethod],
        ['Total Paid Till Date', money(totalPaid)],
        ['Remaining Balance', money(remainingBalance)],
        ['Payment Status', status],
      ]
  const html = wrapLayout({
    title: subject,
    badge: 'Payment Confirmed',
    bodyHtml: `
      <h1 style="margin:0 0 10px 0;font-size:20px;color:#172033;">Payment Received</h1>
      <p style="margin:0 0 14px 0;font-size:14px;line-height:1.6;color:#667085;">
        Dear <strong style="color:#172033;">${esc(name)}</strong>, thank you! Your fee payment has been confirmed. Your official PDF receipt (<strong style="color:#00A956;">${esc(receiptNo)}</strong>) is attached to this email.
      </p>
      <div style="margin:14px 0;padding:14px 16px;background-color:#E8F8F0;border-left:4px solid #00BF63;border-radius:8px;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#00A956;">Amount Paid</div>
        <div style="font-size:22px;font-weight:800;color:#172033;margin-top:2px;">${money(amountPaid)}</div>
      </div>
      ${detailRows(rows)}
      <p style="margin:14px 0 0 0;font-size:12px;line-height:1.6;color:#667085;">
        <em>Note: Fees once paid are strictly non-refundable. Please retain the attached PDF receipt for future reference.</em>
      </p>
    `,
  })
  return { subject, html }
}

export function adminInterviewTemplate({
  interviewId,
  date,
  time,
  name,
  phone,
  companyName,
  domain,
  round,
  hrName,
  hrPhone,
  hrEmail,
  trainerName,
  dailyCount,
}) {
  const subject = `Interview Scheduled (${date} · Total Today: ${dailyCount}) – ${name} (${companyName})`
  const html = wrapLayout({
    title: subject,
    badge: 'Interview Schedule',
    bodyHtml: `
      <h2 style="margin:0 0 10px 0;font-size:20px;color:#172033;">New Interview Scheduled</h2>
      <div style="margin:14px 0;padding:14px 16px;background-color:#E8F8F0;border-left:4px solid #00BF63;border-radius:8px;">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#00A956;">Interviews Scheduled on ${esc(date)}</div>
        <div style="font-size:22px;font-weight:800;color:#172033;margin-top:2px;">${Number(dailyCount || 1)} Interview${Number(dailyCount) === 1 ? '' : 's'}</div>
      </div>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin-top:12px;">
        ${[
          ['Interview ID', interviewId],
          ['Candidate Name', name],
          ['Candidate Mobile', phone],
          ['Assigned Trainer', trainerName],
          ['Date', date],
          ['Time Slot', time],
          ['Company Name', companyName],
          ['Domain', domain],
          ['Round', round],
          ['HR Name', hrName],
          ['HR Mobile', hrPhone],
          ['HR Email', hrEmail],
        ].map(([k, v]) => `
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #EEF1F6;font-size:13px;color:#667085;width:42%;">${esc(k)}</td>
            <td style="padding:8px 0;border-bottom:1px solid #EEF1F6;font-size:13px;color:#172033;font-weight:600;text-align:right;">${esc(v || '—')}</td>
          </tr>
        `).join('')}
      </table>
    `,
  })
  return { subject, html }
}

export function candidateInterviewConfirmTemplate({
  interviewId, candidateName, trainerName, trainerEmail, trainerPhone, date, time, companyName, domain, round,
}) {
  const subject = `Interview Slot Confirmed (${date} · ${time}) – Digiton Technologies`
  const html = wrapLayout({
    title: subject,
    badge: 'Slot Confirmed',
    bodyHtml: `
      <h2 style="margin:0 0 10px 0;font-size:20px;color:#172033;">Hi ${esc(candidateName)}, your interview slot is confirmed!</h2>
      <p style="margin:0 0 14px 0;font-size:14px;color:#667085;line-height:1.6;">
        Your interview slot has been scheduled with your assigned trainer. Please be available 10 minutes prior to the slot.
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
        ${[
          ['Booking Reference', interviewId],
          ['Assigned Trainer', trainerName],
          ['Trainer Contact', [trainerPhone, trainerEmail].filter(Boolean).join(' · ')],
          ['Interview Date', date],
          ['Time Slot', time],
          ['Company Name', companyName],
          ['Domain', domain],
          ['Round', round],
        ].map(([k, v]) => `
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #EEF1F6;font-size:13px;color:#667085;width:42%;">${esc(k)}</td>
            <td style="padding:8px 0;border-bottom:1px solid #EEF1F6;font-size:13px;color:#172033;font-weight:600;text-align:right;">${esc(v || '—')}</td>
          </tr>
        `).join('')}
      </table>
    `,
  })
  return { subject, html }
}

export function interviewReassignTemplate({
  interviewId, candidateName, oldTrainerName, newTrainerName, date, time, companyName, domain, round,
}) {
  const subject = `Interview Trainer Reassigned (${date} · ${time}) – ${candidateName}`
  const html = wrapLayout({
    title: subject,
    badge: 'Schedule Updated',
    bodyHtml: `
      <h2 style="margin:0 0 10px 0;font-size:20px;color:#172033;">Interview Trainer Reassigned</h2>
      <p style="margin:0 0 14px 0;font-size:14px;color:#667085;line-height:1.6;">
        The trainer assignment for interview <strong>${esc(interviewId)}</strong> has been updated.
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
        ${[
          ['Candidate', candidateName],
          ['Previous Trainer', oldTrainerName],
          ['New Assigned Trainer', newTrainerName],
          ['Interview Date', date],
          ['Time Slot', time],
          ['Company Name', companyName],
          ['Domain', domain],
          ['Round', round],
        ].map(([k, v]) => `
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #EEF1F6;font-size:13px;color:#667085;width:42%;">${esc(k)}</td>
            <td style="padding:8px 0;border-bottom:1px solid #EEF1F6;font-size:13px;color:#172033;font-weight:600;text-align:right;">${esc(v || '—')}</td>
          </tr>
        `).join('')}
      </table>
    `,
  })
  return { subject, html }
}

export function interviewCancelTemplate({
  interviewId, candidateName, trainerName, date, time, companyName, domain, round,
}) {
  const subject = `Interview Cancelled (${date} · ${time}) – ${candidateName}`
  const html = wrapLayout({
    title: subject,
    badge: 'Cancelled',
    bodyHtml: `
      <h2 style="margin:0 0 10px 0;font-size:20px;color:#172033;">Interview Booking Cancelled</h2>
      <p style="margin:0 0 14px 0;font-size:14px;color:#667085;line-height:1.6;">
        Interview <strong>${esc(interviewId)}</strong> has been cancelled and the slot capacity has been released.
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
        ${[
          ['Candidate', candidateName],
          ['Assigned Trainer', trainerName],
          ['Interview Date', date],
          ['Time Slot', time],
          ['Company Name', companyName],
          ['Domain', domain],
          ['Round', round],
        ].map(([k, v]) => `
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #EEF1F6;font-size:13px;color:#667085;width:42%;">${esc(k)}</td>
            <td style="padding:8px 0;border-bottom:1px solid #EEF1F6;font-size:13px;color:#172033;font-weight:600;text-align:right;">${esc(v || '—')}</td>
          </tr>
        `).join('')}
      </table>
    `,
  })
  return { subject, html }
}

export function interviewReminderTemplate({
  interviewId, candidateName, trainerName, date, time, companyName, domain, round,
}) {
  const subject = `24-Hour Interview Reminder (${date} · ${time}) – ${companyName}`
  const html = wrapLayout({
    title: subject,
    badge: 'Interview Reminder',
    bodyHtml: `
      <h2 style="margin:0 0 10px 0;font-size:20px;color:#172033;">Upcoming Interview Reminder</h2>
      <p style="margin:0 0 14px 0;font-size:14px;color:#667085;line-height:1.6;">
        This is a reminder for your interview scheduled within the next 24 hours.
      </p>
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;">
        ${[
          ['Booking Reference', interviewId],
          ['Candidate', candidateName],
          ['Assigned Trainer', trainerName],
          ['Interview Date', date],
          ['Time Slot', time],
          ['Company Name', companyName],
          ['Domain', domain],
          ['Round', round],
        ].map(([k, v]) => `
          <tr>
            <td style="padding:8px 0;border-bottom:1px solid #EEF1F6;font-size:13px;color:#667085;width:42%;">${esc(k)}</td>
            <td style="padding:8px 0;border-bottom:1px solid #EEF1F6;font-size:13px;color:#172033;font-weight:600;text-align:right;">${esc(v || '—')}</td>
          </tr>
        `).join('')}
      </table>
    `,
  })
  return { subject, html }
}
