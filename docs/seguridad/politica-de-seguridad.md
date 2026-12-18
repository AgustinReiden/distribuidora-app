# Política de seguridad de la información

Estado: **borrador para aprobación del dueño**. Versión 0.1, 2026-12-17.
Aprobada por: `a confirmar por el dueño` · Fecha de aprobación: `a confirmar por el dueño`.

Este documento describe controles y procesos. No lista vulnerabilidades ni secretos: el repo es
público. El reporte de vulnerabilidades externo está en [`SECURITY.md`](../../SECURITY.md) (raíz).

## 1. Alcance

- La app (front React en Coolify, base y edge functions en Supabase) y todo lo que corre para ella:
  el repo y su CI en GitHub, el servidor de backup, la copia mensual en Drive, el bot de Telegram.
  El detalle de cada activo está en [inventario-de-activos.md](inventario-de-activos.md).
- Los datos de la distribuidora: clientes, pedidos, cobros, compras, personal y usuarios de la app.
  Qué datos personales hay y para qué: [registro-de-tratamientos.md](registro-de-tratamientos.md).
- Quienes tienen acceso: el dueño, los usuarios de la app (admin, encargado, preventista,
  transportista, depósito) y quien desarrolla.

## 2. Roles

| Rol | Quién | Responsabilidad |
|---|---|---|
| Responsable de seguridad y de datos personales | El dueño (`a confirmar por el dueño`: nombre) | Aprueba esta política, acepta riesgos ([riesgos-aceptados.md](riesgos-aceptados.md)), decide ante un incidente, responde a los titulares. |
| Desarrollo | Un solo desarrollador (`a confirmar por el dueño`: nombre) | Mantiene el código, las migraciones y el CI; aplica los controles técnicos. |
| Administración de accesos | El dueño | Altas, bajas y revisión trimestral ([accesos-y-secretos.md](accesos-y-secretos.md)). |
| Usuarios de la app | Admin, encargado, preventista, transportista, depósito | Usan sólo lo que su rol les da; no comparten su usuario; avisan de lo raro. |

## 3. Principios

1. **Mínimo privilegio.** Cada rol ve lo que necesita; el aislamiento por sucursal lo hace la RLS,
   no el front. Un usuario desactivado no tiene ningún rol, aunque su token siga vivo.
2. **Los controles viven en el código y se vigilan solos.** Gates de CI (`check-*.mjs`) y ensayos SQL
   corren en cada PR y a diario contra producción. Lo que no se puede vigilar con un script se
   documenta acá.
3. **Datos personales sólo con un fin.** Se juntan los necesarios, se guardan lo que pide el fin y se
   borran después ([retencion-y-derechos-del-titular.md](retencion-y-derechos-del-titular.md)).
4. **Nada de secretos en el repo.** Pre-commit y CI escanean secretos; los valores viven en el panel
   de cada proveedor o en Vault ([accesos-y-secretos.md](accesos-y-secretos.md)).
5. **Todo cambio pasa por PR con los checks en verde**, también para los admins del repo.
6. **Se puede volver atrás.** Rollback de deploy ([docs/ROLLBACK.md](../ROLLBACK.md)) y backup
   cifrado con restauración probada ([restore-runbook](../../scripts/backup/restore-runbook.md)).
7. **Los terceros que reciben datos se registran** ([proveedores.md](proveedores.md)).
8. **Un incidente se trata con un proceso** ([respuesta-a-incidentes.md](respuesta-a-incidentes.md)),
   y de cada uno se aprende algo.
9. **Un riesgo que no se arregla se acepta por escrito**, con dueño y fecha de revisión.

## 4. Controles de referencia

Para no duplicar: los controles técnicos están descritos en `CLAUDE.md` (permisos de funciones,
`search_path`, RLS por sucursal, desactivados, grants por columna, retención) y los vigilan los scripts
de `scripts/check-*.mjs`. Esta política no los repite; los cita.

## 5. Revisión anual

- Cada año, en diciembre (o tras un incidente grave o un cambio grande de proveedores), el dueño revisa:
  esta política, el inventario, el registro de tratamientos, la lista de proveedores, la retención y los
  riesgos aceptados.
- Se anota en la tabla de abajo qué se revisó y qué cambió. Cada cambio va por PR.
- La revisión incluye un simulacro de restauración con tiempos en [`drill-log.md`](../../scripts/backup/drill-log.md)
  y la revisión de accesos del trimestre.

| Fecha | Revisó | Qué cambió |
|---|---|---|
| 2026-12-17 | — | Primera versión (borrador). |

## 6. Incumplimiento

Usar un acceso para otro fin que el del puesto, compartir credenciales o saltear un control es un
incumplimiento: lo trata el dueño. `a confirmar por el dueño`: consecuencias para el personal.
