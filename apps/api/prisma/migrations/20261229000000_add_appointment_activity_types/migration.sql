-- CreateTable
CREATE TABLE "appointment_activity_types" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "appointment_activity_types_pkey" PRIMARY KEY ("id")
);

-- AddColumn
ALTER TABLE "appointments" ADD COLUMN "appointment_activity_type_id" TEXT;

-- AddForeignKey
ALTER TABLE "appointment_activity_types" ADD CONSTRAINT "appointment_activity_types_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_appointment_activity_type_id_fkey" FOREIGN KEY ("appointment_activity_type_id") REFERENCES "appointment_activity_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateIndex
CREATE INDEX "appointments_appointment_activity_type_id_idx" ON "appointments"("appointment_activity_type_id");
