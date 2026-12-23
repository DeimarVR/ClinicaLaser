-- Los formatos de historia clínica del doctor (23/12/2026): apertura de la
-- historia, pre y posconsulta, posconsulta trimestral y fórmula médica.
CREATE TABLE "clinical_forms" (
    "id" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "clinical_forms_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "clinical_forms_patientId_kind_createdAt_idx" ON "clinical_forms"("patientId", "kind", "createdAt");
ALTER TABLE "clinical_forms" ADD CONSTRAINT "clinical_forms_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "patients"("id") ON DELETE CASCADE ON UPDATE CASCADE;
