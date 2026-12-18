-- Signos vitales por sesión, en la ficha capilar y en la facial (5/11).
ALTER TABLE "clinical_entries" ADD COLUMN IF NOT EXISTS "weightKg" TEXT;
ALTER TABLE "clinical_entries" ADD COLUMN IF NOT EXISTS "heightCm" TEXT;
ALTER TABLE "clinical_entries" ADD COLUMN IF NOT EXISTS "heartRate" TEXT;
ALTER TABLE "clinical_entries" ADD COLUMN IF NOT EXISTS "bloodPressure" TEXT;
ALTER TABLE "facial_entries" ADD COLUMN IF NOT EXISTS "weightKg" TEXT;
ALTER TABLE "facial_entries" ADD COLUMN IF NOT EXISTS "heightCm" TEXT;
ALTER TABLE "facial_entries" ADD COLUMN IF NOT EXISTS "heartRate" TEXT;
ALTER TABLE "facial_entries" ADD COLUMN IF NOT EXISTS "bloodPressure" TEXT;
