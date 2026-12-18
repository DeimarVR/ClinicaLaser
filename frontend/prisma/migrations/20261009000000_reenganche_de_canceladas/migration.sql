-- El aviso de «canceló su cita, ¿la reagendamos?», a los siete días y UNA vez.
--
-- Lo pidió el centro: una cita que se cancela y no se vuelve a agendar es un
-- paciente que se fue sin que nadie se entere, y el tratamiento que tenía
-- apuntado se pierde con él. A la semana se le escribe una vez, nombrando ese
-- tratamiento, y ahí se acaba: «nada de andar insistiéndoles más de ahí».
--
-- Por qué DOS columnas y no una:
--
--   · `cancelledAt` es cuándo se canceló. No sirve `updatedAt`, que es lo que
--     había: cualquier cambio posterior de la fila —enlazar la ficha, apuntar
--     el motivo en la nota— lo mueve, y entonces una cancelación de hace un mes
--     parece de ayer y el aviso sale cuando ya no viene a cuento. Lo escribe
--     `cancelByToken`, que es por donde pasan las tres formas de cancelar que
--     ve el paciente: el enlace del mensaje, el bot y el panel.
--
--   · `whatsappWinBackSentAt` es la marca de que ya se le escribió. Es lo que
--     convierte esto en un recordatorio y no en una insistencia: con la marca
--     puesta, la tarea diaria no vuelve a mirar esa cita nunca más.
--
-- Las dos entran en NULO para todo lo que ya existe, y eso es deliberado. De
-- las canceladas de antes no se sabe cuándo se cancelaron, así que ninguna
-- entra en la cuenta de los siete días: el día que esto se encienda no le
-- escribe a medio pueblo por una cancelación de hace seis meses.
ALTER TABLE "appointments" ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMP(3);
ALTER TABLE "appointments" ADD COLUMN IF NOT EXISTS "whatsappWinBackSentAt" TIMESTAMP(3);

-- La tarea diaria busca por estado + fecha de cancelación + marca en nulo. Sin
-- índice eso es un recorrido de la tabla entera de citas todos los días; con
-- él, de las canceladas que todavía no se han avisado, que son cuatro.
CREATE INDEX IF NOT EXISTS "appointments_cancelledAt_idx"
  ON "appointments" ("cancelledAt", "whatsappWinBackSentAt");
