import crypto from 'node:crypto'
import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { query, pool } from '../config/db.js'
import { HttpError } from '../middleware/errorHandler.js'
import { ensureTrainingPlacementSchema } from '../lib/trainingPlacementSchema.js'
import { kolkataToday } from '../lib/autoInvoices.js'
import {
  runInterview24hReminders,
  triggerInterviewCancelEmails,
  triggerInterviewReassignEmails,
} from '../lib/emailService.js'

const router = Router()

function fmtTime12(hhmm) {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return hhmm
  const [hStr, mStr] = hhmm.split(':')
  const h = Number(hStr)
  const suffix = h >= 12 ? 'PM' : 'AM'
  const h12 = h % 12 || 12
  return `${h12}:${mStr} ${suffix}`
}

function toMinutes(hhmm) {
  const [h, m] = (hhmm || '').split(':').map(Number)
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : NaN
}

function toHHMM(mins) {
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function getRoundPriority(roundStr) {
  const s = String(roundStr || '').toLowerCase()
  if (s.includes('client')) return 6
  const numMatch = s.match(/round\s*(\d+)/i) || s.match(/\b(\d+)\b/)
  if (numMatch) return Number(numMatch[1])
  if (s.includes('final') || s.includes('hr')) return 6
  if (s.includes('manager')) return 5
  return 1
}

function parseTimeRangeMin(rangeStr) {
  const parts = String(rangeStr || '').split(/\s*-\s*/)
  const parseOne = (t) => {
    const m12 = String(t || '').trim().toUpperCase().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/)
    if (m12) {
      let h = Number(m12[1]) % 12
      if (m12[3] === 'PM') h += 12
      return h * 60 + Number(m12[2])
    }
    const m24 = String(t || '').trim().match(/^(\d{1,2}):(\d{2})$/)
    return m24 ? Number(m24[1]) * 60 + Number(m24[2]) : null
  }
  if (parts.length === 2) {
    const start = parseOne(parts[0])
    const end = parseOne(parts[1])
    if (start !== null && end !== null && end > start) return { start, end }
  }
  const single = parseOne(rangeStr)
  return single !== null ? { start: single, end: single + 60 } : null
}

function shape(r) {
  return {
    id: `INT-${r.id}`,
    studentId: r.student_no || '',
    trainerId: r.trainer_id || null,
    trainerName: r.trainer_name || '',
    slotId: r.slot_id || null,
    date: r.interview_date?.toISOString?.().slice(0, 10) ?? String(r.interview_date || '').slice(0, 10),
    time: r.interview_time || '',
    name: r.candidate_name || '',
    phone: r.phone || '',
    companyName: r.company_name || '',
    domain: r.domain || '',
    round: r.round || '',
    feedback: r.feedback || '',
    hrName: r.hr_name || '',
    hrPhone: r.hr_phone || '',
    hrEmail: r.hr_email || '',
    bookingStatus: r.booking_status || 'Booked',
    signature: r.signature || '',
    _dbId: r.id,
  }
}

// ── Trainer Management (reusing `staff` table) ────────────────────────────────
router.get('/trainers', async (_req, res) => {
  await ensureTrainingPlacementSchema()
  const rows = await query(`
    SELECT st.*,
           (SELECT COUNT(*)::int FROM students s WHERE s.assigned_trainer_id = st.id AND s.deleted_at IS NULL) AS assigned_candidates,
           (SELECT COUNT(*)::int FROM placement_interviews pi WHERE pi.trainer_id = st.id AND COALESCE(pi.booking_status,'Booked') != 'Cancelled') AS total_interviews
      FROM staff st
     WHERE st.deleted_at IS NULL
       AND (LOWER(st.designation) LIKE '%instructor%' OR LOWER(st.designation) LIKE '%trainer%' OR st.specialization IS NOT NULL)
     ORDER BY st.status = 'active' DESC, st.first_name ASC
  `)
  res.json(rows.map((r) => ({
    id: r.staff_no,
    _dbId: r.id,
    name: [r.first_name, r.last_name].filter(Boolean).join(' '),
    email: r.email,
    phone: r.phone,
    specialization: r.specialization || r.department || 'General',
    status: r.status === 'active' ? 'Active' : r.status === 'on_leave' ? 'On Leave' : 'Inactive',
    assignedCandidates: Number(r.assigned_candidates ?? 0),
    totalInterviews: Number(r.total_interviews ?? 0),
  })))
})

router.post('/trainers', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const b = req.body || {}
  const fullName = (b.name || '').trim()
  const email = (b.email || '').trim().toLowerCase()
  const phone = (b.phone || '').trim()
  const specialization = (b.specialization || '').trim() || 'General'
  const status = (b.status || 'active').toLowerCase() === 'inactive' ? 'inactive' : 'active'

  if (!fullName || !email || !phone) {
    throw new HttpError(400, 'Trainer name, email, and mobile number are required.', 'VALIDATION_ERROR')
  }

  const existingStaff = (await query(`SELECT id, staff_no FROM staff WHERE LOWER(email) = $1 AND deleted_at IS NULL LIMIT 1`, [email]))[0]
  if (existingStaff) {
    throw new HttpError(409, `A staff/trainer account already exists with this email (${existingStaff.staff_no}).`, 'DUPLICATE_TRAINER')
  }

  const parts = fullName.split(/\s+/)
  const firstName = parts[0] || fullName
  const lastName = parts.slice(1).join(' ') || null
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    let userId = null
    const existingUser = (await client.query(`SELECT id FROM users WHERE LOWER(email) = $1`, [email])).rows[0]
    if (existingUser) {
      userId = existingUser.id
    } else {
      const hash = await bcrypt.hash(process.env.SEED_DEFAULT_PASSWORD || crypto.randomBytes(12).toString('hex'), 12)
      const uRow = (await client.query(
        `INSERT INTO users (full_name, email, phone, password_hash, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [fullName, email, phone, hash, status === 'active'],
      )).rows[0]
      userId = uRow.id
    }
    await client.query(
      `INSERT INTO user_roles (user_id, role_id) SELECT $1, r.id FROM roles r WHERE r.name = 'instructor' ON CONFLICT DO NOTHING`,
      [userId],
    )

    const year = new Date().getFullYear()
    const seq = (await client.query(
      `INSERT INTO document_sequences (prefix, year, next_value)
       VALUES ('STF', $1, 1)
       ON CONFLICT (prefix, year) DO UPDATE SET next_value = document_sequences.next_value + 1, updated_at = NOW()
       RETURNING next_value`,
      [year],
    )).rows[0]
    const staffNo = `STF-${year}-${seq.next_value.toString().padStart(4, '0')}`

    const sRow = (await client.query(`
      INSERT INTO staff (staff_no, user_id, first_name, last_name, email, phone, designation, department, specialization, monthly_salary, join_date, status)
      VALUES ($1,$2,$3,$4,$5,$6,'instructor',$7,$7,0,$8,$9)
      RETURNING id, staff_no
    `, [staffNo, userId, firstName, lastName, email, phone, specialization, kolkataToday(), status])).rows[0]

    await client.query('COMMIT')
    res.status(201).json({
      id: sRow.staff_no,
      _dbId: sRow.id,
      name: fullName,
      email,
      phone,
      specialization,
      status: status === 'active' ? 'Active' : 'Inactive',
    })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

router.put('/trainers/:id', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const rawId = req.params.id
  const b = req.body || {}
  const fullName = (b.name || '').trim()
  const parts = fullName.split(/\s+/)
  const firstName = parts[0] || null
  const lastName = parts.slice(1).join(' ') || null
  const status = b.status ? (b.status.toLowerCase() === 'inactive' ? 'inactive' : 'active') : null

  const where = /^\d+$/.test(rawId) ? 'id = $1' : 'staff_no = $1'
  const rows = await query(`
    UPDATE staff
       SET first_name     = COALESCE($2, first_name),
           last_name      = CASE WHEN $2 IS NOT NULL THEN $3 ELSE last_name END,
           email          = COALESCE($4, email),
           phone          = COALESCE($5, phone),
           specialization = COALESCE($6, specialization),
           department     = COALESCE($6, department),
           status         = COALESCE($7, status),
           updated_at     = NOW()
     WHERE ${where} AND deleted_at IS NULL
     RETURNING id, staff_no, user_id, first_name, last_name, email, phone, specialization, status
  `, [
    /^\d+$/.test(rawId) ? Number(rawId) : rawId,
    firstName,
    lastName,
    b.email ? b.email.trim().toLowerCase() : null,
    b.phone ? b.phone.trim() : null,
    b.specialization ? b.specialization.trim() : null,
    status,
  ])
  if (!rows.length) throw new HttpError(404, 'Trainer not found', 'NOT_FOUND')
  const r = rows[0]
  if (r.user_id && status) {
    await query(`UPDATE users SET is_active = $1 WHERE id = $2`, [status === 'active', r.user_id])
  }
  res.json({
    id: r.staff_no,
    _dbId: r.id,
    name: [r.first_name, r.last_name].filter(Boolean).join(' '),
    email: r.email,
    phone: r.phone,
    specialization: r.specialization || 'General',
    status: r.status === 'active' ? 'Active' : 'Inactive',
  })
})

// ── Candidate-to-Trainer Assignment ───────────────────────────────────────────
router.post('/assign-candidate', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const { studentId, trainerId } = req.body || {}
  if (!studentId || !trainerId) {
    throw new HttpError(400, 'studentId and trainerId are required.', 'VALIDATION_ERROR')
  }

  const trainer = (await query(
    `SELECT id, TRIM(COALESCE(first_name,'') || ' ' || COALESCE(last_name,'')) AS name, status
       FROM staff
      WHERE ${/^\d+$/.test(String(trainerId)) ? 'id = $1' : 'staff_no = $1'}
        AND deleted_at IS NULL
      LIMIT 1`,
    [/^\d+$/.test(String(trainerId)) ? Number(trainerId) : String(trainerId)],
  ))[0]
  if (!trainer) throw new HttpError(404, 'Trainer not found', 'NOT_FOUND')
  if (trainer.status !== 'active') throw new HttpError(400, 'Cannot assign an inactive trainer.', 'INACTIVE_TRAINER')

  const updated = await query(`
    UPDATE students
       SET assigned_trainer_id = $1,
           assigned_trainer = $2,
           updated_at = NOW()
     WHERE student_no = $3 AND deleted_at IS NULL
     RETURNING student_no, assigned_trainer_id, assigned_trainer
  `, [trainer.id, trainer.name, studentId])
  if (!updated.length) throw new HttpError(404, 'Student not found', 'NOT_FOUND')

  res.json({
    ok: true,
    studentId: updated[0].student_no,
    assignedTrainerId: updated[0].assigned_trainer_id,
    assignedTrainer: updated[0].assigned_trainer,
  })
})

// ── Trainer Slot Availability Management ──────────────────────────────────────
router.get('/slots', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const { trainerId, date, activeOnly } = req.query
  const conds = ['st.deleted_at IS NULL']
  const params = []
  if (trainerId) {
    params.push(Number(trainerId))
    conds.push(`ts.trainer_id = $${params.length}`)
  }
  if (date) {
    params.push(String(date))
    conds.push(`ts.slot_date = $${params.length}::date`)
  }
  if (activeOnly === 'true') {
    conds.push(`ts.is_active = TRUE`)
  }

  const rows = await query(`
    SELECT ts.*,
           st.staff_no AS trainer_staff_no,
           TRIM(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS trainer_name
      FROM trainer_slots ts
      JOIN staff st ON st.id = ts.trainer_id
     WHERE ${conds.join(' AND ')}
     ORDER BY ts.slot_date ASC, ts.start_time ASC
  `, params)

  res.json(rows.map((r) => ({
    id: r.id,
    trainerId: r.trainer_id,
    trainerStaffNo: r.trainer_staff_no,
    trainerName: r.trainer_name,
    slotDate: r.slot_date?.toISOString?.().slice(0, 10) ?? String(r.slot_date || '').slice(0, 10),
    startTime: r.start_time,
    endTime: r.end_time,
    label: `${fmtTime12(r.start_time)} - ${fmtTime12(r.end_time)}`,
    slotDurationMins: r.slot_duration_mins,
    maxCapacity: r.max_capacity,
    bookedCount: r.booked_count,
    availableCount: Math.max(0, r.max_capacity - r.booked_count),
    isActive: r.is_active,
  })))
})

router.post('/slots', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const b = req.body || {}
  const trainerId = Number(b.trainerId)
  const slotDate = (b.slotDate || '').trim()
  const startTime = (b.startTime || '').trim()
  const endTime = (b.endTime || '').trim()
  const slotDurationMins = Math.max(10, Number(b.slotDurationMins || 30))
  const maxCapacity = Math.max(1, Number(b.maxCapacity || 1))

  if (!trainerId || !slotDate || !startTime || !endTime) {
    throw new HttpError(400, 'Trainer, date, start time, and end time are required.', 'VALIDATION_ERROR')
  }
  const startM = toMinutes(startTime)
  const endM = toMinutes(endTime)
  if (!Number.isFinite(startM) || !Number.isFinite(endM) || startM >= endM) {
    throw new HttpError(400, 'End time must be after start time.', 'INVALID_TIME_RANGE')
  }

  const trainer = (await query(`SELECT id, status FROM staff WHERE id = $1 AND deleted_at IS NULL`, [trainerId]))[0]
  if (!trainer) throw new HttpError(404, 'Trainer not found', 'NOT_FOUND')

  // Build individual sub-slots of slotDurationMins (or single slot if window < duration)
  const chunks = []
  let cur = startM
  while (cur + slotDurationMins <= endM) {
    chunks.push([toHHMM(cur), toHHMM(cur + slotDurationMins)])
    cur += slotDurationMins
  }
  if (chunks.length === 0) chunks.push([startTime, endTime])

  // Check overlapping active/existing slots for this trainer on slotDate
  const existing = await query(
    `SELECT start_time, end_time FROM trainer_slots WHERE trainer_id = $1 AND slot_date = $2::date`,
    [trainerId, slotDate],
  )
  for (const [s, e] of chunks) {
    const sM = toMinutes(s)
    const eM = toMinutes(e)
    const conflict = existing.find((ex) => sM < toMinutes(ex.end_time) && eM > toMinutes(ex.start_time))
    if (conflict) {
      throw new HttpError(409, `Slot ${s}–${e} overlaps with existing slot ${conflict.start_time}–${conflict.end_time} for this trainer.`, 'OVERLAPPING_SLOT')
    }
  }

  const created = []
  for (const [s, e] of chunks) {
    const row = (await query(`
      INSERT INTO trainer_slots (trainer_id, slot_date, start_time, end_time, slot_duration_mins, max_capacity, booked_count, is_active)
      VALUES ($1,$2::date,$3,$4,$5,$6,0,TRUE)
      RETURNING *
    `, [trainerId, slotDate, s, e, slotDurationMins, maxCapacity]))[0]
    created.push(row)
  }

  res.status(201).json({ ok: true, createdCount: created.length, slots: created })
})

router.put('/slots/:id', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const slotId = Number(req.params.id)
  if (!slotId) throw new HttpError(400, 'Invalid slot ID', 'INVALID_ID')
  const b = req.body || {}

  const cur = (await query(`SELECT * FROM trainer_slots WHERE id = $1`, [slotId]))[0]
  if (!cur) throw new HttpError(404, 'Slot not found', 'NOT_FOUND')
  if (b.maxCapacity !== undefined && Number(b.maxCapacity) < cur.booked_count) {
    throw new HttpError(400, `Capacity cannot be less than already booked count (${cur.booked_count}).`, 'INVALID_CAPACITY')
  }

  const rows = await query(`
    UPDATE trainer_slots
       SET max_capacity = COALESCE($1, max_capacity),
           is_active    = COALESCE($2, is_active),
           updated_at   = NOW()
     WHERE id = $3
     RETURNING *
  `, [
    b.maxCapacity !== undefined ? Number(b.maxCapacity) : null,
    b.isActive !== undefined ? Boolean(b.isActive) : null,
    slotId,
  ])
  res.json(rows[0])
})

router.delete('/slots/:id', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const slotId = Number(req.params.id)
  const cur = (await query(`SELECT * FROM trainer_slots WHERE id = $1`, [slotId]))[0]
  if (!cur) throw new HttpError(404, 'Slot not found', 'NOT_FOUND')
  if (cur.booked_count > 0) {
    await query(`UPDATE trainer_slots SET is_active = FALSE, updated_at = NOW() WHERE id = $1`, [slotId])
    return res.json({ ok: true, deactivated: true })
  }
  await query(`DELETE FROM trainer_slots WHERE id = $1`, [slotId])
  res.json({ ok: true, deleted: true })
})

// ── Trainer-wise Dashboard ────────────────────────────────────────────────────
router.get('/dashboard', async (_req, res) => {
  await ensureTrainingPlacementSchema()
  const today = kolkataToday()
  const rows = await query(`
    SELECT st.id AS trainer_id,
           st.staff_no,
           TRIM(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS trainer_name,
           st.specialization,
           st.status,
           COUNT(pi.id) FILTER (WHERE COALESCE(pi.booking_status,'Booked') != 'Cancelled')::int AS total_interviews,
           COUNT(pi.id) FILTER (WHERE pi.interview_date = $1::date AND COALESCE(pi.booking_status,'Booked') != 'Cancelled')::int AS todays_interviews,
           COUNT(pi.id) FILTER (WHERE pi.interview_date > $1::date AND COALESCE(pi.booking_status,'Booked') != 'Cancelled')::int AS upcoming_interviews,
           COUNT(pi.id) FILTER (WHERE pi.booking_status = 'Cancelled')::int AS cancelled_interviews,
           COALESCE((
             SELECT SUM(GREATEST(0, ts.max_capacity - ts.booked_count))::int
               FROM trainer_slots ts
              WHERE ts.trainer_id = st.id AND ts.is_active = TRUE AND ts.slot_date >= $1::date
           ), 0) AS available_slots,
           COALESCE((
             SELECT SUM(ts.booked_count)::int
               FROM trainer_slots ts
              WHERE ts.trainer_id = st.id AND ts.slot_date >= $1::date
           ), 0) AS booked_slots
      FROM staff st
      LEFT JOIN placement_interviews pi ON pi.trainer_id = st.id
     WHERE st.deleted_at IS NULL
       AND (LOWER(st.designation) LIKE '%instructor%' OR LOWER(st.designation) LIKE '%trainer%' OR st.specialization IS NOT NULL)
     GROUP BY st.id
     ORDER BY st.status = 'active' DESC, trainer_name ASC
  `, [today])

  res.json(rows.map((r) => ({
    trainerId: r.trainer_id,
    staffNo: r.staff_no,
    trainerName: r.trainer_name,
    specialization: r.specialization || r.department || 'General',
    status: r.status === 'active' ? 'Active' : 'Inactive',
    totalInterviews: Number(r.total_interviews ?? 0),
    todaysInterviews: Number(r.todays_interviews ?? 0),
    upcomingInterviews: Number(r.upcoming_interviews ?? 0),
    availableSlots: Number(r.available_slots ?? 0),
    bookedSlots: Number(r.booked_slots ?? 0),
    cancelledInterviews: Number(r.cancelled_interviews ?? 0),
  })))
})

router.post('/reminders/run', async (_req, res) => {
  await ensureTrainingPlacementSchema()
  const result = await runInterview24hReminders()
  res.json({ ok: true, ...result })
})

// ── Interview Register List (with Trainer, Date, Status filters) ──────────────
router.get('/', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const { studentId, trainerId, date, status } = req.query
  const conds = []
  const params = []
  if (studentId) {
    params.push(String(studentId))
    conds.push(`s.student_no = $${params.length}`)
  }
  if (trainerId) {
    params.push(Number(trainerId))
    conds.push(`pi.trainer_id = $${params.length}`)
  }
  if (date) {
    params.push(String(date))
    conds.push(`pi.interview_date = $${params.length}::date`)
  }
  if (status) {
    params.push(String(status))
    conds.push(`COALESCE(pi.booking_status, 'Booked') = $${params.length}`)
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : ''
  const rows = await query(`
    SELECT pi.*,
           s.student_no,
           TRIM(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS trainer_name
      FROM placement_interviews pi
      LEFT JOIN students s ON s.id = pi.student_id
      LEFT JOIN staff st ON st.id = pi.trainer_id
     ${where}
     ORDER BY pi.interview_date DESC, pi.id DESC
  `, params)

  const shaped = rows.map((r) => {
    const item = shape(r)
    return {
      ...item,
      roundPriority: getRoundPriority(item.round),
      hasTimeClash: false,
      clashPriorityRank: null,
    }
  })

  // Sort by date DESC, then roundPriority DESC (Round 2+ before Round 1), then id ASC
  shaped.sort((a, b) => {
    if (a.date !== b.date) return b.date.localeCompare(a.date)
    if (a.roundPriority !== b.roundPriority) return b.roundPriority - a.roundPriority
    return Number(a.id.replace('INT-', '')) - Number(b.id.replace('INT-', ''))
  })

  // Annotate same-trainer, same-date overlapping active interviews with priority rank
  for (let i = 0; i < shaped.length; i++) {
    const cur = shaped[i]
    if (!cur.trainerId || cur.bookingStatus === 'Cancelled') continue
    const r1 = parseTimeRangeMin(cur.time)
    const clashes = shaped.filter((other) => {
      if (other.bookingStatus === 'Cancelled') return false
      if (other.trainerId !== cur.trainerId || other.date !== cur.date) return false
      const r2 = parseTimeRangeMin(other.time)
      if (r1 && r2) return r1.start < r2.end && r1.end > r2.start
      return String(other.time).trim().toLowerCase() === String(cur.time).trim().toLowerCase()
    })
    if (clashes.length > 1) {
      cur.hasTimeClash = true
      cur.clashPriorityRank = clashes.findIndex((x) => x.id === cur.id) + 1
    }
  }

  res.json(shaped)
})

// ── Reassign Interview to another Trainer (with slot validation) ──────────────
router.put('/:id/reassign', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const dbId = Number((req.params.id || '').replace('INT-', ''))
  if (!dbId) throw new HttpError(400, 'Invalid interview ID', 'INVALID_ID')
  const { trainerId, slotId } = req.body || {}
  if (!trainerId) throw new HttpError(400, 'Target trainerId is required.', 'VALIDATION_ERROR')

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const cur = (await client.query(`
      SELECT pi.*, s.email AS candidate_email,
             TRIM(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS old_trainer_name,
             st.email AS old_trainer_email
        FROM placement_interviews pi
        LEFT JOIN students s ON s.id = pi.student_id
        LEFT JOIN staff st ON st.id = pi.trainer_id
       WHERE pi.id = $1 FOR UPDATE OF pi
    `, [dbId])).rows[0]
    if (!cur) throw new HttpError(404, 'Interview record not found', 'NOT_FOUND')

    const newTrainer = (await client.query(
      `SELECT id, TRIM(COALESCE(first_name,'') || ' ' || COALESCE(last_name,'')) AS name, email, status
         FROM staff WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [Number(trainerId)],
    )).rows[0]
    if (!newTrainer) throw new HttpError(404, 'Target trainer not found', 'NOT_FOUND')
    if (newTrainer.status !== 'active') throw new HttpError(400, 'Target trainer is inactive.', 'INACTIVE_TRAINER')

    let nextDate = cur.interview_date
    let nextTime = cur.interview_time
    let nextSlotId = null

    if (slotId) {
      const slot = (await client.query(`SELECT * FROM trainer_slots WHERE id = $1 FOR UPDATE`, [Number(slotId)])).rows[0]
      if (!slot || slot.trainer_id !== newTrainer.id || !slot.is_active) {
        throw new HttpError(400, 'Selected slot is invalid or does not belong to target trainer.', 'INVALID_SLOT')
      }
      if (slot.booked_count >= slot.max_capacity) {
        throw new HttpError(409, 'Selected trainer slot is already fully booked.', 'SLOT_FULL')
      }
      await client.query(`UPDATE trainer_slots SET booked_count = booked_count + 1, updated_at = NOW() WHERE id = $1`, [slot.id])
      nextSlotId = slot.id
      nextDate = slot.slot_date
      nextTime = `${fmtTime12(slot.start_time)} - ${fmtTime12(slot.end_time)}`
    }

    if (cur.slot_id && cur.slot_id !== nextSlotId) {
      await client.query(`UPDATE trainer_slots SET booked_count = GREATEST(0, booked_count - 1), updated_at = NOW() WHERE id = $1`, [cur.slot_id])
    }

    await client.query(`
      UPDATE placement_interviews
         SET trainer_id = $1,
             slot_id = $2,
             interview_date = $3,
             interview_time = $4,
             booking_status = 'Rescheduled',
             updated_at = NOW()
       WHERE id = $5
    `, [newTrainer.id, nextSlotId, nextDate, nextTime, dbId])

    await client.query('COMMIT')

    const dateStr = nextDate?.toISOString?.().slice(0, 10) ?? String(nextDate || '').slice(0, 10)
    triggerInterviewReassignEmails({
      interviewId: `INT-${dbId}`,
      candidateName: cur.candidate_name,
      candidateEmail: cur.candidate_email,
      oldTrainerName: cur.old_trainer_name || 'Unassigned',
      oldTrainerEmail: cur.old_trainer_email,
      newTrainerName: newTrainer.name,
      newTrainerEmail: newTrainer.email,
      date: dateStr,
      time: nextTime,
      companyName: cur.company_name,
      domain: cur.domain,
      round: cur.round,
    })

    res.json({ ok: true, trainerId: newTrainer.id, trainerName: newTrainer.name, slotId: nextSlotId, bookingStatus: 'Rescheduled' })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

// ── Update Booking Status (Booked / Rescheduled / Cancelled / Completed) ──────
router.put('/:id/status', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const dbId = Number((req.params.id || '').replace('INT-', ''))
  if (!dbId) throw new HttpError(400, 'Invalid interview ID', 'INVALID_ID')
  const { bookingStatus } = req.body || {}
  if (!['Booked', 'Rescheduled', 'Cancelled', 'Completed'].includes(bookingStatus)) {
    throw new HttpError(400, 'Invalid booking status', 'VALIDATION_ERROR')
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const cur = (await client.query(`
      SELECT pi.*, s.email AS candidate_email,
             TRIM(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS trainer_name,
             st.email AS trainer_email
        FROM placement_interviews pi
        LEFT JOIN students s ON s.id = pi.student_id
        LEFT JOIN staff st ON st.id = pi.trainer_id
       WHERE pi.id = $1 FOR UPDATE OF pi
    `, [dbId])).rows[0]
    if (!cur) throw new HttpError(404, 'Interview record not found', 'NOT_FOUND')

    if (bookingStatus === 'Cancelled' && cur.booking_status !== 'Cancelled' && cur.slot_id) {
      await client.query(`UPDATE trainer_slots SET booked_count = GREATEST(0, booked_count - 1), updated_at = NOW() WHERE id = $1`, [cur.slot_id])
    }
    await client.query(`UPDATE placement_interviews SET booking_status = $1, updated_at = NOW() WHERE id = $2`, [bookingStatus, dbId])
    await client.query('COMMIT')

    if (bookingStatus === 'Cancelled' && cur.booking_status !== 'Cancelled') {
      const dateStr = cur.interview_date?.toISOString?.().slice(0, 10) ?? String(cur.interview_date || '').slice(0, 10)
      triggerInterviewCancelEmails({
        interviewId: `INT-${dbId}`,
        candidateName: cur.candidate_name,
        candidateEmail: cur.candidate_email,
        trainerName: cur.trainer_name || 'Assigned Trainer',
        trainerEmail: cur.trainer_email,
        date: dateStr,
        time: cur.interview_time,
        companyName: cur.company_name,
        domain: cur.domain,
        round: cur.round,
      })
    }

    res.json({ ok: true, bookingStatus })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

// POST /api/interviews
router.post('/', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const b = req.body || {}
  if (!b.date || !b.time || !b.name || !b.companyName || !b.domain || !b.round) {
    throw new HttpError(400, 'Date, Time, Name, Company Name, Domain, and Round are required.', 'VALIDATION_ERROR')
  }

  let studentDbId = null
  let trainerDbId = b.trainerId ? Number(b.trainerId) : null
  if (b.studentId) {
    const s = (await query(`SELECT id, assigned_trainer_id FROM students WHERE student_no = $1 AND deleted_at IS NULL LIMIT 1`, [b.studentId]))[0]
    if (s) {
      studentDbId = s.id
      if (!trainerDbId && s.assigned_trainer_id) trainerDbId = s.assigned_trainer_id
    }
  } else {
    const s = (await query(
      `SELECT id, assigned_trainer_id FROM students WHERE TRIM(COALESCE(first_name,'') || ' ' || COALESCE(last_name,'')) = $1 AND program_type = 'PLACEMENT' AND deleted_at IS NULL LIMIT 1`,
      [b.name.trim()],
    ))[0]
    if (s) {
      studentDbId = s.id
      if (!trainerDbId && s.assigned_trainer_id) trainerDbId = s.assigned_trainer_id
    }
  }

  const row = (await query(`
    INSERT INTO placement_interviews (
      student_id, trainer_id, interview_date, interview_time, candidate_name,
      company_name, domain, round, feedback, signature, booking_status
    )
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Booked')
    RETURNING *
  `, [
    studentDbId,
    trainerDbId,
    b.date,
    b.time.trim(),
    b.name.trim(),
    b.companyName.trim(),
    b.domain.trim(),
    b.round.trim(),
    b.feedback?.trim() || '',
    b.signature?.trim() || '',
  ]))[0]

  res.status(201).json(shape(row))
})

// PUT /api/interviews/:id
router.put('/:id', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const dbId = Number((req.params.id || '').replace('INT-', ''))
  if (!dbId) throw new HttpError(400, 'Invalid interview ID', 'INVALID_ID')
  const b = req.body || {}

  const rows = await query(`
    UPDATE placement_interviews
       SET interview_date = COALESCE($1, interview_date),
           interview_time = COALESCE($2, interview_time),
           candidate_name = COALESCE($3, candidate_name),
           company_name   = COALESCE($4, company_name),
           domain         = COALESCE($5, domain),
           round          = COALESCE($6, round),
           feedback       = COALESCE($7, feedback),
           signature      = COALESCE($8, signature),
           updated_at     = NOW()
     WHERE id = $9
     RETURNING *
  `, [
    b.date || null,
    b.time?.trim() || null,
    b.name?.trim() || null,
    b.companyName?.trim() || null,
    b.domain?.trim() || null,
    b.round?.trim() || null,
    b.feedback !== undefined ? String(b.feedback).trim() : null,
    b.signature !== undefined ? String(b.signature).trim() : null,
    dbId,
  ])
  if (!rows.length) throw new HttpError(404, 'Interview record not found', 'NOT_FOUND')
  res.json(shape(rows[0]))
})

// DELETE /api/interviews/:id
router.delete('/:id', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const dbId = Number((req.params.id || '').replace('INT-', ''))
  if (!dbId) throw new HttpError(400, 'Invalid interview ID', 'INVALID_ID')
  const cur = (await query(`SELECT slot_id, booking_status FROM placement_interviews WHERE id = $1`, [dbId]))[0]
  if (!cur) throw new HttpError(404, 'Interview record not found', 'NOT_FOUND')
  if (cur.slot_id && cur.booking_status !== 'Cancelled') {
    await query(`UPDATE trainer_slots SET booked_count = GREATEST(0, booked_count - 1), updated_at = NOW() WHERE id = $1`, [cur.slot_id])
  }
  await query(`DELETE FROM placement_interviews WHERE id = $1`, [dbId])
  res.json({ ok: true })
})

export default router
