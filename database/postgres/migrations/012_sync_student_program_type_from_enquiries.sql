-- Migration 012: Safely sync program_type & placement_target_role from linked enquiries
-- Preserves all student IDs, payment history, receipts, and invoices.
UPDATE students s
   SET purpose = 'PLACEMENT',
       program_type = 'PLACEMENT',
       placement_target_role = COALESCE(NULLIF(TRIM(s.placement_target_role), ''), NULLIF(TRIM(s.placement_role), ''), eq.placement_target_role, eq.course_interest),
       placement_role = COALESCE(NULLIF(TRIM(s.placement_role), ''), eq.placement_target_role, eq.course_interest)
  FROM enquiries eq
 WHERE eq.converted_student_id = s.id
   AND UPPER(COALESCE(eq.purpose, '')) = 'PLACEMENT'
   AND (s.program_type IS DISTINCT FROM 'PLACEMENT' OR s.purpose IS DISTINCT FROM 'PLACEMENT');

-- Ensure any PLACEMENT student with a legacy enrollment and no placement_fee_accounts row is linked safely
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
       'Synced from legacy placement enrollment'
  FROM enrollments e
  JOIN students s ON s.id = e.student_id
 WHERE s.program_type = 'PLACEMENT'
   AND NOT EXISTS (SELECT 1 FROM placement_fee_accounts pfa WHERE pfa.student_id = e.student_id)
ON CONFLICT (student_id) DO NOTHING;
