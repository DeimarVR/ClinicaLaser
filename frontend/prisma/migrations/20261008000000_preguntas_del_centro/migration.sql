-- Las preguntas de todos los días, con la respuesta que da el centro.
--
-- Por qué existe esta tabla. El bot ya contestaba horarios, dirección y qué
-- tratamientos hay, porque las tres cosas salen de la base. Lo que la gente
-- pregunta de verdad —si hay parqueadero, si reciben tarjeta, si hay que pedir
-- cita previa, qué llevar a la primera consulta, si atienden menores, si hay
-- que venir con el pelo lavado— no estaba en NINGUNA parte del sistema, así que
-- el bot lo único que podía hacer era pasar el caso a una persona. Eso lo saben
-- solo en el centro y cambia sin avisar: el día que pongan datáfono, el día que
-- cierren el parqueadero. Escrito en el código, corregir una frase sería un
-- despliegue; aquí se corrige desde `/admin/configuracion/preguntas`.
--
-- La respuesta puede quedar VACÍA, y la columna lo permite a propósito: la
-- pantalla siembra las preguntas de siempre sin contestar, para que el centro
-- las vea y las conteste. Una fila con la respuesta vacía no llega al bot y no
-- se puede activar. Inventarle la respuesta sería hacer que el bot afirme en
-- nombre de la clínica algo que nadie del centro ha dicho: si el sistema dice
-- que reciben tarjeta y no la reciben, el bot miente con el nombre del centro
-- encima.
--
-- Todo con IF NOT EXISTS, igual que las migraciones del buzón y de la bandeja:
-- esta migración tiene que poder correr dos veces sobre la misma base sin
-- hacer nada y sin fallar, porque la corre una persona a mano en la consola del
-- proveedor y nadie se acuerda de si ya la había pegado.
--
-- La llave foránea va DENTRO del CREATE TABLE y no en un ALTER aparte: un
-- `ALTER TABLE ... ADD CONSTRAINT` no admite IF NOT EXISTS en Postgres, así que
-- al correr el script dos veces el segundo pase reventaría con «constraint
-- already exists» y dejaría a quien lo pegó pensando que rompió algo. Dentro
-- del CREATE, el IF NOT EXISTS de la tabla ya cubre también la restricción.
--
-- Sin consultas de lectura ni en los comentarios: la consola de Railway le
-- añade un LIMIT al final a cualquier script donde detecte una, y entonces no
-- se ejecuta nada.

CREATE TABLE IF NOT EXISTS "clinic_faqs" (
    "id" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "answer" TEXT NOT NULL DEFAULT '',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "clinic_faqs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "clinic_faqs_updatedById_fkey" FOREIGN KEY ("updatedById")
        REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- El índice de lo único que consulta el bot: las activas, en el orden que puso
-- el centro. Es la consulta que corre al primer mensaje de cada cinco minutos,
-- en los dos canales.
CREATE INDEX IF NOT EXISTS "clinic_faqs_active_sortOrder_idx" ON "clinic_faqs"("active", "sortOrder");
