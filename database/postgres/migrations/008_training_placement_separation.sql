-- backend/database/postgres/migrations/008_training_placement_separation.sql
-- Separates Training Students and Placement Students and adds Placement Interview register.

ALTER TABLE students
  ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'TRAINING',
  ADD COLUMN IF NOT EXISTS qualification VARCHAR(120),
  ADD COLUMN IF NOT EXISTS department VARCHAR(120),
  ADD COLUMN IF NOT EXISTS institution VARCHAR(190),
  ADD COLUMN IF NOT EXISTS year_of_passing VARCHAR(20),
  ADD COLUMN IF NOT EXISTS percentage VARCHAR(20),
  ADD COLUMN IF NOT EXISTS experience_years VARCHAR(30),
  ADD COLUMN IF NOT EXISTS company_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS assigned_trainer VARCHAR(120),
  ADD COLUMN IF NOT EXISTS training_status VARCHAR(40) NOT NULL DEFAULT 'Ongoing',
  ADD COLUMN IF NOT EXISTS placement_role VARCHAR(150),
  ADD COLUMN IF NOT EXISTS placement_status VARCHAR(40) NOT NULL DEFAULT 'Active';

ALTER TABLE students DROP CONSTRAINT IF EXISTS students_purpose_check;
ALTER TABLE students
  ADD CONSTRAINT students_purpose_check CHECK (purpose IN ('TRAINING', 'PLACEMENT'));

ALTER TABLE enrollments ALTER COLUMN course_id DROP NOT NULL;
ALTER TABLE enrollments ALTER COLUMN batch_id DROP NOT NULL;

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
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_placement_interviews_student ON placement_interviews (student_id);
CREATE INDEX IF NOT EXISTS idx_placement_interviews_date ON placement_interviews (interview_date DESC);
