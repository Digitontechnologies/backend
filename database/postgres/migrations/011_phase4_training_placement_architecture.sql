-- Migration 011 (Phase 4): Training & Placement DB Architecture
-- 1. Add program_type & placement_target_role to students
ALTER TABLE students
  ADD COLUMN IF NOT EXISTS program_type TEXT NOT NULL DEFAULT 'TRAINING',
  ADD COLUMN IF NOT EXISTS placement_target_role VARCHAR(150);

UPDATE students
   SET program_type = CASE WHEN UPPER(COALESCE(purpose, 'TRAINING')) = 'PLACEMENT' THEN 'PLACEMENT' ELSE 'TRAINING' END
 WHERE program_type IS DISTINCT FROM CASE WHEN UPPER(COALESCE(purpose, 'TRAINING')) = 'PLACEMENT' THEN 'PLACEMENT' ELSE 'TRAINING' END;

UPDATE students
   SET placement_target_role = placement_role
 WHERE placement_target_role IS NULL AND placement_role IS NOT NULL;

ALTER TABLE students DROP CONSTRAINT IF EXISTS students_program_type_check;
ALTER TABLE students
  ADD CONSTRAINT students_program_type_check CHECK (program_type IN ('TRAINING', 'PLACEMENT'));

-- 2. Separate Placement Fee Accounts (no Training enrollment required)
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
);

CREATE INDEX IF NOT EXISTS idx_placement_fee_status ON placement_fee_accounts (status);

-- 3. Link payments optionally to placement_fee_accounts
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS placement_account_id INTEGER REFERENCES placement_fee_accounts (id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_payments_placement_account ON payments (placement_account_id);

-- 4. Safely backfill any historical PLACEMENT enrollments into placement_fee_accounts
INSERT INTO placement_fee_accounts (student_id, total_fee, discount_amount, amount_paid, due_date, status, notes)
SELECT e.student_id,
       e.total_fee,
       e.discount_amount,
       COALESCE((SELECT SUM(i.amount_paid) FROM student_fee_installments i WHERE i.enrollment_id = e.id), 0),
       (SELECT MAX(i.due_date) FROM student_fee_installments i WHERE i.enrollment_id = e.id),
       CASE
         WHEN GREATEST(0, e.total_fee - e.discount_amount) <= COALESCE((SELECT SUM(i.amount_paid) FROM student_fee_installments i WHERE i.enrollment_id = e.id), 0) THEN 'paid'
         WHEN COALESCE((SELECT SUM(i.amount_paid) FROM student_fee_installments i WHERE i.enrollment_id = e.id), 0) > 0 THEN 'partial'
         ELSE 'pending'
       END,
       'Migrated from legacy placement enrollment'
  FROM enrollments e
  JOIN students s ON s.id = e.student_id
 WHERE s.program_type = 'PLACEMENT'
   AND NOT EXISTS (SELECT 1 FROM placement_fee_accounts pfa WHERE pfa.student_id = e.student_id)
ON CONFLICT (student_id) DO NOTHING;
