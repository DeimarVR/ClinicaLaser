-- El buzón de WhatsApp: los mensajes que ENTRAN.
--
-- Hasta ahora el sistema solo enviaba. Esta tabla es lo que permite recibir, y
-- es también el buzón del panel: el número vive en la Cloud API y no se puede
-- abrir desde un celular, así que esto es lo único que hay para leer lo que
-- escriben los pacientes.
--
-- `wamid` va con restricción de unicidad y no es un detalle: Meta REENVÍA el
-- mismo mensaje cuando el webhook tarda o responde con error. Sin esa
-- restricción, una respuesta lenta se convierte en tres mensajes repetidos y
-- tres respuestas del bot al paciente.
--
-- Sin consultas de lectura ni en los comentarios: la consola de Railway le
-- añade un LIMIT al final a cualquier script donde detecte una, y entonces no
-- se ejecuta nada.

CREATE TABLE IF NOT EXISTS "whatsapp_messages" (
    "id" TEXT NOT NULL,
    "wamid" TEXT NOT NULL,
    "fromPhone" TEXT NOT NULL,
    "toPhoneId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "body" TEXT,
    "profileName" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "raw" JSONB NOT NULL,
    "handledAt" TIMESTAMP(3),
    "replyText" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "whatsapp_messages_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_messages_wamid_key" ON "whatsapp_messages"("wamid");
CREATE INDEX IF NOT EXISTS "whatsapp_messages_fromPhone_sentAt_idx" ON "whatsapp_messages"("fromPhone", "sentAt");
CREATE INDEX IF NOT EXISTS "whatsapp_messages_handledAt_idx" ON "whatsapp_messages"("handledAt");
