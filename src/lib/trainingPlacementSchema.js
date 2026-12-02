import { query } from '../config/db.js'

let ensured = false

/**
 * Idempotently extends `students`, `enrollments`, and creates `placement_interviews`
 * to support separate Training and Placement student management without touching existing data.
 */
export async function ensureTrainingPlacementSchema() {
  if (ensured) return

  await query(`
    ALTER TABLE students
      ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'TRAINING',
      ADD COLUMN IF NOT EXISTS program_type TEXT NOT NULL DEFAULT 'TRAINING',
      ADD COLUMN IF NOT EXISTS qualification VARCHAR(120),
      ADD COLUMN IF NOT EXISTS department VARCHAR(120),
      ADD COLUMN IF NOT EXISTS institution VARCHAR(190),
      ADD COLUMN IF NOT EXISTS year_of_passing VARCHAR(20),
      ADD COLUMN IF NOT EXISTS percentage VARCHAR(20),
      ADD COLUMN IF NOT EXISTS experience_years VARCHAR(30),
      ADD COLUMN IF NOT EXISTS company_name VARCHAR(150),
      ADD COLUMN IF NOT EXISTS assigned_trainer VARCHAR(120),
      ADD COLUMN IF NOT EXISTS assigned_trainer_id INTEGER REFERENCES staff (id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS training_status VARCHAR(40) NOT NULL DEFAULT 'Ongoing',
      ADD COLUMN IF NOT EXISTS placement_role VARCHAR(150),
      ADD COLUMN IF NOT EXISTS placement_target_role VARCHAR(150),
      ADD COLUMN IF NOT EXISTS placement_status VARCHAR(40) NOT NULL DEFAULT 'In Progress'
  `)

  await query(`ALTER TABLE students DROP CONSTRAINT IF EXISTS students_purpose_check`)
  await query(`
    ALTER TABLE students
      ADD CONSTRAINT students_purpose_check CHECK (purpose IN ('TRAINING', 'PLACEMENT'))
  `)
  await query(`ALTER TABLE students DROP CONSTRAINT IF EXISTS students_program_type_check`)
  await query(`
    ALTER TABLE students
      ADD CONSTRAINT students_program_type_check CHECK (program_type IN ('TRAINING', 'PLACEMENT'))
  `)
  await query(`
    UPDATE students
       SET program_type = CASE WHEN UPPER(COALESCE(purpose, 'TRAINING')) = 'PLACEMENT' THEN 'PLACEMENT' ELSE 'TRAINING' END
     WHERE program_type IS DISTINCT FROM CASE WHEN UPPER(COALESCE(purpose, 'TRAINING')) = 'PLACEMENT' THEN 'PLACEMENT' ELSE 'TRAINING' END
  `)
  await query(`
    UPDATE students
       SET placement_target_role = placement_role
     WHERE placement_target_role IS NULL AND placement_role IS NOT NULL
  `)

  // Allow Placement enrollments without requiring course_id / batch_id (backward compat)
  await query(`ALTER TABLE enrollments ALTER COLUMN course_id DROP NOT NULL`)
  await query(`ALTER TABLE enrollments ALTER COLUMN batch_id DROP NOT NULL`)

  await query(`
    CREATE TABLE IF NOT EXISTS placement_fee_accounts (
      id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      student_id      INTEGER NOT NULL REFERENCES students (id) ON DELETE CASCADE,
      total_fee       NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (total_fee >= 0),
      discount_amount NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (discount_amount >= 0),
      amount_paid     NUMERIC(14,2) NOT NULL DEFAULT 0.00 CHECK (amount_paid >= 0),
      due_date        DATE,
      status          TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'partial', 'paid', 'overdue', 'cancelled')),
      notes           VARCHAR(500),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_placement_fee_student UNIQUE (student_id)
    )
  `)
  await query(`CREATE INDEX IF NOT EXISTS idx_placement_fee_status ON placement_fee_accounts (status)`)

  await query(`
    ALTER TABLE payments
      ADD COLUMN IF NOT EXISTS placement_account_id INTEGER REFERENCES placement_fee_accounts (id) ON DELETE SET NULL
  `)
  await query(`CREATE INDEX IF NOT EXISTS idx_payments_placement_account ON payments (placement_account_id)`)

  await query(`
    CREATE TABLE IF NOT EXISTS placement_interviews (
      id              INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      student_id      INTEGER REFERENCES students (id) ON DELETE CASCADE,
      interview_date  DATE NOT NULL,
      interview_time  VARCHAR(30) NOT NULL,
      candidate_name  VARCHAR(150) NOT NULL,
      company_name    VARCHAR(190) NOT NULL,
      domain          VARCHAR(150) NOT NULL,
      round           VARCHAR(80)  NOT NULL,
      feedback        TEXT,
      signature       VARCHAR(120),
      phone           VARCHAR(20),
      hr_name         VARCHAR(150),
      hr_phone        VARCHAR(20),
      hr_email        VARCHAR(190),
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  await query(`ALTER TABLE placement_interviews ADD COLUMN IF NOT EXISTS phone VARCHAR(20)`)
  await query(`ALTER TABLE placement_interviews ADD COLUMN IF NOT EXISTS hr_name VARCHAR(150)`)
  await query(`ALTER TABLE placement_interviews ADD COLUMN IF NOT EXISTS hr_phone VARCHAR(20)`)
  await query(`ALTER TABLE placement_interviews ADD COLUMN IF NOT EXISTS hr_email VARCHAR(190)`)
  await query(`ALTER TABLE staff ADD COLUMN IF NOT EXISTS specialization VARCHAR(150)`)
  await query(`
    CREATE TABLE IF NOT EXISTS trainer_slots (
      id                 INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      trainer_id         INTEGER NOT NULL REFERENCES staff (id) ON DELETE CASCADE,
      slot_date          DATE    NOT NULL,
      start_time         VARCHAR(10) NOT NULL,
      end_time           VARCHAR(10) NOT NULL,
      slot_duration_mins SMALLINT NOT NULL DEFAULT 30 CHECK (slot_duration_mins > 0),
      max_capacity       SMALLINT NOT NULL DEFAULT 1 CHECK (max_capacity >= 1),
      booked_count       SMALLINT NOT NULL DEFAULT 0 CHECK (booked_count >= 0),
      is_active          BOOLEAN  NOT NULL DEFAULT TRUE,
      created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT uq_trainer_slot UNIQUE (trainer_id, slot_date, start_time, end_time)
    )
  `)
  await query(`CREATE INDEX IF NOT EXISTS idx_trainer_slots_trainer_date ON trainer_slots (trainer_id, slot_date, is_active)`)
  await query(`
    ALTER TABLE placement_interviews
      ADD COLUMN IF NOT EXISTS trainer_id INTEGER REFERENCES staff (id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS slot_id INTEGER REFERENCES trainer_slots (id) ON DELETE SET NULL,
      ADD COLUMN IF NOT EXISTS booking_status VARCHAR(30) NOT NULL DEFAULT 'Booked'
  `)
  await query(`CREATE INDEX IF NOT EXISTS idx_placement_interviews_student ON placement_interviews (student_id)`)
  await query(`CREATE INDEX IF NOT EXISTS idx_placement_interviews_date ON placement_interviews (interview_date DESC)`)
  await query(`CREATE INDEX IF NOT EXISTS idx_placement_interviews_slot ON placement_interviews (phone, interview_date, interview_time)`)
  await query(`CREATE INDEX IF NOT EXISTS idx_placement_interviews_trainer ON placement_interviews (trainer_id, interview_date)`)

  ensured = true
}
