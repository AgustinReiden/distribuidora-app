# Riesgos aceptados

Un riesgo que no se arregla se acepta **por escrito**, con dueño y fecha de revisión. Un riesgo sin aceptar
no está aceptado: es un pendiente. Se aceptan por el dueño; no los acepta quien desarrolla.
Sin detalles que sirvan para atacar: el repo es público.

## Plantilla

```
### RA-NN · <título corto>
- Estado: propuesto | aceptado | cerrado
- Descripción: qué puede pasar, en una o dos líneas
- Control relacionado: <norma>
- Impacto / probabilidad: alto|medio|bajo / alto|medio|bajo
- Por qué no se arregla ahora:
- Controles compensatorios que ya existen:
- Aceptado por: <nombre> · Fecha: <aaaa-mm-dd> · Revisar antes de: <aaaa-mm-dd>
- Qué lo cierra (issue o decisión):
```

## RA-01 · Un solo desarrollador, sin revisión por pares (C2)

- Estado: **propuesto**, pendiente de aceptación del dueño.
- Descripción: todo cambio lo escribe y lo mergea la misma persona; no hay segunda revisión humana ni
  CODEOWNERS.
- Control relacionado: SOC 2 CC8.1; ISO 27001 A.8.32, A.5.3 (segregación de funciones).
- Impacto / probabilidad: medio / medio. `a confirmar por el dueño`.
- Por qué no se arregla ahora: no hay otra persona con el conocimiento para revisar. `a confirmar por el dueño`.
- Controles compensatorios que ya existen: `main` exige PR con los checks en verde, también a los admins del
  repo; typecheck, lint, tests y gates de seguridad en CI; ensayos SQL sobre una base local; escaneo de
  secretos; acciones fijadas por SHA; gates diarios contra producción; la revisión asistida por herramientas
  automáticas no reemplaza a una persona.
- Aceptado por: `a confirmar por el dueño` · Fecha: `a confirmar por el dueño` · Revisar antes de: `a confirmar por el dueño` (propuesta: 12 meses).
- Qué lo cierra: sumar una segunda persona que revise los cambios que tocan permisos, plata y migraciones, y
  agregar CODEOWNERS.

## RA-02 · CUIL y sueldos sin cifrado de columna (C23)

- Estado: **propuesto**, pendiente de aceptación del dueño.
- Descripción: `empleados.cuil` y `empleado_arreglos.sueldo` se guardan en claro dentro de la base; quien
  tenga acceso a la base o a un respaldo descifrado los lee.
- Control relacionado: SOC 2 C1.1; ISO 27001 A.8.24.
- Impacto / probabilidad: medio / bajo. `a confirmar por el dueño`.
- Por qué no se arregla ahora: cifrar por columna complica los reportes y las RPC de Personal y exige
  custodiar otra clave. `a confirmar por el dueño`.
- Controles compensatorios que ya existen: las tablas de Personal no tienen lectura REST (sólo RPC con
  chequeo de rol); la base está cifrada en disco por el proveedor (`a confirmar por el dueño`); los respaldos
  van cifrados con una passphrase; acceso por sucursal; los movimientos de personal sólo los ve un admin de
  todas las sucursales.
- Aceptado por: `a confirmar por el dueño` · Fecha: `a confirmar por el dueño` · Revisar antes de: `a confirmar por el dueño`.
- Qué lo cierra: cifrar las dos columnas, o confirmar por escrito que las medidas anteriores alcanzan.

## RA-03 · `audit_logs` con datos personales hasta 24 meses (C11)

- Estado: **propuesto**, depende de la decisión de la sección 4 de
  [retencion-y-derechos-del-titular.md](retencion-y-derechos-del-titular.md).
- Descripción: una supresión no alcanza las copias de la fila completa que guarda `audit_logs`.
- Control relacionado: ISO 27701 7.3.x; Ley 25.326 art. 16.
- Controles compensatorios: acceso sólo de admin por sucursal; purga a los 24 meses.
- Aceptado por: `a confirmar por el dueño` · Fecha: `a confirmar por el dueño`.
- Qué lo cierra: enmascarar el dato al registrar (H5 del plan de hardening) o la opción que elija el dueño.

## RA-04 · Respaldo externo sólo mensual, sin RPO/RTO medidos (C15)

- Estado: **propuesto**.
- Descripción: el respaldo diario vive en el servidor local; el que sale del local es mensual (hasta ~31 días de
  pérdida si el servidor no está). El RTO objetivo (30 min) no se midió con un restore real.
- Control relacionado: SOC 2 A1.2, A1.3; ISO 27001 A.8.13, A.5.30.
- Controles compensatorios: respaldo diario cifrado con aviso de falla y latido; Supabase mantiene sus propios
  respaldos del plan (`a confirmar por el dueño`).
- Aceptado por: `a confirmar por el dueño` · Fecha: `a confirmar por el dueño`.
- Qué lo cierra: un restore real con tiempos anotados en [drill-log.md](../../scripts/backup/drill-log.md) y
  una copia externa más frecuente, o la aceptación del riesgo.
