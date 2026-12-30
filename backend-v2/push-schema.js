const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '.env') });
const { Client } = require('pg');

const DB_URL = process.env.DATABASE_URL || 'postgresql://medcare:medcare_dev_password@localhost:5432/medcare_db';
const DB_SSL = process.env.DATABASE_SSL || 'auto';
let hasErrors = false;

function resolvePgSsl() {
  if (DB_SSL === 'disable') return false;
  if (/[?&]sslmode=(verify-ca|verify-full)/i.test(DB_URL)) {
    return { rejectUnauthorized: true };
  }
  if (DB_SSL === 'require') return { rejectUnauthorized: false };
  if (/[?&]sslmode=(require|no-verify)/i.test(DB_URL)) {
    return { rejectUnauthorized: false };
  }
  return false;
}

async function run(client, label, sql) {
  try {
    await client.query(sql);
    console.log(`  ✅ ${label}`);
  } catch (e) {
    if (e.message.includes('already exists')) {
      console.log(`  ℹ️  ${label} (already exists)`);
    } else {
      hasErrors = true;
      console.error(`  ❌ ${label}: ${e.message}`);
    }
  }
}

async function main() {
  const ssl = resolvePgSsl();
  const client = new Client({ connectionString: DB_URL, ...(ssl ? { ssl } : {}) });
  await client.connect();
  console.log('✅ Connected to medcare_db\n');

  console.log('→ Creating ENUM types...');
  await run(client, 'disease_severity', `CREATE TYPE "disease_severity" AS ENUM('Mild','Moderate','Severe','Chronic')`);
  await run(client, 'user_role',        `CREATE TYPE "user_role" AS ENUM('patient','caregiver','doctor','hospital_admin')`);
  await run(client, 'adherence_status', `CREATE TYPE "adherence_status" AS ENUM('taken','missed','pending','skipped')`);
  await run(client, 'confirmation_method', `CREATE TYPE "confirmation_method" AS ENUM('nfc','manual','barcode','voice','caregiver_override')`);
  await run(client, 'criticality',      `CREATE TYPE "criticality" AS ENUM('low','medium','high','critical')`);
  await run(client, 'meal_relation',    `CREATE TYPE "meal_relation" AS ENUM('Before Meal','After Meal','With Meal','Empty Stomach','Anytime')`);
  await run(client, 'time_slot',        `CREATE TYPE "time_slot" AS ENUM('Morning','Afternoon','Evening','Night')`);
  await run(client, 'alert_severity',   `CREATE TYPE "alert_severity" AS ENUM('LOW','MEDIUM','HIGH','CRITICAL')`);
  await run(client, 'alert_strategy',   `CREATE TYPE "alert_strategy" AS ENUM('SEND','GROUP','DEFER')`);
  await run(client, 'alert_trigger_type', `CREATE TYPE "alert_trigger_type" AS ENUM('MISSED_MEDICATION','REFILL_NEEDED','HIGH_RISK_COMBINATION','CHECKIN_MISSED','WELLNESS_SYMPTOM_ALERT','SOS')`);
  await run(client, 'appetite',         `CREATE TYPE "appetite" AS ENUM('Normal','Low','Poor')`);
  await run(client, 'mood',             `CREATE TYPE "mood" AS ENUM('Great','Good','Fair','Poor')`);
  await run(client, 'risk_level',       `CREATE TYPE "risk_level" AS ENUM('LOW','MEDIUM','HIGH','CRITICAL')`);
  await run(client, 'sleep_quality',    `CREATE TYPE "sleep_quality" AS ENUM('Good','Fair','Poor')`);

  console.log('\n→ Creating tables...');

  await run(client, 'doctor_codes', `
    CREATE TABLE IF NOT EXISTS "doctor_codes" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "code" text NOT NULL UNIQUE,
      "hospital_name" text DEFAULT 'General Hospital' NOT NULL,
      "specialization" text DEFAULT 'Geriatrics & Elderly Care',
      "is_used" boolean DEFAULT false NOT NULL,
      "used_by_doctor_email" text,
      "used_by_doctor_name" text,
      "created_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'hospitals', `
    CREATE TABLE IF NOT EXISTS "hospitals" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "name" text NOT NULL UNIQUE,
      "city" text DEFAULT 'Central City',
      "address" text,
      "created_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'users', `
    CREATE TABLE IF NOT EXISTS "users" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "name" text NOT NULL,
      "email" text NOT NULL UNIQUE,
      "password_hash" text NOT NULL,
      "role" "user_role" NOT NULL,
      "patient_username" text UNIQUE,
      "phone" text,
      "specialization" text,
      "hospital" text DEFAULT 'General Hospital',
      "doctor_code" text,
      "relationship_to_elderly" text,
      "assigned_doctor_email" text,
      "assigned_doctor_name" text,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'patient_diseases', `
    CREATE TABLE IF NOT EXISTS "patient_diseases" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "patient_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
      "disease_name" text NOT NULL,
      "diagnosis_date" timestamp DEFAULT now(),
      "severity" "disease_severity" DEFAULT 'Moderate',
      "notes" text,
      "diagnosed_by_doctor" text,
      "created_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'patient_doctor_assignments', `
    CREATE TABLE IF NOT EXISTS "patient_doctor_assignments" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "patient_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
      "doctor_email" text NOT NULL,
      "doctor_name" text NOT NULL,
      "specialization" text,
      "hospital" text,
      "is_primary" boolean DEFAULT false,
      "assigned_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'medications', `
    CREATE TABLE IF NOT EXISTS "medications" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "patient_username" text NOT NULL,
      "prescribed_by_doctor" text DEFAULT 'Attending Physician' NOT NULL,
      "name" text NOT NULL,
      "dosage" text NOT NULL,
      "category" text DEFAULT 'General',
      "instructions" text DEFAULT 'Take with water',
      "meal_relation" "meal_relation" DEFAULT 'After Meal',
      "total_pills" integer DEFAULT 30,
      "pills_remaining" integer DEFAULT 30,
      "refill_threshold" integer DEFAULT 7,
      "criticality" "criticality" DEFAULT 'medium',
      "nfc_code" text NOT NULL,
      "color" text DEFAULT '#0D9488',
      "shape" text DEFAULT 'Round Pill',
      "active" boolean DEFAULT true NOT NULL,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'medication_time_slots', `
    CREATE TABLE IF NOT EXISTS "medication_time_slots" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "medication_id" uuid NOT NULL REFERENCES "medications"("id") ON DELETE cascade,
      "slot" "time_slot" NOT NULL,
      "time" text NOT NULL
    )`);

  await run(client, 'adherence_logs', `
    CREATE TABLE IF NOT EXISTS "adherence_logs" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "patient_username" text NOT NULL,
      "medication_id" uuid REFERENCES "medications"("id") ON DELETE set null,
      "medication_name" text NOT NULL,
      "scheduled_time" text NOT NULL,
      "slot" "time_slot" NOT NULL,
      "date" text NOT NULL,
      "status" "adherence_status" DEFAULT 'pending' NOT NULL,
      "confirmed_at" timestamp,
      "confirmation_method" "confirmation_method" DEFAULT 'nfc',
      "nfc_tag_used" text,
      "notes" text,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'wellness_checkins', `
    CREATE TABLE IF NOT EXISTS "wellness_checkins" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "patient_username" text NOT NULL,
      "date" text NOT NULL,
      "checkin_time" timestamp DEFAULT now(),
      "mood" "mood" DEFAULT 'Good',
      "symptoms" text[],
      "sleep_quality" "sleep_quality" DEFAULT 'Good',
      "appetite" "appetite" DEFAULT 'Normal',
      "pain_level" integer DEFAULT 0,
      "notes" text DEFAULT '',
      "alert_generated" boolean DEFAULT false,
      "created_at" timestamp DEFAULT now() NOT NULL,
      "updated_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'risk_assessments', `
    CREATE TABLE IF NOT EXISTS "risk_assessments" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "patient_username" text NOT NULL,
      "risk_level" "risk_level" DEFAULT 'LOW' NOT NULL,
      "risk_score" integer DEFAULT 15,
      "missed_doses_count" integer DEFAULT 0,
      "critical_medication_missed" boolean DEFAULT false,
      "missed_checkin" boolean DEFAULT false,
      "adherence_pct_7_days" real DEFAULT 100,
      "risk_factors" text[],
      "recommendation" text,
      "evaluated_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'caregiver_alerts', `
    CREATE TABLE IF NOT EXISTS "caregiver_alerts" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "patient_username" text NOT NULL,
      "title" text NOT NULL,
      "message" text NOT NULL,
      "severity" "alert_severity" NOT NULL,
      "alert_strategy" "alert_strategy" DEFAULT 'SEND',
      "trigger_type" "alert_trigger_type" NOT NULL,
      "medication_name" text,
      "elderly_name" text,
      "acknowledged" boolean DEFAULT false NOT NULL,
      "acknowledged_at" timestamp,
      "caregiver_action" text,
      "created_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'clinical_events', `
    CREATE TABLE IF NOT EXISTS "clinical_events" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "patient_username" text NOT NULL,
      "event_type" text NOT NULL,
      "actor_role" text,
      "actor_id" text,
      "payload" text,
      "created_at" timestamp DEFAULT now() NOT NULL
    )`);

  await run(client, 'audit_logs', `
    CREATE TABLE IF NOT EXISTS "audit_logs" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
      "actor_id" text,
      "action" text NOT NULL,
      "resource_type" text,
      "resource_id" text,
      "ip_address" text,
      "created_at" timestamp DEFAULT now() NOT NULL
    )`);

  console.log('\n→ Applying Phase 5 schema extensions (sql/phase5.sql)...');
  const phase5Sql = fs.readFileSync(path.resolve(__dirname, 'sql/phase5.sql'), 'utf8');
  await run(client, 'phase5.sql', phase5Sql);

  console.log('\n→ Applying Phase 6A schema extensions (sql/phase6a.sql)...');
  const phase6aSql = fs.readFileSync(path.resolve(__dirname, 'sql/phase6a.sql'), 'utf8');
  await run(client, 'phase6a.sql', phase6aSql);

  console.log('\n→ Applying Phase 6B schema extensions (sql/phase6b.sql)...');
  const phase6bSql = fs.readFileSync(path.resolve(__dirname, 'sql/phase6b.sql'), 'utf8');
  await run(client, 'phase6b.sql', phase6bSql);

  console.log('\n→ Applying Phase 6C schema extensions (sql/phase6c.sql)...');
  const phase6cSql = fs.readFileSync(path.resolve(__dirname, 'sql/phase6c.sql'), 'utf8');
  await run(client, 'phase6c.sql', phase6cSql);

  console.log('\n→ Applying Phase 7 schema extensions (sql/phase7.sql)...');
  const phase7Sql = fs.readFileSync(path.resolve(__dirname, 'sql/phase7.sql'), 'utf8');
  await run(client, 'phase7.sql', phase7Sql);

  console.log('\n→ Applying Phase 14 schema extensions (sql/phase14.sql)...');
  const phase14Sql = fs.readFileSync(path.resolve(__dirname, 'sql/phase14.sql'), 'utf8');
  await run(client, 'phase14.sql', phase14Sql);

  console.log('\n→ Applying Phase 15 schema extensions (sql/phase15.sql)...');
  const phase15Sql = fs.readFileSync(path.resolve(__dirname, 'sql/phase15.sql'), 'utf8');
  await run(client, 'phase15.sql', phase15Sql);

  console.log('\n→ Applying Phase 16 schema extensions (sql/phase16.sql)...');
  const phase16Sql = fs.readFileSync(path.resolve(__dirname, 'sql/phase16.sql'), 'utf8');
  await run(client, 'phase16.sql', phase16Sql);

  console.log('\n→ Applying Phase 17 schema extensions (sql/phase17.sql)...');
  const phase17Sql = fs.readFileSync(path.resolve(__dirname, 'sql/phase17.sql'), 'utf8');
  await run(client, 'phase17.sql', phase17Sql);

  console.log('\n→ Applying Phase 20 schema extensions (sql/phase20.sql)...');
  const phase20Sql = fs.readFileSync(path.resolve(__dirname, 'sql/phase20.sql'), 'utf8');
  await run(client, 'phase20.sql', phase20Sql);

  console.log('\n→ Applying Phase 21 schema extensions (sql/phase21.sql)...');
  const phase21Sql = fs.readFileSync(path.resolve(__dirname, 'sql/phase21.sql'), 'utf8');
  await run(client, 'phase21.sql', phase21Sql);

  console.log('\n→ Applying Phase 22 schema extensions (sql/phase22.sql)...');
  const phase22Sql = fs.readFileSync(path.resolve(__dirname, 'sql/phase22.sql'), 'utf8');
  await run(client, 'phase22.sql', phase22Sql);

  console.log('\n→ Applying Phase 23 schema extensions (sql/phase23.sql)...');
  const phase23Sql = fs.readFileSync(path.resolve(__dirname, 'sql/phase23.sql'), 'utf8');
  await run(client, 'phase23.sql', phase23Sql);

  // Verify all tables
  console.log('\n→ Verifying tables...');
  const { rows } = await client.query(`
    SELECT tablename FROM pg_tables
    WHERE schemaname = 'public'
    ORDER BY tablename
  `);
  console.log('  Tables created:', rows.map(r => r.tablename).join(', '));

  await client.end();
  if (hasErrors) {
    console.error('\n❌ Schema push finished with errors.');
    process.exit(1);
  }
  console.log('\n✅ Schema push complete!');
}

main().catch(e => { console.error('FATAL:', e.message); process.exit(1); });
