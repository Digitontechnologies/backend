import { query } from '../config/db.js'

let staffSchemaEnsured = false

export async function ensureStaffSchema() {
  if (staffSchemaEnsured) return

  await query(`
    ALTER TABLE staff
      ADD COLUMN IF NOT EXISTS date_of_birth DATE,
      ADD COLUMN IF NOT EXISTS gender VARCHAR(20),
      ADD COLUMN IF NOT EXISTS address TEXT,
      ADD COLUMN IF NOT EXISTS photo_url TEXT,
      ADD COLUMN IF NOT EXISTS qualification VARCHAR(150),
      ADD COLUMN IF NOT EXISTS institution VARCHAR(190),
      ADD COLUMN IF NOT EXISTS year_of_passing VARCHAR(20),
      ADD COLUMN IF NOT EXISTS percentage VARCHAR(30),
      ADD COLUMN IF NOT EXISTS experience_years VARCHAR(30),
      ADD COLUMN IF NOT EXISTS previous_company VARCHAR(190),
      ADD COLUMN IF NOT EXISTS previous_role VARCHAR(150),
      ADD COLUMN IF NOT EXISTS specialization VARCHAR(150),
      ADD COLUMN IF NOT EXISTS emergency_contact_name VARCHAR(150),
      ADD COLUMN IF NOT EXISTS emergency_contact_phone VARCHAR(30),
      ADD COLUMN IF NOT EXISTS bank_name VARCHAR(150),
      ADD COLUMN IF NOT EXISTS bank_account_no VARCHAR(60),
      ADD COLUMN IF NOT EXISTS bank_ifsc VARCHAR(30),
      ADD COLUMN IF NOT EXISTS pan_number VARCHAR(30),
      ADD COLUMN IF NOT EXISTS aadhaar_number VARCHAR(30),
      ADD COLUMN IF NOT EXISTS documents JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS work_experiences JSONB NOT NULL DEFAULT '[]'::jsonb
  `)

  await query(`
    CREATE TABLE IF NOT EXISTS staff_applications (
      id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      application_no    VARCHAR(40) NOT NULL UNIQUE,
      full_name         VARCHAR(160) NOT NULL,
      email             VARCHAR(190) NOT NULL,
      phone             VARCHAR(30) NOT NULL,
      date_of_birth     DATE,
      gender            VARCHAR(20),
      address           TEXT,
      photo_url         TEXT,
      qualification     VARCHAR(150),
      institution       VARCHAR(190),
      year_of_passing   VARCHAR(20),
      percentage        VARCHAR(30),
      has_experience    BOOLEAN NOT NULL DEFAULT FALSE,
      experience_years  VARCHAR(30),
      previous_company  VARCHAR(190),
      previous_role     VARCHAR(150),
      specialization    VARCHAR(150),
      emergency_contact_name  VARCHAR(150),
      emergency_contact_phone VARCHAR(30),
      bank_name         VARCHAR(150),
      bank_account_no   VARCHAR(60),
      bank_ifsc         VARCHAR(30),
      pan_number        VARCHAR(30),
      aadhaar_number    VARCHAR(30),
      documents         JSONB NOT NULL DEFAULT '{}'::jsonb,
      work_experiences  JSONB NOT NULL DEFAULT '[]'::jsonb,
      status            VARCHAR(30) NOT NULL DEFAULT 'pending',
      approved_staff_id BIGINT REFERENCES staff(id) ON DELETE SET NULL,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)

  await query(`
    ALTER TABLE staff_applications
      ADD COLUMN IF NOT EXISTS emergency_contact_name VARCHAR(150),
      ADD COLUMN IF NOT EXISTS emergency_contact_phone VARCHAR(30),
      ADD COLUMN IF NOT EXISTS bank_name VARCHAR(150),
      ADD COLUMN IF NOT EXISTS bank_account_no VARCHAR(60),
      ADD COLUMN IF NOT EXISTS bank_ifsc VARCHAR(30),
      ADD COLUMN IF NOT EXISTS pan_number VARCHAR(30),
      ADD COLUMN IF NOT EXISTS aadhaar_number VARCHAR(30),
      ADD COLUMN IF NOT EXISTS documents JSONB NOT NULL DEFAULT '{}'::jsonb,
      ADD COLUMN IF NOT EXISTS work_experiences JSONB NOT NULL DEFAULT '[]'::jsonb
  `)

  staffSchemaEnsured = true
}

const DOC_KEYS = ['resume', 'aadhaarDoc', 'panDoc', 'schoolCert', 'collegeCert', 'educationCert', 'experienceLetter', 'bankPassbook']

export function sanitizeStaffDocs(raw) {
  if (!raw || typeof raw !== 'object') return {}
  const out = {}
  for (const k of DOC_KEYS) {
    const item = raw[k]
    if (
      item &&
      typeof item === 'object' &&
      typeof item.dataUrl === 'string' &&
      /^data:(image\/[a-zA-Z0-9.+-]+|application\/pdf);base64,/.test(item.dataUrl)
    ) {
      out[k] = {
        name: String(item.name || `${k}`).slice(0, 140),
        dataUrl: item.dataUrl,
      }
    }
  }
  return out
}

export function sanitizeWorkExperiences(raw) {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => ({
      company: String(item?.company || '').trim().slice(0, 190),
      role: String(item?.role || '').trim().slice(0, 150),
      joiningDate: String(item?.joiningDate || '').trim().slice(0, 20),
      relievingDate: String(item?.relievingDate || '').trim().slice(0, 20),
    }))
    .filter((item) => item.company || item.role || item.joiningDate || item.relievingDate)
}
