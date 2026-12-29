-- Rename table
ALTER TABLE "appointment_types" RENAME TO "certifications";

-- Rename FK column on appointments
ALTER TABLE "appointments" RENAME COLUMN "type_id" TO "certification_id";

-- Rename constraints and indexes to match new names
ALTER INDEX "appointment_types_pkey" RENAME TO "certifications_pkey";
ALTER TABLE "certifications" RENAME CONSTRAINT "appointment_types_organization_id_fkey" TO "certifications_organization_id_fkey";
ALTER TABLE "appointments" RENAME CONSTRAINT "appointments_type_id_fkey" TO "appointments_certification_id_fkey";
ALTER INDEX "appointments_type_id_idx" RENAME TO "appointments_certification_id_idx";
