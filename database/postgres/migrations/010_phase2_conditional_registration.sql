-- Migration 010 (Phase 2): Add placement_target_role to enquiries for conditional registration
ALTER TABLE enquiries
  ADD COLUMN IF NOT EXISTS placement_target_role VARCHAR(150);
