import crypto from 'node:crypto'
import { Router } from 'express'
import bcrypt from 'bcryptjs'
import { query, pool } from '../config/db.js'
import { HttpError } from '../middleware/errorHandler.js'
import { ensureStaffSchema, sanitizeStaffDocs, sanitizeWorkExperiences } from '../lib/staffSchema.js'

const router = Router()
const titleCase = (s) => s ? s.charAt(0).toUpperCase() + s.slice(1) : s
const formatDesignation = (d) =>
  (d || '')
    .replace(/_/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.toLowerCase() === 'hr' ? 'HR' : titleCase(w.toLowerCase())))
    .join(' ')

function mapDesignationToRole(designation) {
  const d = (designation || '').toLowerCase()
  if (d.includes('admin') && !d.includes('system')) return 'admin'
  if (d.includes('accountant')) return 'accountant'
  if (d.includes('trainer') || d.includes('instructor') || d.includes('lab')) return 'instructor'
  return 'receptionist'
}

function shape(r) {
  return {
    id: r.staff_no,
    name: [r.first_name, r.last_name].filter(Boolean).join(' '),
    email: r.email,
    phone: r.phone,
    role: formatDesignation(r.designation),
    department: titleCase(r.department),
    salary: Number(r.monthly_salary),
    joinDate: r.join_date?.toISOString?.().slice(0, 10) ?? String(r.join_date || '').slice(0, 10),
    dob: r.date_of_birth?.toISOString?.().slice(0, 10) ?? String(r.date_of_birth || '').slice(0, 10),
    gender: titleCase(r.gender || ''),
    address: r.address || '',
    photo: r.photo_url || '',
    qualification: r.qualification || '',
    institution: r.institution || '',
    yearOfPassing: r.year_of_passing || '',
    percentage: r.percentage || '',
    experienceYears: r.experience_years || '',
    previousCompany: r.previous_company || '',
    previousRole: r.previous_role || '',
    specialization: r.specialization || '',
    emergencyContactName: r.emergency_contact_name || '',
    emergencyContactPhone: r.emergency_contact_phone || '',
    bankName: r.bank_name || '',
    bankAccountNo: r.bank_account_no || '',
    bankIfsc: r.bank_ifsc || '',
    panNumber: r.pan_number || '',
    aadhaarNumber: r.aadhaar_number || '',
    documents: r.documents && typeof r.documents === 'object' ? r.documents : {},
    experiences: Array.isArray(r.work_experiences) ? r.work_experiences : [],
    status: titleCase(r.status?.replace('_', ' ')),
    userId: r.user_id ?? null,
    _dbId: r.id,
  }
}

function shapeApp(r) {
  return {
    id: r.application_no,
    name: r.full_name || '',
    email: r.email || '',
    phone: r.phone || '',
    dob: r.date_of_birth?.toISOString?.().slice(0, 10) ?? String(r.date_of_birth || '').slice(0, 10),
    gender: titleCase(r.gender || ''),
    address: r.address || '',
    photo: r.photo_url || '',
    qualification: r.qualification || '',
    institution: r.institution || '',
    yearOfPassing: r.year_of_passing || '',
    percentage: r.percentage || '',
    hasExperience: Boolean(r.has_experience),
    experienceYears: r.experience_years || '',
    previousCompany: r.previous_company || '',
    previousRole: r.previous_role || '',
    specialization: r.specialization || '',
    emergencyContactName: r.emergency_contact_name || '',
    emergencyContactPhone: r.emergency_contact_phone || '',
    bankName: r.bank_name || '',
    bankAccountNo: r.bank_account_no || '',
    bankIfsc: r.bank_ifsc || '',
    panNumber: r.pan_number || '',
    aadhaarNumber: r.aadhaar_number || '',
    documents: r.documents && typeof r.documents === 'object' ? r.documents : {},
    experiences: Array.isArray(r.work_experiences) ? r.work_experiences : [],
    status: titleCase(r.status || 'pending'),
    createdAt: r.created_at?.toISOString?.().slice(0, 10) ?? String(r.created_at || '').slice(0, 10),
  }
}

const LIST_SQL = `
  SELECT * FROM staff WHERE deleted_at IS NULL ORDER BY created_at DESC
`

router.get('/applications', async (_req, res) => {
  await ensureStaffSchema()
  const rows = await query(`SELECT * FROM staff_applications ORDER BY created_at DESC`)
  res.json(rows.map(shapeApp))
})

router.post('/applications/:id/approve', async (req, res) => {
  await ensureStaffSchema()
  const b = req.body || {}
  const appNo = req.params.id
  const designation = (b.role || 'trainer').toLowerCase().replace(/\s+/g, '_')
  const status = (b.status || 'active').toLowerCase().replace(/\s+/g, '_')
  const department = (b.department || 'technology').toLowerCase()
  const salary = Number(b.salary || 0)
  const joinDate = b.joinDate || new Date().toISOString().slice(0, 10)
  const roleName = mapDesignationToRole(b.role)

  if (!salary || salary <= 0) {
    throw new HttpError(400, 'Monthly salary must be greater than 0.', 'VALIDATION_ERROR')
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const appRow = (await client.query(`SELECT * FROM staff_applications WHERE application_no = $1 FOR UPDATE`, [appNo])).rows[0]
    if (!appRow) throw new HttpError(404, 'Staff application not found', 'NOT_FOUND')
    if (appRow.status === 'approved') throw new HttpError(409, 'Application already approved', 'ALREADY_APPROVED')

    const fullName = (b.name || appRow.full_name || '').trim()
    const parts = fullName.split(/\s+/)
    const firstName = parts[0] || ''
    const lastName = parts.slice(1).join(' ') || null
    const email = (b.email || appRow.email || '').trim().toLowerCase()
    const phone = (b.phone || appRow.phone || '').trim()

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
        [fullName, email, phone || null, hash, status !== 'inactive'],
      )).rows[0]
      userId = uRow.id
    }

    await client.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1, r.id FROM roles r WHERE r.name = $2
       ON CONFLICT (user_id, role_id) DO NOTHING`,
      [userId, roleName],
    )

    const year = new Date().getFullYear()
    const seqRow = (await client.query(
      `INSERT INTO document_sequences (prefix, year, next_value)
       VALUES ('STF', $1, 1)
       ON CONFLICT (prefix, year) DO UPDATE SET next_value = document_sequences.next_value + 1, updated_at = NOW()
       RETURNING next_value`,
      [year],
    )).rows[0]
    const staffNo = `STF-${year}-${seqRow.next_value.toString().padStart(4, '0')}`

    const sRow = (await client.query(`
      INSERT INTO staff (
        staff_no, user_id, first_name, last_name, email, phone,
        designation, department, monthly_salary, join_date, status,
        date_of_birth, gender, address, photo_url,
        qualification, institution, year_of_passing, percentage,
        experience_years, previous_company, previous_role, specialization,
        emergency_contact_name, emergency_contact_phone,
        bank_name, bank_account_no, bank_ifsc, pan_number, aadhaar_number, documents, work_experiences
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31::jsonb,$32::jsonb)
      RETURNING id
    `, [
      staffNo, userId, firstName, lastName, email, phone,
      designation, department, salary, joinDate, status,
      b.dob || appRow.date_of_birth || null,
      (b.gender || appRow.gender || '').toLowerCase() || null,
      b.address ?? appRow.address ?? null,
      b.photo ?? appRow.photo_url ?? null,
      b.qualification ?? appRow.qualification ?? null,
      b.institution ?? appRow.institution ?? null,
      b.yearOfPassing ?? appRow.year_of_passing ?? null,
      b.percentage ?? appRow.percentage ?? null,
      b.experienceYears ?? appRow.experience_years ?? null,
      b.previousCompany ?? appRow.previous_company ?? null,
      b.previousRole ?? appRow.previous_role ?? null,
      b.specialization ?? appRow.specialization ?? null,
      b.emergencyContactName ?? appRow.emergency_contact_name ?? null,
      b.emergencyContactPhone ?? appRow.emergency_contact_phone ?? null,
      b.bankName ?? appRow.bank_name ?? null,
      b.bankAccountNo ?? appRow.bank_account_no ?? null,
      b.bankIfsc ?? appRow.bank_ifsc ?? null,
      b.panNumber ?? appRow.pan_number ?? null,
      b.aadhaarNumber ?? appRow.aadhaar_number ?? null,
      JSON.stringify(b.documents ? sanitizeStaffDocs(b.documents) : (appRow.documents || {})),
      JSON.stringify(b.experiences ? sanitizeWorkExperiences(b.experiences) : (appRow.work_experiences || [])),
    ])).rows[0]

    await client.query(
      `UPDATE staff_applications SET status = 'approved', approved_staff_id = $1, updated_at = NOW() WHERE id = $2`,
      [sRow.id, appRow.id],
    )

    await client.query('COMMIT')
    res.status(201).json({ id: staffNo, userId, _dbId: sRow.id })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

router.put('/applications/:id/reject', async (req, res) => {
  await ensureStaffSchema()
  const rows = await query(
    `UPDATE staff_applications SET status = 'rejected', updated_at = NOW() WHERE application_no = $1 RETURNING id`,
    [req.params.id],
  )
  if (!rows.length) throw new HttpError(404, 'Staff application not found', 'NOT_FOUND')
  res.json({ ok: true })
})

router.get('/', async (_req, res) => {
  await ensureStaffSchema()
  const rows = await query(LIST_SQL)
  res.json(rows.map(shape))
})

router.get('/:id', async (req, res) => {
  await ensureStaffSchema()
  const rows = await query(`SELECT * FROM staff WHERE staff_no = $1 AND deleted_at IS NULL`, [req.params.id])
  if (!rows.length) throw new HttpError(404, 'Staff not found', 'NOT_FOUND')
  res.json(shape(rows[0]))
})

router.post('/', async (req, res) => {
  await ensureStaffSchema()
  const b = req.body
  const fullName = (b.name || '').trim()
  const parts = fullName.split(/\s+/)
  const firstName = parts[0] || ''
  const lastName = parts.slice(1).join(' ') || null
  const email = (b.email || '').trim().toLowerCase()
  const designation = (b.role || 'trainer').toLowerCase().replace(/\s+/g, '_')
  const status = (b.status || 'active').toLowerCase().replace(/\s+/g, '_')
  const roleName = mapDesignationToRole(b.role)

  const client = await pool.connect()
  try {
    await client.query('BEGIN')

    // 1. Create or find linked user account in `users`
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

    // 2. Assign role in `user_roles`
    await client.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1, r.id FROM roles r WHERE r.name = $2
       ON CONFLICT (user_id, role_id) DO NOTHING`,
      [userId, roleName],
    )

    // 3. Generate staff_no
    const year = new Date().getFullYear()
    const seqRow = (await client.query(
      `INSERT INTO document_sequences (prefix, year, next_value)
       VALUES ('STF', $1, 1)
       ON CONFLICT (prefix, year) DO UPDATE SET next_value = document_sequences.next_value + 1, updated_at = NOW()
       RETURNING next_value`,
      [year],
    )).rows[0]
    const staffNo = `STF-${year}-${seqRow.next_value.toString().padStart(4, '0')}`

    // 4. Insert staff linked to `user_id`
    const row = (await client.query(`
      INSERT INTO staff (
        staff_no, user_id, first_name, last_name, email, phone,
        designation, department, monthly_salary, join_date, status,
        date_of_birth, gender, address, photo_url,
        qualification, institution, year_of_passing, percentage,
        experience_years, previous_company, previous_role, specialization,
        emergency_contact_name, emergency_contact_phone,
        bank_name, bank_account_no, bank_ifsc, pan_number, aadhaar_number, documents
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31::jsonb)
      RETURNING id
    `, [
      staffNo, userId, firstName, lastName,
      email, b.phone, designation,
      (b.department || '').toLowerCase(),
      Number(b.salary || 0),
      b.joinDate, status,
      b.dob || null,
      b.gender ? String(b.gender).trim().toLowerCase() : null,
      b.address ? String(b.address).trim() : null,
      b.photo || null,
      b.qualification || null,
      b.institution || null,
      b.yearOfPassing || null,
      b.percentage || null,
      b.experienceYears || null,
      b.previousCompany || null,
      b.previousRole || null,
      b.specialization || null,
      b.emergencyContactName || null,
      b.emergencyContactPhone || null,
      b.bankName || null,
      b.bankAccountNo || null,
      b.bankIfsc ? String(b.bankIfsc).trim().toUpperCase() : null,
      b.panNumber ? String(b.panNumber).trim().toUpperCase() : null,
      b.aadhaarNumber || null,
      JSON.stringify(sanitizeStaffDocs(b.documents)),
    ])).rows[0]

    await client.query('COMMIT')
    res.status(201).json({ id: staffNo, userId, _dbId: row.id })
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
})

router.put('/:id', async (req, res) => {
  await ensureStaffSchema()
  const b = req.body
  const fullName = (b.name || '').trim()
  const parts = fullName.split(/\s+/)
  const firstName = parts[0] || ''
  const lastName = parts.slice(1).join(' ') || null
  const email = (b.email || '').trim().toLowerCase()
  const designation = (b.role || 'trainer').toLowerCase().replace(/\s+/g, '_')
  const status = (b.status || 'active').toLowerCase().replace(/\s+/g, '_')
  const roleName = mapDesignationToRole(b.role)

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = (await client.query(`
      UPDATE staff SET first_name=$1, last_name=$2, email=$3, phone=$4,
             designation=$5, department=$6, monthly_salary=$7, join_date=$8, status=$9,
             date_of_birth=$10, gender=$11, address=$12, photo_url=$13,
             qualification=$14, institution=$15, year_of_passing=$16, percentage=$17,
             experience_years=$18, previous_company=$19, previous_role=$20, specialization=$21,
             emergency_contact_name=$22, emergency_contact_phone=$23,
             bank_name=$24, bank_account_no=$25, bank_ifsc=$26, pan_number=$27, aadhaar_number=$28
       WHERE staff_no=$29 AND deleted_at IS NULL
       RETURNING id, user_id
    `, [
      firstName, lastName, email, b.phone, designation,
      (b.department || '').toLowerCase(),
      Number(b.salary || 0), b.joinDate, status,
      b.dob || null,
      b.gender ? String(b.gender).trim().toLowerCase() : null,
      b.address ? String(b.address).trim() : null,
      b.photo || null,
      b.qualification || null,
      b.institution || null,
      b.yearOfPassing || null,
      b.percentage || null,
      b.experienceYears || null,
      b.previousCompany || null,
      b.previousRole || null,
      b.specialization || null,
      b.emergencyContactName || null,
      b.emergencyContactPhone || null,
      b.bankName || null,
      b.bankAccountNo || null,
      b.bankIfsc ? String(b.bankIfsc).trim().toUpperCase() : null,
      b.panNumber ? String(b.panNumber).trim().toUpperCase() : null,
      b.aadhaarNumber || null,
      req.params.id,
    ])).rows

    if (!result.length) {
      await client.query('ROLLBACK')
      throw new HttpError(404, 'Staff not found', 'NOT_FOUND')
    }

    const userId = result[0].user_id
    if (userId) {
      await client.query(
        `UPDATE users SET full_name = $1, email = $2, phone = $3, is_active = $4 WHERE id = $5`,
        [fullName, email, b.phone || null, status !== 'inactive', userId],
      )
      await client.query(`DELETE FROM user_roles WHERE user_id = $1`, [userId])
      await client.query(
        `INSERT INTO user_roles (user_id, role_id)
         SELECT $1, r.id FROM roles r WHERE r.name = $2
         ON CONFLICT DO NOTHING`,
        [userId, roleName],
      )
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

router.delete('/:id', async (req, res) => {
  await ensureStaffSchema()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const found = (await client.query(
      `SELECT id, user_id, email FROM staff WHERE staff_no = $1 FOR UPDATE`,
      [req.params.id],
    )).rows[0]
    if (!found) {
      await client.query('ROLLBACK')
      throw new HttpError(404, 'Employee not found', 'NOT_FOUND')
    }

    await client.query(`UPDATE students SET assigned_trainer_id = NULL, assigned_trainer = NULL WHERE assigned_trainer_id = $1`, [found.id])
    await client.query(`UPDATE placement_interviews SET trainer_id = NULL WHERE trainer_id = $1`, [found.id])
    await client.query(`DELETE FROM trainer_slots WHERE trainer_id = $1`, [found.id])
    await client.query(`DELETE FROM staff_attendance WHERE staff_id = $1`, [found.id])
    await client.query(`DELETE FROM staff_applications WHERE approved_staff_id = $1 OR LOWER(email) = LOWER($2)`, [found.id, found.email || ''])
    await client.query(`DELETE FROM staff WHERE id = $1`, [found.id])

    if (found.user_id) {
      const isAdminOrStudent = (await client.query(
        `SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1 AND r.name = 'admin'
         UNION ALL
         SELECT 1 FROM students WHERE user_id = $1 AND deleted_at IS NULL LIMIT 1`,
        [found.user_id],
      )).rows[0]
      if (!isAdminOrStudent) {
        await client.query(`DELETE FROM user_roles WHERE user_id = $1`, [found.user_id])
        await client.query(`DELETE FROM users WHERE id = $1`, [found.user_id])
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

export default router
