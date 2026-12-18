-- La serie de las facturas de Clinilaser es «CL» (antes venía «DC» de la plantilla).
ALTER TABLE "invoices" ALTER COLUMN "series" SET DEFAULT 'CL';
