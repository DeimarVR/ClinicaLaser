-- Lo que le faltaba a `whatsapp_messages` para que la BANDEJA exista.
--
-- Esta migración no añade nada nuevo al proyecto: pone en migraciones las seis
-- columnas y el índice que el `schema.prisma` ya declaraba Y QUE NINGUNA
-- MIGRACIÓN CREABA. Se escribieron en el schema, se trabajó contra una base a la
-- que se le habían empujado los cambios a mano, y el paso de dejarlo escrito se
-- quedó sin hacer.
--
-- Por qué es grave y no un detalle de orden: Prisma arma el SELECT a partir del
-- schema, no de la base. En cuanto algo lee esta tabla sin `select` —y
-- `conversacion()` en `src/server/modules/whatsapp/webhook.service.ts` la lee
-- así— el SQL nombra las seis columnas. Si no están, Postgres responde «column
-- does not exist», Prisma lo traduce a P2022 y la ruta devuelve un 500. O sea
-- que en una base levantada solo con migraciones —un despliegue nuevo, una
-- vista previa, el día que haya que restaurar— la bandeja de WhatsApp no
-- abriría ninguna conversación: ni para leerla, ni para marcarla, ni para
-- contestar. Y el 500 no diría por qué, que es el otro arreglo de este cambio.
--
-- Todo con IF NOT EXISTS a propósito: la base de producción YA tiene estas
-- columnas (por eso la pantalla se pinta allí), así que esta migración tiene que
-- poder correr sobre ella sin hacer nada y sin fallar. Es el mismo criterio con
-- el que está escrita la migración del buzón.
--
-- Sin consultas de lectura ni en los comentarios: la consola de Railway le
-- añade un LIMIT al final a cualquier script donde detecte una, y entonces no
-- se ejecuta nada.

-- El BSUID: el identificador que manda Meta cuando NO manda el teléfono.
--
-- Es la columna de la que depende saber si una conversación tiene número o no
-- —la regla es `fromPhone = fromUserId`—, y por tanto si se le contesta por
-- `to` o por `recipient`. Nula en las filas guardadas antes del cambio de abril
-- de 2026, que es cuando Meta empezó a omitir el teléfono.
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "fromUserId" TEXT;

-- El bot no pudo, no supo o no debía resolverlo: tiene que verlo una persona.
-- Con DEFAULT false y NOT NULL para que las filas que ya existían queden como
-- lo que son: mensajes que nadie escaló.
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "needsHuman" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "needsHumanReason" TEXT;

-- Quién del centro lo atendió y cuándo. Nulos = sigue en la bandeja.
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "humanHandledAt" TIMESTAMP(3);
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "humanHandledById" TEXT;

-- La cita que creó el bot a partir de este mensaje, si creó alguna.
--
-- Va como TEXT y sin llave foránea a propósito, igual que en el schema: una
-- llave real obligaría a decidir qué pasa con el mensaje cuando la cita se
-- borra, y la respuesta correcta es «nada». Lo que dijo el paciente no cambia
-- porque la cita se cancele, y con la relación puesta borrar una cita de prueba
-- se llevaría por delante el registro de la conversación.
ALTER TABLE "whatsapp_messages" ADD COLUMN IF NOT EXISTS "appointmentId" TEXT;

-- El índice de la bandeja: lo que necesita una persona y nadie ha tocado. Es la
-- consulta que corre cada vez que se abre la pantalla y cada vez que se recarga
-- el contador de pendientes.
CREATE INDEX IF NOT EXISTS "whatsapp_messages_needsHuman_humanHandledAt_idx" ON "whatsapp_messages"("needsHuman", "humanHandledAt");
