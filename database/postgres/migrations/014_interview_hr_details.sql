-- Migration 014: Add HR contact details to placement_interviews
ALTER TABLE placement_interviews
  ADD COLUMN IF NOT EXISTS hr_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS hr_phone VARCHAR(20),
  ADD COLUMN IF NOT EXISTS hr_email VARCHAR(190);
