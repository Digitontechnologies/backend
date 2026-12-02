-- Migration 015: Multi-Trainer Interview Management & Slot Availability
-- Backward-compatible; preserves all existing staff, student, and interview records.

ALTER TABLE staff
  ADD COLUMN IF NOT EXISTS specialization VARCHAR(150);

ALTER TABLE students
  ADD COLUMN IF NOT EXISTS assigned_trainer_id INTEGER REFERENCES staff (id) ON DELETE SET NULL;

-- Backfill assigned_trainer_id where assigned_trainer text matches an existing staff member
UPDATE students s
   SET assigned_trainer_id = st.id
  FROM staff st
 WHERE s.assigned_trainer_id IS NULL
   AND s.assigned_trainer IS NOT NULL
   AND LOWER(TRIM(s.assigned_trainer)) = LOWER(TRIM(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')))
   AND st.deleted_at IS NULL;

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
);

CREATE INDEX IF NOT EXISTS idx_trainer_slots_trainer_date
  ON trainer_slots (trainer_id, slot_date, is_active);

ALTER TABLE placement_interviews
  ADD COLUMN IF NOT EXISTS trainer_id INTEGER REFERENCES staff (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS slot_id INTEGER REFERENCES trainer_slots (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS booking_status VARCHAR(30) NOT NULL DEFAULT 'Booked';

CREATE INDEX IF NOT EXISTS idx_placement_interviews_trainer
  ON placement_interviews (trainer_id, interview_date);
CREATE INDEX IF NOT EXISTS idx_placement_interviews_slot_id
  ON placement_interviews (slot_id);
