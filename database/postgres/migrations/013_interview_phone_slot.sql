-- Migration 013: Add phone column to placement_interviews for candidate lookup & unique slot booking
ALTER TABLE placement_interviews
  ADD COLUMN IF NOT EXISTS phone VARCHAR(20);

CREATE INDEX IF NOT EXISTS idx_placement_interviews_slot
  ON placement_interviews (phone, interview_date, interview_time);
