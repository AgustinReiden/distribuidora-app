# Retención y derechos del titular

Marco: Ley 25.326 (Argentina). Los plazos de la sección 2 son **propuestas** hasta que el dueño las confirme.

## 1. Retención que ya existe (vigente)

La aplica `purgar_retencion()` (sólo `service_role`), que corre todos los días por
[`purgar-retencion.yml`](../../.github/workflows/purgar-retencion.yml) con
[`scripts/purgar-retencion.mjs`](../../scripts/purgar-retencion.mjs). Decisiones del dueño.

| Tabla | Plazo |
|---|---|
| `notificaciones` (avisos) | 90 días |
| `audit_logs` | 24 meses |
| `bot_pedidos_pendientes`, `bot_codigos_vinculacion`, `bot_conversaciones` | 30 días |
| `bot_cupo_uso`, `bot_cupo_desconocido` | 7 días |
| `bot_audit_log` | 90 días |
| `bot_costo_llm_chat` | 13 meses |

Además: un cliente con pedidos, un producto con historial y una promo con uso **no se borran, se desactivan**.
Los respaldos tienen su propia rotación (`scripts/backup/retention.sh`).

## 2. Retención a definir (PROPUESTA, sin decidir)

> Propuesta para que decida el dueño. Nada de esto está aplicado. Los plazos fiscales y laborales los
> confirma el contador: `a confirmar por el dueño`.

| Dato | Propuesta | Razón |
|---|---|---|
| Pedidos, pagos, notas de crédito, compras y sus comprobantes | 10 años desde el cierre del ejercicio | Documentación contable y comercial: el Código Civil y Comercial (art. 328) fija 10 años para libros y registros; los fiscales, `a confirmar por el dueño` con el contador. |
| Clientes activos | Mientras compren | Ejecución del contrato. |
| Clientes inactivos (sin compras) | Desactivados; los datos de contacto que no sean fiscales se anonimizan a los 5 años sin movimiento. La razón social y el CUIT quedan mientras haya comprobantes que los nombran | Ley 25.326 art. 4: no se conservan más de lo necesario. |
| Empleados (`empleados`, `empleado_arreglos`, `empleado_movimientos`) | Toda la relación y 10 años después de la baja | Obligaciones laborales, previsionales y de recibos. `a confirmar por el dueño` con el contador. |
| Usuarios (`perfiles`) | Desactivado al irse; se conserva mientras figure en el historial | No se borra sin romper la trazabilidad. |
| Posición GPS de recorridos | 12 meses | Sólo hace falta para revisar rutas y rendiciones. `a confirmar por el dueño` si se guarda histórico. |
| Imágenes de facturas de proveedores | Igual que la compra | Respaldo del comprobante. |
| Logs de Sentry | 90 días | Depuración. |
| `audit_logs` | 24 meses (vigente); ver sección 4 | — |
| Respaldos | Diarios: `a confirmar por el dueño`; mensuales: `a confirmar por el dueño` | Un dato suprimido persiste en el respaldo hasta que rota. |

## 3. Derechos del titular: cómo responder

Quién puede pedirlos: el titular de los datos (un cliente persona humana, un empleado, un usuario), o su
representante con poder. Los pedidos llegan por el medio que fije el dueño: `a confirmar por el dueño`
(canal y casilla de contacto, que se publican en la política de privacidad).

### Pasos (todos los derechos)

1. **Registrar** el pedido: fecha, quién, qué pide. Va a un issue **privado** o a una planilla fuera del repo
   público. No se anotan los datos personales en el repo.
2. **Verificar la identidad** del solicitante por un medio que ya tengamos (el teléfono o el email del legajo;
   para un empleado, en persona). Sin identidad verificada no se entrega nada.
3. **Resolver y responder** en los plazos de la ley. Ley 25.326: acceso, 10 días corridos (art. 14);
   rectificación, actualización o supresión, 5 días hábiles (art. 16). La respuesta, aunque sea negativa,
   se da por escrito y con el motivo. La puede reclamar ante la AAIP.
4. **Dejar constancia** de lo hecho y de la fecha de respuesta.

### Acceso (art. 14)

- Para un cliente o proveedor: lo consulta un admin, por la app y por los reportes. Se entrega lo que figura
  del titular: ficha, pedidos, pagos y saldo. El `email` de un usuario lo da la RPC `emails_de_usuarios`
  (admin o encargado).
- Para un empleado: el dueño o el admin de todas las sucursales, por las RPC de Personal.
- Los datos de otros (un cliente en el pedido, el sueldo de otro) no se entregan.
- Lo que está en `audit_logs` y en `bot_audit_log` sobre el titular también cuenta: lo busca un admin, que
  es quien tiene acceso.

### Rectificación (art. 16)

Se corrige en la app, con el rol que ya tiene permiso (ficha del cliente, ficha del empleado). Queda en
`audit_logs`. Un comprobante emitido no se modifica: se corrige con una nota de crédito.

### Supresión (art. 16)

1. **¿Hay una obligación de conservar?** Comprobantes y recibos: sí, hasta el plazo de la sección 2. En ese caso
   se contesta que se conserva por obligación legal y se **limita** el uso (se desactiva y no se usa para otro fin).
2. **Si no la hay**, se anonimiza lo que no hace falta: teléfono, contacto, notas, dirección y coordenadas.
   Un cliente con pedidos no se puede borrar (FK RESTRICT), así que la anonimización es por `UPDATE`, no por
   `DELETE`.
3. **Terceros:** si el dato se envió a un proveedor y se guarda ahí (Sentry, Telegram, chats con el bot), pedir
   la baja según [proveedores.md](proveedores.md) cuando se pueda.
4. **Respaldos:** no se reescriben. Se informa que el dato sale de los respaldos al rotar la copia más vieja.
5. **`audit_logs`:** ver sección 4.
6. Anotar qué se hizo y qué se conservó, con el motivo.

### Oposición y bloqueo

Para marketing no se usa ningún dato (`a confirmar por el dueño`). Si un titular se opone a un tratamiento
que no es obligatorio (p. ej. recibir mensajes del bot), se lo desvincula o se lo desactiva.

## 4. `audit_logs` y la supresión: decisión pendiente

**Problema.** `audit_logs` guarda la fila completa (`old_data` y `new_data`) de `clientes` (con CUIT y
teléfono), `perfiles` (con email) y las tablas de personal, durante 24 meses. Anonimizar el cliente en
`clientes` no toca estas copias.

**Opciones para el dueño** (marcar una):
- [ ] **A. Conservar hasta los 24 meses** y documentar la excepción: el registro es evidencia de seguridad y
  de control interno, tiene acceso restringido y se purga solo. Se informa al titular que sus datos en la
  auditoría salen a los 24 meses.
- [ ] **B. Enmascarar los datos personales al registrar** (la fila queda sin CUIT, teléfono, email ni sueldo; sólo
  los campos que cambiaron y sus ids). Es una tarea técnica separada (H5 del plan de hardening).
- [ ] **C. Anonimizar en `audit_logs` al suprimir a un titular.** Requiere una operación de server con motivo y
  sin tocar la inmutabilidad que se está agregando al registro.

Decisión: `a confirmar por el dueño` · Fecha: `a confirmar por el dueño`.
Hasta que se decida, se aplica la A y se registra el riesgo en [riesgos-aceptados.md](riesgos-aceptados.md) (RA-03).
