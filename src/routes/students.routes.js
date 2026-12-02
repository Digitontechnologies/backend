import crypto from 'node:crypto'
import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { query, pool } from '../config/db.js'
import { HttpError } from '../middleware/errorHandler.js'
import { addDays, kolkataToday, syncEnrollmentInvoice } from '../lib/autoInvoices.js'
import { triggerPaymentReceiptEmail, triggerStudentRegistrationEmails } from '../lib/emailService.js'
import { broadcastEvent, createAdminNotification } from '../lib/realtime.js'
import { ensureTrainingPlacementSchema } from '../lib/trainingPlacementSchema.js'

const router = Router()

// ── helpers ───────────────────────────────────────────────────────────────────
const titleCase = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s
const fmtMethod = (m) => {
  const map = { upi: 'UPI', cash: 'Cash', card: 'Card', bank_transfer: 'Bank Transfer', cheque: 'Cheque', online: 'Online' }
  return map[(m || '').toLowerCase()] ?? titleCase(m?.replace('_', ' '))
}

/** Build the flat student object the frontend expects from a DB row. */
function shape(r) {
  const programType = (r.program_type || r.purpose || 'TRAINING').toUpperCase()
  const totalFees = Number(r.pfa_total_fee ?? r.total_fee ?? r.base_fee ?? 0)
  const discount = Number(r.pfa_discount_amount ?? r.discount_amount ?? 0)
  const net = Math.max(0, totalFees - discount)
  const paid = Number(r.total_paid ?? 0)
  const remaining = Math.max(0, net - paid)

  return {
    id: r.student_no,
    name: [r.first_name, r.last_name].filter(Boolean).join(' '),
    dob: r.date_of_birth?.toISOString?.().slice(0, 10) ?? r.date_of_birth ?? '',
    gender: titleCase(r.gender),
    phone: r.phone,
    whatsapp: r.whatsapp || r.phone,
    email: r.email,
    address: r.address,
    parentName: r.parent_name,
    parentPhone: r.parent_phone,
    course: r.course_name ?? '',
    batch: r.batch_name ?? '',
    admissionDate: r.admission_date?.toISOString?.().slice(0, 10) ?? r.admission_date ?? '',
    totalFees,
    discount,
    paid,
    remainingFees: remaining,
    status: titleCase(r.status),
    purpose: programType,
    programType,
    qualification: r.qualification || '',
    department: r.department || '',
    institution: r.institution || '',
    yearOfPassing: r.year_of_passing || '',
    percentage: r.percentage || '',
    experienceYears: r.experience_years || '',
    companyName: r.company_name || '',
    assignedTrainer: r.assigned_trainer || r.batch_trainer_name || '',
    assignedTrainerId: r.assigned_trainer_id || null,
    trainingStatus: r.training_status || 'Ongoing',
    placementRole: r.placement_target_role || r.placement_role || '',
    placementTargetRole: r.placement_target_role || r.placement_role || '',
    placementStatus: r.placement_status || 'In Progress',
    leadId: r.enquiry_db_id ? `ENQ-${r.enquiry_db_id}` : null,
    photo: r.photo_url || undefined,
    _dbId: r.id,                 // internal PG id — never shown to user
    _courseId: r.course_id,
    _batchId: r.batch_id,
    _enrollmentId: r.enrollment_id,
  }
}

const LIST_SQL = `
  SELECT s.*,
         c.name  AS course_name,
         c.id    AS course_id,
         b.name  AS batch_name,
         b.id    AS batch_id,
         TRIM(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS batch_trainer_name,
         e.id    AS enrollment_id,
         e.total_fee,
         e.discount_amount,
         pfa.total_fee       AS pfa_total_fee,
         pfa.discount_amount AS pfa_discount_amount,
         eq.id               AS enquiry_db_id,
         c.base_fee,
         COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.student_id = s.id AND p.status = 'completed'), 0) AS total_paid
    FROM students s
    LEFT JOIN enrollments e ON e.student_id = s.id
                            AND e.status IN ('active','completed')
    LEFT JOIN placement_fee_accounts pfa ON pfa.student_id = s.id
    LEFT JOIN enquiries eq  ON eq.converted_student_id = s.id
    LEFT JOIN courses c     ON c.id = e.course_id
    LEFT JOIN batches b     ON b.id = e.batch_id
    LEFT JOIN staff st      ON st.id = COALESCE(b.instructor_id, c.instructor_id)
   WHERE s.deleted_at IS NULL
   ORDER BY s.created_at DESC
`

// ── GET /api/students?programType=TRAINING|PLACEMENT ──────────────────────────
router.get('/', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const rawType = (req.query.programType || req.query.purpose || '').toString().toUpperCase()
  const hasFilter = rawType === 'TRAINING' || rawType === 'PLACEMENT'
  const sql = hasFilter
    ? LIST_SQL.replace('ORDER BY', 'AND s.program_type = $1 ORDER BY')
    : LIST_SQL
  const rows = await query(sql, hasFilter ? [rawType] : [])
  // De-dupe students who have multiple enrollments: keep latest enrollment
  const seen = new Map()
  for (const r of rows) {
    if (!seen.has(r.student_no)) seen.set(r.student_no, r)
  }
  const students = [...seen.values()].map(shape)
  res.json(students)
})

// ── GET /api/students/:id ─────────────────────────────────────────────────────
router.get('/:id', async (req, res) => {
  const rows = await query(
    LIST_SQL.replace('ORDER BY', 'AND s.student_no = $1 ORDER BY'),
    [req.params.id],
  )
  if (!rows.length) throw new HttpError(404, 'Student not found', 'NOT_FOUND')
  res.json(shape(rows[0]))
})

// ── GET /api/students/:id/payments ────────────────────────────────────────────
router.get('/:id/payments', async (req, res) => {
  const rows = await query(`
    SELECT p.id, p.payment_date, p.amount, p.method, p.reference_no, p.remarks AS note,
           r.receipt_no
      FROM payments p
      JOIN students s ON s.id = p.student_id
      LEFT JOIN receipts r ON r.payment_id = p.id
     WHERE s.student_no = $1 AND p.status = 'completed'
     ORDER BY p.payment_date DESC, p.id DESC
  `, [req.params.id])
  res.json(rows.map((r) => ({
    id: `PAY-${r.id}`,
    date: r.payment_date?.toISOString?.().slice(0, 10) ?? r.payment_date ?? '',
    amount: Number(r.amount),
    method: fmtMethod(r.method),
    referenceNo: r.reference_no || undefined,
    note: r.note || undefined,
    receiptNo: r.receipt_no || undefined,
  })))
})

// ── GET /api/students/:id/attendance ──────────────────────────────────────────
router.get('/:id/attendance', async (req, res) => {
  const rows = await query(`
    SELECT a.attendance_date, a.status
      FROM student_attendance a
      JOIN students s ON s.id = a.student_id
     WHERE s.student_no = $1
     ORDER BY a.attendance_date DESC
  `, [req.params.id])
  res.json(rows.map((r) => ({
    date: r.attendance_date?.toISOString?.().slice(0, 10) ?? r.attendance_date ?? '',
    status: titleCase(r.status),
  })))
})

// ── POST /api/students ────────────────────────────────────────────────────────
router.post('/', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const b = req.body
  const purpose = (b.purpose || 'TRAINING').toString().toUpperCase() === 'PLACEMENT' ? 'PLACEMENT' : 'TRAINING'
  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    // Generate student_no
    const year = new Date().getFullYear()
    const seqRow = (await client.query(
      `INSERT INTO document_sequences (prefix, year, next_value)
       VALUES ('STU', $1, 1)
       ON CONFLICT (prefix, year) DO UPDATE SET next_value = document_sequences.next_value + 1, updated_at = NOW()
       RETURNING next_value`,
      [year],
    )).rows[0]
    const studentNo = `STU-${year}-${seqRow.next_value.toString().padStart(4, '0')}`

    // Split name
    const fullName = (b.name || '').trim()
    const parts = fullName.split(/\s+/)
    const firstName = parts[0] || ''
    const lastName = parts.slice(1).join(' ') || null
    const email = (b.email || '').trim().toLowerCase()
    const isPlaced = String(b.placementStatus || '').trim().toLowerCase() === 'placed'
    const status = isPlaced ? 'inactive' : (b.status || 'Active').toLowerCase()

    // Ensure 'student' role exists
    await client.query(
      `INSERT INTO roles (name, description) VALUES ('student', 'Student portal access') ON CONFLICT (name) DO NOTHING`,
    )

    // Create or reuse linked user account in `users`
    let userId = null
    const existingUser = (await client.query(`SELECT id FROM users WHERE LOWER(email) = $1`, [email])).rows[0]
    if (existingUser) {
      userId = existingUser.id
    } else {
      const initialPassword = b.password || process.env.SEED_DEFAULT_PASSWORD || crypto.randomBytes(12).toString('hex')
      const hash = await bcrypt.hash(initialPassword, 12)
      const uRow = (await client.query(
        `INSERT INTO users (full_name, email, phone, password_hash, is_active)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [fullName, email, b.phone || null, hash, status !== 'inactive'],
      )).rows[0]
      userId = uRow.id
    }

    await client.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1, r.id FROM roles r WHERE r.name = 'student'
       ON CONFLICT (user_id, role_id) DO NOTHING`,
      [userId],
    )

    const placementRoleVal = b.placementTargetRole || b.placementRole || null
    const placementStatusVal = b.placementStatus || (purpose === 'PLACEMENT' ? 'In Progress' : 'Active')

    let assignedTrainerId = b.assignedTrainerId ? Number(b.assignedTrainerId) : null
    let assignedTrainerName = b.assignedTrainer || null
    if (assignedTrainerId && !assignedTrainerName) {
      const tr = (await client.query(`SELECT name FROM staff WHERE id = $1 AND deleted_at IS NULL`, [assignedTrainerId])).rows[0]
      if (tr) assignedTrainerName = tr.name
    }

    // Insert student linked to `user_id`
    const sRow = (await client.query(`
      INSERT INTO students (student_no, user_id, first_name, last_name, date_of_birth, gender,
                            phone, whatsapp, email, address, parent_name, parent_phone,
                            photo_url, admission_date, status, purpose, program_type,
                            qualification, department, institution, year_of_passing, percentage,
                            experience_years, company_name, assigned_trainer_id, assigned_trainer, training_status,
                            placement_role, placement_target_role, placement_status)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30)
      RETURNING id
    `, [
      studentNo, userId, firstName, lastName,
      b.dob || '2000-01-01', (b.gender || 'male').toLowerCase(),
      b.phone, b.whatsapp || b.phone, email, b.address || '—',
      b.parentName || '—', b.parentPhone || b.phone,
      b.photo || null,
      b.admissionDate || kolkataToday(),
      status,
      purpose, purpose,
      b.qualification || null, b.department || null, b.institution || null,
      b.yearOfPassing || null, b.percentage || null,
      b.experienceYears || null, b.companyName || null,
      assignedTrainerId, assignedTrainerName, b.trainingStatus || 'Ongoing',
      placementRoleVal, placementRoleVal, placementStatusVal,
    ])).rows[0]

    const initialPayment = Number(b.initialPayment || 0)
    const initialPaymentDate = b.initialPaymentDate || b.admissionDate || kolkataToday()
    const nextDueDate = addDays(initialPaymentDate, 14)
    const totalFee = Number(b.totalFees || 0)
    const discount = Number(b.discount || 0)
    const net = Math.max(0, totalFee - discount)

    let enrollmentId = null
    let placementAccountId = null

    if (purpose === 'PLACEMENT') {
      const pfaStatus = initialPayment >= net && net > 0 ? 'paid' : initialPayment > 0 ? 'partial' : 'pending'
      const pfaRow = (await client.query(`
        INSERT INTO placement_fee_accounts (student_id, total_fee, discount_amount, amount_paid, due_date, status, notes)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id
      `, [sRow.id, totalFee, discount, initialPayment, initialPayment < net ? nextDueDate : initialPaymentDate, pfaStatus, b.adminNotes || 'Placement fee account'])).rows[0]
      placementAccountId = pfaRow.id
    } else if (b.course && b.batch) {
      const course = (await client.query(`SELECT id FROM courses WHERE name = $1 AND deleted_at IS NULL`, [b.course])).rows[0]
      const batch = course
        ? (await client.query(
            `SELECT id FROM batches WHERE name = $1 AND course_id = $2 LIMIT 1`,
            [b.batch, course.id],
          )).rows[0] ?? (await client.query(`SELECT id FROM batches WHERE name = $1 LIMIT 1`, [b.batch])).rows[0]
        : null
      if (course && batch) {
        const eRow = (await client.query(`
          INSERT INTO enrollments (student_id, course_id, batch_id, enrolled_on, total_fee, discount_amount, status)
          VALUES ($1,$2,$3,$4,$5,$6,'active')
          RETURNING id
        `, [sRow.id, course.id, batch.id, b.admissionDate || kolkataToday(), totalFee, discount])).rows[0]
        enrollmentId = eRow.id

        if (net > 0) {
          await client.query(`
            INSERT INTO student_fee_installments (enrollment_id, installment_no, due_date, amount_due, status)
            VALUES ($1, 1, $2, $3, 'pending')
          `, [enrollmentId, nextDueDate, net])
        }
      }
    }

    // Record initial payment if provided
    let initialPaymentId = null
    if (initialPayment > 0 && (enrollmentId || placementAccountId)) {
      const payRow = (await client.query(`
        INSERT INTO payments (student_id, placement_account_id, payment_date, amount, method, reference_no, remarks, received_by, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'completed')
        RETURNING id
      `, [
        sRow.id,
        placementAccountId,
        initialPaymentDate,
        initialPayment,
        (b.paymentMethod || 'cash').toLowerCase().replace(/\s+/g, '_'),
        b.referenceNo || null,
        b.adminNotes || 'Initial payment',
        req.user?.id ?? null,
      ])).rows[0]
      initialPaymentId = payRow.id

      // Allocate to first installment
      const inst = (await client.query(`SELECT id, amount_due FROM student_fee_installments WHERE enrollment_id = $1 ORDER BY installment_no LIMIT 1`, [enrollmentId])).rows[0]
      if (inst) {
        const payAmt = Math.min(initialPayment, Number(inst.amount_due))
        await client.query(`INSERT INTO payment_allocations (payment_id, installment_id, amount) VALUES ($1,$2,$3)`, [payRow.id, inst.id, payAmt])
        const newPaid = payAmt
        const newStatus = newPaid >= Number(inst.amount_due) ? 'paid' : 'partial'
        await client.query(`UPDATE student_fee_installments SET amount_paid = $1, status = $2 WHERE id = $3`, [newPaid, newStatus, inst.id])
      }

      // Generate permanent receipt for initial payment
      const rcpYear = Number(initialPaymentDate.slice(0, 4)) || new Date().getFullYear()
      const rcpSeq = (await client.query(
        `INSERT INTO document_sequences (prefix, year, next_value)
         VALUES ('RCP', $1, 1)
         ON CONFLICT (prefix, year) DO UPDATE SET next_value = document_sequences.next_value + 1, updated_at = NOW()
         RETURNING next_value`,
        [rcpYear],
      )).rows[0]
      const receiptNo = `RCP-${rcpYear}-${rcpSeq.next_value.toString().padStart(6, '0')}`
      await client.query(`
        INSERT INTO receipts (receipt_no, payment_id, student_id, amount, status)
        VALUES ($1, $2, $3, $4, 'issued')
      `, [receiptNo, payRow.id, sRow.id, initialPayment])
    }

    if (enrollmentId) await syncEnrollmentInvoice(client, enrollmentId)

    await client.query('COMMIT')
    const totalFeesNum = Number(b.totalFees || 0)
    const discountNum = Number(b.discount || 0)
    const netNum = Math.max(0, totalFeesNum - discountNum)
    triggerStudentRegistrationEmails({
      studentId: studentNo,
      name: fullName,
      phone: b.phone,
      email,
      purpose,
      course: purpose === 'PLACEMENT' ? (placementRoleVal || '') : (b.course || ''),
      batch: b.batch || '',
      admissionDate: b.admissionDate || initialPaymentDate,
      totalFee: netNum,
      paid: initialPayment,
      pending: Math.max(0, netNum - initialPayment),
      initialPaymentId,
    })
    void createAdminNotification({
      type: 'system',
      title: 'New Student Registered',
      body: `${fullName} (${studentNo})${b.course ? ` – ${b.course}` : ''}`,
      link: `/students/${studentNo}`,
    })
    if (initialPayment > 0) {
      void createAdminNotification({
        type: 'fee',
        title: 'Fee Payment Received',
        body: `₹${initialPayment.toLocaleString('en-IN')} received from ${fullName} (${studentNo})`,
        link: '/fees',
      })
    }
    broadcastEvent('student_created', { id: studentNo })
    res.status(201).json({ id: studentNo, _dbId: sRow.id })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

// ── PUT /api/students/:id ─────────────────────────────────────────────────────
router.put('/:id', async (req, res) => {
  const b = req.body
  const fullName = (b.name || '').trim()
  const parts = fullName.split(/\s+/)
  const firstName = parts[0] || ''
  const lastName = parts.slice(1).join(' ') || null
  const email = (b.email || '').trim().toLowerCase()
  const isPlaced = String(b.placementStatus || '').trim().toLowerCase() === 'placed'
  const status = isPlaced ? 'inactive' : (b.status || 'active').toLowerCase()

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const hasTrainerIdField = b.assignedTrainerId !== undefined
    const nextTrainerId = b.assignedTrainerId ? Number(b.assignedTrainerId) : null
    let nextTrainerName = b.assignedTrainer ?? null
    if (hasTrainerIdField && nextTrainerId && !nextTrainerName) {
      const tr = (await client.query(`SELECT name FROM staff WHERE id = $1 AND deleted_at IS NULL`, [nextTrainerId])).rows[0]
      if (tr) nextTrainerName = tr.name
    } else if (hasTrainerIdField && !nextTrainerId) {
      nextTrainerName = null
    }

    const result = (await client.query(`
      UPDATE students SET first_name = $1, last_name = $2, date_of_birth = $3, gender = $4,
             phone = $5, whatsapp = $6, email = $7, address = $8, parent_name = $9,
             parent_phone = $10, photo_url = $11, status = $12,
             assigned_trainer = CASE WHEN $20::boolean THEN $13 ELSE COALESCE($13, assigned_trainer) END,
             assigned_trainer_id = CASE WHEN $20::boolean THEN $21::integer ELSE assigned_trainer_id END,
             training_status = COALESCE($14, training_status),
             placement_role = COALESCE($15, placement_role),
             placement_target_role = COALESCE($15, placement_target_role),
             placement_status = COALESCE($16, placement_status),
             qualification = COALESCE($17, qualification),
             experience_years = COALESCE($18, experience_years)
       WHERE student_no = $19 AND deleted_at IS NULL
       RETURNING id, user_id
    `, [
      firstName, lastName, b.dob || '2000-01-01', (b.gender || 'male').toLowerCase(),
      b.phone, b.whatsapp || b.phone, email, b.address || '—',
      b.parentName || '—', b.parentPhone || b.phone, b.photo || null,
      status,
      nextTrainerName, b.trainingStatus ?? null,
      b.placementRole ?? null, b.placementStatus ?? null,
      b.qualification ?? null, b.experienceYears ?? null,
      req.params.id,
      hasTrainerIdField, nextTrainerId,
    ])).rows
    if (!result.length) throw new HttpError(404, 'Student not found', 'NOT_FOUND')
    const studentDbId = result[0].id

    if (result[0].user_id) {
      await client.query(
        `UPDATE users SET full_name = $1, email = $2, phone = $3, is_active = $4 WHERE id = $5`,
        [fullName, email, b.phone || null, status !== 'inactive', result[0].user_id],
      )
    }

    // Update active enrollment if course, batch, or fees are provided
    if (b.course || b.batch || b.totalFees !== undefined || b.discount !== undefined) {
      const activeEnrollment = (await client.query(
        `SELECT id, course_id, total_fee, discount_amount FROM enrollments WHERE student_id = $1 AND status = 'active' ORDER BY id DESC LIMIT 1`,
        [studentDbId],
      )).rows[0]

      let courseId = null
      let batchId = null
      if (b.course) {
        const cRow = (await client.query(`SELECT id FROM courses WHERE name = $1 AND deleted_at IS NULL`, [b.course])).rows[0]
        if (cRow) courseId = cRow.id
      }
      if (b.batch) {
        const effCourseId = courseId ?? activeEnrollment?.course_id ?? null
        const bRow = effCourseId
          ? (await client.query(`SELECT id FROM batches WHERE name = $1 AND course_id = $2 LIMIT 1`, [b.batch, effCourseId])).rows[0]
            ?? (await client.query(`SELECT id FROM batches WHERE name = $1 LIMIT 1`, [b.batch])).rows[0]
          : (await client.query(`SELECT id FROM batches WHERE name = $1 LIMIT 1`, [b.batch])).rows[0]
        if (bRow) batchId = bRow.id
      }

      if (activeEnrollment) {
        const totalFee = b.totalFees !== undefined ? Number(b.totalFees) : Number(activeEnrollment.total_fee)
        const discount = b.discount !== undefined ? Number(b.discount) : Number(activeEnrollment.discount_amount)
        await client.query(`
          UPDATE enrollments
             SET course_id = COALESCE($1, course_id),
                 batch_id = COALESCE($2, batch_id),
                 total_fee = $3,
                 discount_amount = $4
           WHERE id = $5
        `, [courseId, batchId, totalFee, discount, activeEnrollment.id])

        // Update single pending installment if exists
        const installments = (await client.query(
          `SELECT id, amount_due, amount_paid FROM student_fee_installments WHERE enrollment_id = $1 AND status = 'pending'`,
          [activeEnrollment.id],
        )).rows
        if (installments.length === 1 && installments[0].amount_paid == 0) {
          const net = Math.max(0, totalFee - discount)
          await client.query(`UPDATE student_fee_installments SET amount_due = $1 WHERE id = $2`, [net, installments[0].id])
        }
      }
    }

    await client.query('COMMIT')
    res.json({ ok: true })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

// ── POST /api/students/:id/payments ───────────────────────────────────────────
router.post('/:id/payments', async (req, res) => {
  const b = req.body
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const student = (await client.query(`SELECT id FROM students WHERE student_no = $1 AND deleted_at IS NULL`, [req.params.id])).rows[0]
    if (!student) throw new HttpError(404, 'Student not found', 'NOT_FOUND')

    const payRow = (await client.query(`
      INSERT INTO payments (student_id, payment_date, amount, method, remarks, status)
      VALUES ($1, $2, $3, $4, $5, 'completed')
      RETURNING id
    `, [student.id, b.date, Number(b.amount), (b.method || 'cash').toLowerCase().replace(' ', '_'), b.note || null])).rows[0]

    // Auto-allocate to oldest unpaid installments
    let remaining = Number(b.amount)
    const installments = (await client.query(`
      SELECT i.id, i.amount_due, i.amount_paid
        FROM student_fee_installments i
        JOIN enrollments e ON e.id = i.enrollment_id
       WHERE e.student_id = $1 AND i.status IN ('pending','partial','overdue')
       ORDER BY i.due_date, i.installment_no
    `, [student.id])).rows

    for (const inst of installments) {
      if (remaining <= 0) break
      const owed = Number(inst.amount_due) - Number(inst.amount_paid)
      if (owed <= 0) continue
      const alloc = Math.min(remaining, owed)
      await client.query(`INSERT INTO payment_allocations (payment_id, installment_id, amount) VALUES ($1,$2,$3)`, [payRow.id, inst.id, alloc])
      const newPaid = Number(inst.amount_paid) + alloc
      const newStatus = newPaid >= Number(inst.amount_due) ? 'paid' : 'partial'
      await client.query(`UPDATE student_fee_installments SET amount_paid = $1, status = $2 WHERE id = $3`, [newPaid, newStatus, inst.id])
      remaining -= alloc
    }

    // Generate receipt so payment appears in Receipts page
    const year = new Date().getFullYear()
    const seqRow = (await client.query(
      `INSERT INTO document_sequences (prefix, year, next_value)
       VALUES ('RCP', $1, 1)
       ON CONFLICT (prefix, year) DO UPDATE SET next_value = document_sequences.next_value + 1, updated_at = NOW()
       RETURNING next_value`,
      [year],
    )).rows[0]
    const receiptNo = `RCP-${year}-${seqRow.next_value.toString().padStart(6, '0')}`

    await client.query(`
      INSERT INTO receipts (receipt_no, payment_id, student_id, amount, status)
      VALUES ($1, $2, $3, $4, 'issued')
    `, [receiptNo, payRow.id, student.id, Number(b.amount)])

    // Sync any existing invoice for the student's active enrollment & update 14-day due date if still pending
    const activeEnroll = (await client.query(
      `SELECT id FROM enrollments WHERE student_id = $1 AND status = 'active' ORDER BY id DESC LIMIT 1`,
      [student.id],
    )).rows[0]
    if (activeEnroll) {
      await client.query(
        `UPDATE student_fee_installments SET due_date = $1 WHERE enrollment_id = $2 AND status IN ('pending', 'partial', 'overdue')`,
        [addDays(b.date || kolkataToday(), 14), activeEnroll.id],
      )
      await syncEnrollmentInvoice(client, activeEnroll.id)
    }

    await client.query('COMMIT')
    triggerPaymentReceiptEmail(payRow.id)
    void createAdminNotification({
      type: 'fee',
      title: 'Fee Payment Received',
      body: `₹${Number(b.amount).toLocaleString('en-IN')} received from ${student.first_name || req.params.id} (${receiptNo})`,
      link: '/fees',
    })
    broadcastEvent('fee_updated', { studentId: req.params.id })
    res.status(201).json({ id: `PAY-${payRow.id}`, receiptNo })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

// ── DELETE /api/students/:id ──────────────────────────────────────────────────
// Soft delete only
router.delete('/:id', async (req, res) => {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = (await client.query(
      `UPDATE students SET deleted_at = NOW(), status = 'inactive' WHERE student_no = $1 AND deleted_at IS NULL RETURNING id, user_id`,
      [req.params.id],
    )).rows
    if (!result.length) throw new HttpError(404, 'Student not found', 'NOT_FOUND')
    const studentDbId = result[0].id

    if (result[0].user_id) {
      await client.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [result[0].user_id])
    }
    // Also mark active enrollments as dropped
    await client.query(`UPDATE enrollments SET status = 'dropped' WHERE student_id = $1 AND status = 'active'`, [studentDbId])
    // Also cancel receipts
    await client.query(`UPDATE receipts SET status = 'cancelled' WHERE student_id = $1 AND status != 'cancelled'`, [studentDbId])

    await client.query('COMMIT')
    res.json({ ok: true })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

export default router
