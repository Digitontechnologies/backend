import { Router } from 'express'
import { pool, query } from '../config/db.js'
import { HttpError } from '../middleware/errorHandler.js'
import { kolkataToday } from '../lib/autoInvoices.js'
import { ensureEnquirySchema } from '../lib/enquirySchema.js'
import { ensureTrainingPlacementSchema } from '../lib/trainingPlacementSchema.js'
import { ensureStaffSchema, sanitizeStaffDocs, sanitizeWorkExperiences } from '../lib/staffSchema.js'
import { triggerEnquiryEmails, triggerInterviewScheduledEmail } from '../lib/emailService.js'
import { broadcastEvent, createAdminNotification } from '../lib/realtime.js'

const router = Router()

const clean = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

function fmtTime12(hhmm) {
  if (!hhmm || !/^\d{2}:\d{2}$/.test(hhmm)) return hhmm
  const [hStr, mStr] = hhmm.split(':')
  const h = Number(hStr)
  const suffix = h >= 12 ? 'PM' : 'AM'
  const h12 = h % 12 || 12
  return `${h12}:${mStr} ${suffix}`
}

function parseSingleTimeMin(token) {
  const s = String(token || '').trim().toUpperCase()
  const m12 = s.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/)
  if (m12) {
    let h = Number(m12[1]) % 12
    if (m12[3] === 'PM') h += 12
    return h * 60 + Number(m12[2])
  }
  const m24 = s.match(/^(\d{1,2}):(\d{2})$/)
  if (m24) return Number(m24[1]) * 60 + Number(m24[2])
  return null
}

function parseTimeRangeMin(rangeStr) {
  const parts = String(rangeStr || '').split(/\s*-\s*/)
  if (parts.length !== 2) return null
  const start = parseSingleTimeMin(parts[0])
  const end = parseSingleTimeMin(parts[1])
  if (start === null || end === null || end <= start) return null
  return { start, end }
}

// GET /api/public/courses — public list of active courses for registration dropdown
router.get('/courses', async (_req, res) => {
  const rows = await query(
    `SELECT name, base_fee FROM courses WHERE deleted_at IS NULL AND status = 'active' ORDER BY name`,
  )
  res.json(rows.map((r) => ({ name: r.name, fee: Number(r.base_fee) })))
})

// POST /api/public/enquiries — public student registration & enquiry submission
router.post('/enquiries', async (req, res) => {
  await ensureEnquirySchema()
  const b = req.body || {}

  const name = clean(b.name, 120)
  const fatherName = clean(b.fatherName, 120)
  const phone = clean(b.phone, 20)
  const altPhone = clean(b.altPhone, 20)
  const email = clean(b.email, 190).toLowerCase()
  const gender = clean(b.gender, 20)
  const address = clean(b.address, 500)

  const qualification = clean(b.qualification, 120)
  const department = clean(b.department, 120)
  const institution = clean(b.institution, 190)
  const yearOfPassing = clean(b.yearOfPassing, 20)
  const percentage = clean(b.percentage, 20)

  const purpose = clean(b.purpose, 40)
  const isPlacement = purpose.toLowerCase() === 'placement'
  const courseInterest = isPlacement ? '' : clean(b.course, 150)
  const placementTargetRole = isPlacement ? clean(b.placementTargetRole || b.course, 150) : ''
  const currentStatus = clean(b.currentStatus, 50)
  const experienceYears = clean(b.experienceYears, 30)
  const companyName = clean(b.companyName, 150)

  const sourceRaw = clean(b.source, 50) || 'website'
  const source = sourceRaw.toLowerCase().replace(/[\s-]+/g, '_')
  const referralName = clean(b.referralName, 120)
  const rawPhoto = typeof b.photo === 'string' && b.photo.startsWith('data:image/') ? b.photo.slice(0, 750000) : ''
  const declarationAccepted = Boolean(b.declarationAccepted)

  const hasProgramDetail = isPlacement ? Boolean(placementTargetRole) : Boolean(courseInterest)
  if (!name || !phone || !email || !gender || !address || !qualification || !purpose || !hasProgramDetail || !currentStatus) {
    throw new HttpError(400, 'Please fill in all required fields.', 'VALIDATION_ERROR')
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Please enter a valid email address.', 'INVALID_EMAIL')
  }
  if (phone.replace(/\D/g, '').length < 10) {
    throw new HttpError(400, 'Please enter a valid 10-digit mobile number.', 'INVALID_PHONE')
  }
  if (!declarationAccepted) {
    throw new HttpError(400, 'Please accept the declaration before submitting.', 'DECLARATION_REQUIRED')
  }

  // Prevent duplicate active enquiries by phone or email
  const dup = await query(
    `SELECT id FROM enquiries
      WHERE (phone = $1 OR LOWER(email) = $2)
        AND status NOT IN ('rejected', 'lost')
      LIMIT 1`,
    [phone, email],
  )
  if (dup.length > 0) {
    throw new HttpError(409, 'An enquiry with this mobile number or email already exists.', 'DUPLICATE_ENQUIRY')
  }

  const courseRow = !isPlacement && courseInterest
    ? (await query(
        `SELECT id FROM courses WHERE LOWER(name) = LOWER($1) AND deleted_at IS NULL LIMIT 1`,
        [courseInterest],
      ))[0]
    : null

  const row = (await query(`
    INSERT INTO enquiries (
      name, father_name, phone, alt_phone, email, gender, address,
      qualification, department, institution, year_of_passing, percentage,
      purpose, course_id, course_interest, placement_target_role, current_status, experience_years, company_name,
      source, referral_name, photo_url, declaration_accepted, status
    )
    VALUES (
      $1,$2,$3,$4,$5,$6,$7,
      $8,$9,$10,$11,$12,
      $13,$14,$15,$16,$17,$18,$19,
      $20,$21,$22,$23,'new'
    )
    RETURNING id
  `, [
    name, fatherName || null, phone, altPhone || null, email, gender, address,
    qualification, department || null, institution || null, yearOfPassing || null, percentage || null,
    purpose, courseRow?.id ?? null, courseInterest || null, placementTargetRole || null, currentStatus, experienceYears || null, companyName || null,
    source, referralName || null, rawPhoto || null, declarationAccepted,
  ]))[0]

  const enquiryId = `ENQ-${row.id}`
  const displayInterest = isPlacement ? placementTargetRole : courseInterest
  triggerEnquiryEmails({
    enquiryId,
    name,
    phone,
    email,
    course: displayInterest,
    purpose,
    source: sourceRaw,
  })
  void createAdminNotification({
    type: 'enquiry',
    title: 'New Enquiry Received',
    body: `${name} (${enquiryId}) – ${isPlacement ? 'Placement Role' : 'Interested in'} ${displayInterest}`,
    link: '/enquiries',
  })
  broadcastEvent('enquiry_created', { id: enquiryId, name, course: displayInterest, purpose })

  res.status(201).json({
    id: enquiryId,
    status: 'New',
    message: 'Enquiry submitted successfully',
  })
})

// GET /api/public/candidate-lookup?phone=... — auto-load candidate name, assigned trainer & trainer's available slots
router.get('/candidate-lookup', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const raw = clean(req.query.phone, 20)
  const digits = raw.replace(/\D/g, '')
  if (digits.length < 10) return res.json({ found: false })
  const last10 = digits.slice(-10)

  const stu = (await query(
    `SELECT s.id, s.student_no,
            TRIM(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')) AS name,
            COALESCE(NULLIF(TRIM(s.placement_target_role), ''), NULLIF(TRIM(s.placement_role), ''), '') AS domain,
            s.placement_status,
            s.photo_url,
            s.assigned_trainer_id,
            st.staff_no AS trainer_staff_no,
            TRIM(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS trainer_name,
            st.specialization AS trainer_specialization,
            st.status AS trainer_status
       FROM students s
       LEFT JOIN staff st ON st.id = s.assigned_trainer_id AND st.deleted_at IS NULL
      WHERE s.deleted_at IS NULL
        AND (REGEXP_REPLACE(s.phone, '\\D', '', 'g') LIKE '%' || $1 OR REGEXP_REPLACE(COALESCE(s.whatsapp,''), '\\D', '', 'g') LIKE '%' || $1)
      ORDER BY CASE WHEN s.program_type = 'PLACEMENT' THEN 0 ELSE 1 END, s.id DESC
      LIMIT 1`,
    [last10],
  ))[0]

  if (stu) {
    const isPlaced = String(stu.placement_status || '').trim().toLowerCase() === 'placed'
    const hasTrainer = Boolean(stu.assigned_trainer_id && stu.trainer_status === 'active')
    const slots = hasTrainer && !isPlaced
      ? await query(
          `SELECT id, slot_date, start_time, end_time, max_capacity, booked_count
             FROM trainer_slots
            WHERE trainer_id = $1
              AND is_active = TRUE
              AND slot_date >= $2::date
              AND booked_count < max_capacity
            ORDER BY slot_date ASC, start_time ASC`,
          [stu.assigned_trainer_id, kolkataToday()],
        )
      : []

    return res.json({
      found: true,
      studentId: stu.student_no,
      name: stu.name,
      domain: stu.domain || '',
      photo: stu.photo_url || '',
      placementStatus: stu.placement_status || '',
      isPlaced,
      assignedTrainer: hasTrainer
        ? {
            id: stu.assigned_trainer_id,
            staffNo: stu.trainer_staff_no,
            name: stu.trainer_name,
            specialization: stu.trainer_specialization || '',
          }
        : null,
      slots: slots.map((sl) => ({
        id: sl.id,
        slotDate: sl.slot_date?.toISOString?.().slice(0, 10) ?? String(sl.slot_date || '').slice(0, 10),
        startTime: sl.start_time,
        endTime: sl.end_time,
        label: `${fmtTime12(sl.start_time)} - ${fmtTime12(sl.end_time)}`,
        availableCount: Math.max(0, sl.max_capacity - sl.booked_count),
      })),
    })
  }

  const enq = (await query(
    `SELECT name, COALESCE(NULLIF(TRIM(placement_target_role), ''), NULLIF(TRIM(course_interest), ''), '') AS domain
       FROM enquiries
      WHERE REGEXP_REPLACE(phone, '\\D', '', 'g') LIKE '%' || $1
      ORDER BY id DESC
      LIMIT 1`,
    [last10],
  ))[0]
  if (enq) {
    return res.json({ found: true, name: enq.name, domain: enq.domain || '', assignedTrainer: null, slots: [] })
  }

  return res.json({ found: false, assignedTrainer: null, slots: [] })
})

const DEFAULT_DAY_SLOTS = [
  { start: '09:00', end: '10:00', label: '09:00 AM - 10:00 AM' },
  { start: '10:00', end: '11:00', label: '10:00 AM - 11:00 AM' },
  { start: '11:00', end: '12:00', label: '11:00 AM - 12:00 PM' },
  { start: '12:00', end: '13:00', label: '12:00 PM - 01:00 PM' },
  { start: '14:00', end: '15:00', label: '02:00 PM - 03:00 PM' },
  { start: '15:00', end: '16:00', label: '03:00 PM - 04:00 PM' },
  { start: '16:00', end: '17:00', label: '04:00 PM - 05:00 PM' },
  { start: '17:00', end: '18:00', label: '05:00 PM - 06:00 PM' },
]

// GET /api/public/trainer-day-schedule?trainerId=...&date=YYYY-MM-DD
router.get('/trainer-day-schedule', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const trainerId = Number(req.query.trainerId)
  const date = clean(req.query.date, 20)
  if (!trainerId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ message: 'Valid trainerId and date (YYYY-MM-DD) are required.' })
  }

  const bookedInterviews = await query(
    `SELECT id, candidate_name, company_name, domain, round, interview_time, booking_status
       FROM placement_interviews
      WHERE trainer_id = $1
        AND interview_date = $2::date
        AND COALESCE(booking_status, 'Booked') != 'Cancelled'
      ORDER BY interview_time ASC, id ASC`,
    [trainerId, date],
  )

  const configuredSlots = await query(
    `SELECT id, slot_date, start_time, end_time, max_capacity, booked_count
       FROM trainer_slots
      WHERE trainer_id = $1
        AND slot_date = $2::date
        AND is_active = TRUE
      ORDER BY start_time ASC`,
    [trainerId, date],
  )

  const bookedTimes = new Set(bookedInterviews.map((b) => String(b.interview_time || '').trim().toLowerCase()))

  return res.json({
    trainerId,
    date,
    bookedInterviews: bookedInterviews.map((b) => ({
      id: `INT-${b.id}`,
      candidateName: b.candidate_name,
      companyName: b.company_name,
      domain: b.domain,
      round: b.round,
      time: b.interview_time,
    })),
    configuredSlots: configuredSlots.map((sl) => ({
      id: sl.id,
      slotDate: sl.slot_date?.toISOString?.().slice(0, 10) ?? String(sl.slot_date || '').slice(0, 10),
      startTime: sl.start_time,
      endTime: sl.end_time,
      label: `${fmtTime12(sl.start_time)} - ${fmtTime12(sl.end_time)}`,
      maxCapacity: sl.max_capacity,
      bookedCount: sl.booked_count,
      availableCount: Math.max(0, sl.max_capacity - sl.booked_count),
    })),
    defaultTimings: configuredSlots.length === 0
      ? DEFAULT_DAY_SLOTS.map((d) => ({
          label: d.label,
          isBooked: bookedTimes.has(d.label.toLowerCase()),
        }))
      : [],
  })
})

// POST /api/public/interviews — transactional slot-locked candidate interview booking
router.post('/interviews', async (req, res) => {
  await ensureTrainingPlacementSchema()
  const b = req.body || {}

  const phone = clean(b.phone, 20)
  const phoneDigits = phone.replace(/\D/g, '')
  const slotId = b.slotId ? Number(b.slotId) : null
  const name = clean(b.name, 150)
  const companyName = clean(b.companyName, 190)
  const domain = clean(b.domain, 150)
  const round = clean(b.round, 80)
  const hrName = clean(b.hrName, 150)
  const hrPhone = clean(b.hrPhone, 20)
  const hrEmail = clean(b.hrEmail, 190).toLowerCase()

  if (phoneDigits.length < 10) {
    throw new HttpError(400, 'Please enter a valid 10-digit mobile number.', 'INVALID_PHONE')
  }
  if (!name || !companyName || !domain || !round || !hrName || !hrPhone || !hrEmail) {
    throw new HttpError(400, 'All fields including HR Name, HR Mobile Number, and HR Email ID are required.', 'VALIDATION_ERROR')
  }
  if (hrPhone.replace(/\D/g, '').length < 10) {
    throw new HttpError(400, 'Please enter a valid 10-digit HR mobile number.', 'INVALID_HR_PHONE')
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(hrEmail)) {
    throw new HttpError(400, 'Please enter a valid HR email address.', 'INVALID_HR_EMAIL')
  }

  const last10 = phoneDigits.slice(-10)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    const matched = (await client.query(
      `SELECT s.id, s.email AS candidate_email, s.placement_status, s.assigned_trainer_id,
              TRIM(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS trainer_name,
              st.email AS trainer_email, st.phone AS trainer_phone, st.status AS trainer_status
         FROM students s
         LEFT JOIN staff st ON st.id = s.assigned_trainer_id AND st.deleted_at IS NULL
        WHERE s.deleted_at IS NULL
          AND (
            REGEXP_REPLACE(s.phone, '\\D', '', 'g') LIKE '%' || $1
            OR REGEXP_REPLACE(COALESCE(s.whatsapp,''), '\\D', '', 'g') LIKE '%' || $1
          )
        ORDER BY CASE WHEN s.program_type = 'PLACEMENT' THEN 0 ELSE 1 END, s.id DESC
        LIMIT 1`,
      [last10],
    )).rows[0]

    if (matched && String(matched.placement_status || '').trim().toLowerCase() === 'placed') {
      throw new HttpError(403, 'Your placement status is already marked as Placed, so you cannot book another interview slot.', 'ALREADY_PLACED')
    }
    if (!matched || !matched.assigned_trainer_id || matched.trainer_status !== 'active') {
      throw new HttpError(403, 'No active trainer is assigned to your profile. Please contact the institute.', 'TRAINER_NOT_ASSIGNED')
    }

    let date = clean(b.date, 20)
    const fromTime = clean(b.fromTime, 10)
    const toTime = clean(b.toTime, 10)
    let time = clean(b.time, 80)
    if (!time && fromTime && toTime) {
      const sMin = parseSingleTimeMin(fromTime)
      const eMin = parseSingleTimeMin(toTime)
      if (sMin === null || eMin === null || eMin <= sMin) {
        throw new HttpError(400, 'To Time must be after From Time.', 'INVALID_TIME_RANGE')
      }
      time = `${fmtTime12(fromTime)} - ${fmtTime12(toTime)}`
    }
    let lockedSlotId = null

    if (slotId) {
      const slot = (await client.query(`SELECT * FROM trainer_slots WHERE id = $1 FOR UPDATE`, [slotId])).rows[0]
      if (!slot || !slot.is_active) {
        throw new HttpError(400, 'Selected slot is not available.', 'INVALID_SLOT')
      }
      if (slot.trainer_id !== matched.assigned_trainer_id) {
        throw new HttpError(403, 'Selected slot does not belong to your assigned trainer.', 'SLOT_TRAINER_MISMATCH')
      }
      if (slot.booked_count >= slot.max_capacity) {
        throw new HttpError(409, 'This trainer slot is already fully booked. Please select another slot.', 'SLOT_FULL')
      }

      date = slot.slot_date?.toISOString?.().slice(0, 10) ?? String(slot.slot_date || '').slice(0, 10)
      time = `${fmtTime12(slot.start_time)} - ${fmtTime12(slot.end_time)}`
      lockedSlotId = slot.id
    } else {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !time) {
        throw new HttpError(400, 'Please select an interview date and enter From Time and To Time.', 'SLOT_REQUIRED')
      }
      // Serialize concurrent bookings for this trainer on this date
      await client.query(`SELECT id FROM staff WHERE id = $1 FOR UPDATE`, [matched.assigned_trainer_id])

      const trainerSlotsCount = Number((await client.query(
        `SELECT COUNT(*)::int AS cnt FROM trainer_slots WHERE trainer_id = $1 AND slot_date = $2::date AND is_active = TRUE`,
        [matched.assigned_trainer_id, date],
      )).rows[0]?.cnt || 0)
      if (trainerSlotsCount > 0) {
        throw new HttpError(400, 'Please select one of the configured slots for your assigned trainer on this date.', 'SLOT_REQUIRED')
      }

      const dayExisting = (await client.query(
        `SELECT id, interview_time, round FROM placement_interviews
          WHERE trainer_id = $1
            AND interview_date = $2::date
            AND COALESCE(booking_status, 'Booked') != 'Cancelled'`,
        [matched.assigned_trainer_id, date],
      )).rows

      const reqRange = parseTimeRangeMin(time)
      for (const ex of dayExisting) {
        const sameExact = String(ex.interview_time || '').trim().toLowerCase() === time.trim().toLowerCase()
        const exRange = parseTimeRangeMin(ex.interview_time)
        const overlaps = reqRange && exRange && reqRange.start < exRange.end && reqRange.end > exRange.start
        if (sameExact || overlaps) {
          // Allow booking for a different student; Admin dashboard will prioritize by Round and reassign trainer if needed.
          break
        }
      }
    }

    const dupSlot = (await client.query(
      `SELECT id FROM placement_interviews
        WHERE REGEXP_REPLACE(COALESCE(phone,''), '\\D', '', 'g') LIKE '%' || $1
          AND interview_date = $2::date
          AND interview_time = $3
          AND COALESCE(booking_status, 'Booked') != 'Cancelled'
        LIMIT 1`,
      [last10, date, time],
    )).rows[0]
    if (dupSlot) {
      throw new HttpError(409, `Time slot (${time}) on ${date} is already booked for this mobile number.`, 'SLOT_ALREADY_BOOKED')
    }

    if (lockedSlotId) {
      await client.query(
        `UPDATE trainer_slots SET booked_count = booked_count + 1, updated_at = NOW() WHERE id = $1`,
        [lockedSlotId],
      )
    }

    const row = (await client.query(`
      INSERT INTO placement_interviews (
        student_id, trainer_id, slot_id, phone, interview_date, interview_time, candidate_name,
        company_name, domain, round, feedback, signature, hr_name, hr_phone, hr_email, booking_status
      )
      VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,'','',$11,$12,$13,'Booked')
      RETURNING id
    `, [
      matched.id,
      matched.assigned_trainer_id,
      lockedSlotId,
      phone,
      date,
      time,
      name,
      companyName,
      domain,
      round,
      hrName,
      hrPhone,
      hrEmail,
    ])).rows[0]

    const dayRows = (await client.query(
      `SELECT * FROM placement_interviews WHERE interview_date = $1::date AND COALESCE(booking_status,'Booked') != 'Cancelled' ORDER BY interview_time ASC, id ASC`,
      [date],
    )).rows

    await client.query('COMMIT')

    const interviewId = `INT-${row.id}`
    const dailyCount = dayRows.length || 1

    void triggerInterviewScheduledEmail({
      interviewId,
      date,
      time,
      name,
      phone,
      candidateEmail: matched.candidate_email,
      companyName,
      domain,
      round,
      hrName,
      hrPhone,
      hrEmail,
      trainerName: matched.trainer_name,
      trainerEmail: matched.trainer_email,
      trainerPhone: matched.trainer_phone,
      dailyCount,
      dayRows,
    })

    void createAdminNotification({
      type: 'system',
      title: 'New Interview Booked',
      body: `${name} (${interviewId}) – ${companyName} with ${matched.trainer_name} (${time}) · Total on ${date}: ${dailyCount}`,
      link: '/interviews',
    })
    broadcastEvent('interview_created', { id: interviewId, name, companyName, round, trainerName: matched.trainer_name, dailyCount })

    res.status(201).json({
      id: interviewId,
      time,
      date,
      trainerName: matched.trainer_name,
      dailyCount,
      message: 'Interview slot booked successfully',
    })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

// POST /api/public/staff-applications — public external staff registration form
router.post('/staff-applications', async (req, res) => {
  await ensureStaffSchema()
  const b = req.body || {}
  const fullName = clean(b.name, 160)
  const email = clean(b.email, 190).toLowerCase()
  const phone = clean(b.phone, 30)
  const dob = clean(b.dob, 20)
  const gender = clean(b.gender, 20).toLowerCase()
  const address = clean(b.address, 500)
  const photo = typeof b.photo === 'string' && b.photo.startsWith('data:image/') ? b.photo : null
  const qualification = clean(b.qualification, 150)
  const institution = clean(b.institution, 190)
  const yearOfPassing = clean(b.yearOfPassing, 20)
  const percentage = clean(b.percentage, 30)
  const hasExperience = Boolean(b.hasExperience)
  let workExperiences = hasExperience ? sanitizeWorkExperiences(b.experiences) : []
  if (hasExperience && workExperiences.length === 0 && (b.previousCompany || b.previousRole || b.joiningDate || b.relievingDate)) {
    workExperiences = sanitizeWorkExperiences([{
      company: b.previousCompany,
      role: b.previousRole,
      joiningDate: b.joiningDate,
      relievingDate: b.relievingDate,
    }])
  }
  const experienceYears = hasExperience
    ? workExperiences.map((x) => `${x.joiningDate} to ${x.relievingDate}`).filter(Boolean).join(', ')
    : '0'
  const previousCompany = hasExperience ? workExperiences.map((x) => x.company).filter(Boolean).join(', ') : ''
  const previousRole = hasExperience ? workExperiences.map((x) => x.role).filter(Boolean).join(', ') : ''
  const specialization = clean(b.specialization, 150)
  const emergencyContactName = clean(b.emergencyContactName, 150)
  const emergencyContactPhone = clean(b.emergencyContactPhone, 30)
  const bankName = clean(b.bankName, 150)
  const bankAccountNo = clean(b.bankAccountNo, 60)
  const bankIfsc = clean(b.bankIfsc, 30).toUpperCase()
  const panNumber = clean(b.panNumber, 30).toUpperCase()
  const aadhaarNumber = clean(b.aadhaarNumber, 30)
  const documents = sanitizeStaffDocs(b.documents)

  if (!fullName || !email || !phone || !dob || !gender || !address || !qualification) {
    throw new HttpError(400, 'Please fill in all required personal and educational details.', 'VALIDATION_ERROR')
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Please enter a valid email address.', 'INVALID_EMAIL')
  }
  if (phone.replace(/\D/g, '').length < 10) {
    throw new HttpError(400, 'Please enter a valid 10-digit mobile number.', 'INVALID_PHONE')
  }
  if (hasExperience && (workExperiences.length === 0 || workExperiences.some((x) => !x.company || !x.role || !x.joiningDate || !x.relievingDate))) {
    throw new HttpError(400, 'Please enter company name, role, joining date, and relieving date for each work experience entry.', 'VALIDATION_ERROR')
  }
  if (hasExperience && workExperiences.some((x) => x.relievingDate < x.joiningDate)) {
    throw new HttpError(400, 'Relieving date cannot be earlier than joining date.', 'VALIDATION_ERROR')
  }
  if (!documents.resume || !documents.aadhaarDoc || !documents.panDoc || !documents.schoolCert || !documents.collegeCert) {
    throw new HttpError(
      400,
      'Please upload all mandatory documents: Resume, Aadhaar Card, PAN Card, Schooling Certificate, and College Certificate.',
      'VALIDATION_ERROR',
    )
  }

  const year = new Date().getFullYear()
  const seqRow = (await query(
    `INSERT INTO document_sequences (prefix, year, next_value)
     VALUES ('STFA', $1, 1)
     ON CONFLICT (prefix, year) DO UPDATE SET next_value = document_sequences.next_value + 1, updated_at = NOW()
     RETURNING next_value`,
    [year],
  ))[0]
  const applicationNo = `STFA-${year}-${seqRow.next_value.toString().padStart(4, '0')}`

  await query(`
    INSERT INTO staff_applications (
      application_no, full_name, email, phone, date_of_birth, gender, address, photo_url,
      qualification, institution, year_of_passing, percentage,
      has_experience, experience_years, previous_company, previous_role, specialization,
      emergency_contact_name, emergency_contact_phone,
      bank_name, bank_account_no, bank_ifsc, pan_number, aadhaar_number, documents, work_experiences, status
    )
    VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25::jsonb,$26::jsonb,'pending')
  `, [
    applicationNo, fullName, email, phone, dob, gender, address, photo,
    qualification, institution || null, yearOfPassing || null, percentage || null,
    hasExperience, experienceYears.slice(0, 30) || null, previousCompany.slice(0, 190) || null, previousRole.slice(0, 150) || null, specialization || null,
    emergencyContactName || null, emergencyContactPhone || null,
    bankName || null, bankAccountNo || null, bankIfsc || null, panNumber || null, aadhaarNumber || null,
    JSON.stringify(documents), JSON.stringify(workExperiences),
  ])

  void createAdminNotification({
    type: 'system',
    title: 'New Staff Application',
    body: `${fullName} (${applicationNo}) submitted staff registration`,
    link: '/staff',
  })
  broadcastEvent('staff_application_created', { id: applicationNo, name: fullName })

  res.status(201).json({
    id: applicationNo,
    message: 'Staff details submitted successfully. Admin will review and complete onboarding.',
  })
})

export default router
