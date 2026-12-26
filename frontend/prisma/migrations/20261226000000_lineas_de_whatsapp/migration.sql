-- Cada médico con su línea de WhatsApp (26/12/2026).
ALTER TABLE "professionals" ADD COLUMN "whatsappPhoneId" TEXT;
ALTER TABLE "professionals" ADD COLUMN "whatsappNumber" TEXT;
ALTER TABLE "professionals" ADD COLUMN "whatsappNotifyPhone" TEXT;
CREATE UNIQUE INDEX "professionals_whatsappPhoneId_key" ON "professionals"("whatsappPhoneId");

-- Las preguntas frecuentes pueden ser de un médico (vacío = de los dos).
ALTER TABLE "clinic_faqs" ADD COLUMN "professionalId" TEXT;
ALTER TABLE "clinic_faqs" ADD CONSTRAINT "clinic_faqs_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "professionals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Las de la valoración pagada, las cuentas, la virtual y el horario son de la doctora.
UPDATE "clinic_faqs" SET "professionalId" = 'prof_doctora'
WHERE "id" IN ('faq_valoracion_pago', 'faq_cuentas_pago', 'faq_virtual', 'faq_horario')
  AND EXISTS (SELECT 1 FROM "professionals" WHERE "id" = 'prof_doctora');
