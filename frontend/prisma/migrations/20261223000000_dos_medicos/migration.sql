-- Dos médicos en un solo sistema (23/12/2026): la doctora (capilar) y el doctor
-- (estética). Cada uno con sus tratamientos, su agenda, su facturación y su caja.
-- Todo lo que ya existía queda de la doctora.

CREATE TABLE "professionals" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "specialty" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#2C6FD6',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "hours" JSONB,
    "slotStepMin" INTEGER NOT NULL DEFAULT 30,
    "capacity" INTEGER NOT NULL DEFAULT 1,
    "usesGoogleCalendar" BOOLEAN NOT NULL DEFAULT false,
    "billingName" TEXT,
    "billingDocument" TEXT,
    "billingAddress" TEXT,
    "billingPhone" TEXT,
    "billingEmail" TEXT,
    "invoiceSeries" TEXT NOT NULL DEFAULT 'CL',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "professionals_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "professionals_slug_key" ON "professionals"("slug");
CREATE INDEX "professionals_active_sortOrder_idx" ON "professionals"("active", "sortOrder");

ALTER TABLE "users" ADD COLUMN "professionalId" TEXT;
ALTER TABLE "services" ADD COLUMN "professionalId" TEXT;
ALTER TABLE "invoices" ADD COLUMN "professionalId" TEXT;
ALTER TABLE "cash_closes" ADD COLUMN "professionalId" TEXT;
ALTER TABLE "consent_templates" ADD COLUMN "professionalId" TEXT;

-- La numeración de facturas y el cierre de caja pasan a ser por médico.
DROP INDEX IF EXISTS "invoices_number_key";
CREATE UNIQUE INDEX "invoices_professionalId_number_key" ON "invoices"("professionalId", "number");
CREATE INDEX "invoices_professionalId_issueDate_idx" ON "invoices"("professionalId", "issueDate");
DROP INDEX IF EXISTS "cash_closes_closeDate_key";
CREATE UNIQUE INDEX "cash_closes_professionalId_closeDate_key" ON "cash_closes"("professionalId", "closeDate");
CREATE INDEX "services_professionalId_idx" ON "services"("professionalId");

ALTER TABLE "users" ADD CONSTRAINT "users_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "professionals"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "services" ADD CONSTRAINT "services_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "professionals"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "professionals"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "cash_closes" ADD CONSTRAINT "cash_closes_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "professionals"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "consent_templates" ADD CONSTRAINT "consent_templates_professionalId_fkey" FOREIGN KEY ("professionalId") REFERENCES "professionals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Los dos médicos. La doctora: citas en punto, una por hora, de lunes a viernes
-- de 8 a 12 y de 2 a 6, y el sábado de 8 a 12. El doctor: hasta las 2 por la web
-- y el bot; la tarde, solo desde el panel (con pago anticipado).
INSERT INTO "professionals"
  ("id", "slug", "name", "label", "specialty", "color", "sortOrder", "isDefault", "hours", "slotStepMin", "capacity", "usesGoogleCalendar", "invoiceSeries")
VALUES
  ('prof_doctora', 'doctora', 'Dra. María Fernanda Eraso', 'Doctora', 'Capilar', '#2C6FD6', 0, true,
   '{"1":{"open":"08:00","close":"18:00","breakStart":"12:00","breakEnd":"14:00"},"2":{"open":"08:00","close":"18:00","breakStart":"12:00","breakEnd":"14:00"},"3":{"open":"08:00","close":"18:00","breakStart":"12:00","breakEnd":"14:00"},"4":{"open":"08:00","close":"18:00","breakStart":"12:00","breakEnd":"14:00"},"5":{"open":"08:00","close":"18:00","breakStart":"12:00","breakEnd":"14:00"},"6":{"open":"08:00","close":"12:00"}}',
   60, 1, true, 'CL'),
  ('prof_doctor', 'doctor', 'Doctor', 'Doctor', 'Estética', '#B4500A', 1, false,
   '{"1":{"open":"08:00","close":"18:00","webUntil":"14:00"},"2":{"open":"08:00","close":"18:00","webUntil":"14:00"},"3":{"open":"08:00","close":"18:00","webUntil":"14:00"},"4":{"open":"08:00","close":"18:00","webUntil":"14:00"},"5":{"open":"08:00","close":"18:00","webUntil":"14:00"},"6":{"open":"08:00","close":"14:00"}}',
   30, 1, false, 'UE')
ON CONFLICT ("slug") DO NOTHING;

UPDATE "services" SET "professionalId" = 'prof_doctora' WHERE "professionalId" IS NULL;
UPDATE "invoices" SET "professionalId" = 'prof_doctora' WHERE "professionalId" IS NULL;
UPDATE "cash_closes" SET "professionalId" = 'prof_doctora' WHERE "professionalId" IS NULL;
UPDATE "consent_templates" SET "professionalId" = 'prof_doctora' WHERE "professionalId" IS NULL;

-- Prueba de la autorización de tratamiento de datos de los formularios de la web
-- (Ley 1581 de 2012, Decreto 1377 de 2013): cuándo se dio y con qué versión de la política.
ALTER TABLE "appointments" ADD COLUMN "dataConsentAt" TIMESTAMP(3);
ALTER TABLE "appointments" ADD COLUMN "dataConsentVersion" TEXT;
ALTER TABLE "contact_messages" ADD COLUMN "dataConsentAt" TIMESTAMP(3);
ALTER TABLE "contact_messages" ADD COLUMN "dataConsentVersion" TEXT;

-- La cita virtual se hace por Google Meet: el enlace lo crea Google con el evento.
ALTER TABLE "appointments" ADD COLUMN "meetLink" TEXT;

-- Lo que la doctora pidió que el bot sepa (23/12). Solo se agregan si no hay ya
-- una pregunta parecida; el centro las edita en Configuración › Preguntas.
-- La de las cuentas va SIN respuesta: los números los escribe el centro, y una
-- pregunta sin respuesta no llega al bot.
INSERT INTO "clinic_faqs" ("id", "question", "answer", "sortOrder", "active", "createdAt", "updatedAt")
SELECT 'faq_valoracion_pago', '¿Cuánto cuesta la valoración y cómo se paga?',
       'La valoración con la doctora cuesta $80.000 la primera vez y ese valor se descuenta de los tratamientos capilares si los inicia. Se paga antes de la cita por transferencia a Bancolombia o Davivienda. Después de pagar, el paciente envía por este chat la foto del comprobante; el equipo lo revisa y le confirma la cita. Mientras no llegue el comprobante, la cita queda apartada sin confirmar.',
       0, true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "clinic_faqs" WHERE "question" ILIKE '%valoraci%' AND ("question" ILIKE '%cuesta%' OR "question" ILIKE '%paga%' OR "question" ILIKE '%valor%'));

INSERT INTO "clinic_faqs" ("id", "question", "answer", "sortOrder", "active", "createdAt", "updatedAt")
SELECT 'faq_cuentas_pago', '¿A qué cuentas se paga la valoración?', '', 1, true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "clinic_faqs" WHERE "question" ILIKE '%cuenta%');

INSERT INTO "clinic_faqs" ("id", "question", "answer", "sortOrder", "active", "createdAt", "updatedAt")
SELECT 'faq_virtual', '¿La valoración se puede hacer virtual?',
       'Sí. La cita virtual se hace por videollamada de Google Meet y ocupa la hora completa, igual que una presencial. También se paga antes; cuando se confirma el pago, le enviamos el enlace de la videollamada por este chat.',
       2, true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "clinic_faqs" WHERE "question" ILIKE '%virtual%');

INSERT INTO "clinic_faqs" ("id", "question", "answer", "sortOrder", "active", "createdAt", "updatedAt")
SELECT 'faq_direccion', '¿Dónde quedan?',
       'Estamos en la Carrera 35 # 17-68, tercer piso, Pasto.',
       3, true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "clinic_faqs" WHERE "question" ILIKE '%d_nde%' OR "question" ILIKE '%direcci%' OR "question" ILIKE '%ubica%');

INSERT INTO "clinic_faqs" ("id", "question", "answer", "sortOrder", "active", "createdAt", "updatedAt")
SELECT 'faq_horario', '¿Qué horario tienen? ¿Atienden domingos o festivos?',
       'Con la doctora las citas son cada hora en punto y una persona por hora. De lunes a viernes: en la mañana de 8:00 a 11:00 a. m. (última cita a las 11) y en la tarde de 2:00 a 5:00 p. m. (última cita a las 5). Sábados de 8:00 a 11:00 a. m. (última cita a las 11). Domingos y festivos no atendemos. Cada cita dura una hora.',
       4, true, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM "clinic_faqs" WHERE "question" ILIKE '%horario%' OR "question" ILIKE '%festivo%');
