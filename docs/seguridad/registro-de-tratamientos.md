# Registro de actividades de tratamiento (RAT)

Responsable del tratamiento: la distribuidora (el dueño; razón social y domicilio: `a confirmar por el dueño`).
Encargado de protección de datos: `a confirmar por el dueño`.
Marco: Ley 25.326 (Argentina), ISO/IEC 27701. Armado desde las migraciones y el código el 2026-12-17.

**Cómo leerlo.** Las columnas salen de `migrations/000_baseline.sql` y de las migraciones que las cambian; el
acceso, de las policies y grants que definen las RLS (y de `CLAUDE.md`). La **base legal** y los **plazos** son
propuestas hasta que el dueño los confirme (`a confirmar por el dueño`); lo que ya decidió el dueño y existe en
el código está marcado «vigente». Los clientes son comercios; los datos personales son los de personas de
contacto y de monotributistas o personas humanas que figuran con su CUIT o DNI.

Todos los tratamientos están aislados por **sucursal** (RLS, `sucursal_id`). «Admin» abarca sólo su sucursal
activa, salvo donde se dice «de todas las sucursales».

---

## T1. Clientes

| | |
|---|---|
| Finalidad | Vender, entregar, cobrar, emitir comprobantes y llevar la cuenta corriente. |
| Base legal | Ejecución del contrato de venta; obligación legal (comprobantes). `a confirmar por el dueño` |
| Titulares | Clientes y sus contactos. |
| Datos (`clientes`) | `razon_social`, `nombre_fantasia`, `direccion`, `latitud`, `longitud`, `telefono`, `contacto`, `horarios_atencion`, `cuit` (o DNI con `tipo_documento`), `rubro`, `notas`, `zona`/`zona_id`, `limite_credito`, `saldo_cuenta`, `dias_credito`, `preventista_id`, `activo`. |
| Acceso (por rol) | Admin y encargado: todos los de la sucursal. Preventista: los libres y los suyos, y aquellos a los que ya les vendió. Transportista y depósito con el extra de chofer: el cliente de un pedido que reparten. Depósito sin extra: ninguno. Regla única `_cliente_visible`. |
| Retención | Mientras el cliente exista o haya deuda. Un cliente con pedidos no se borra: se desactiva (`activo = false`). Propuesta de plazo posterior: ver [retencion-y-derechos-del-titular.md](retencion-y-derechos-del-titular.md). |
| Destinatarios | Supabase (hosting de la base); Google (autocompletado de dirección, rutas: dirección y coordenadas); Telegram y Gemini/OpenAI (cuando el bot consulta un cliente, ver T6); respaldos (T9). |
| Transferencia internacional | Sí, a través de los proveedores de arriba: [proveedores.md](proveedores.md). |

## T2. Pedidos, cobros y cuenta corriente

| | |
|---|---|
| Finalidad | Registrar ventas, entregas, pagos, notas de crédito, rendiciones de caja y saldos. |
| Base legal | Ejecución del contrato; obligación legal fiscal y contable. |
| Datos | Cliente, vendedor (`usuario_id`), productos y montos, forma de pago, quién cobró, fecha y lugar de entrega, `tipo_factura`, notas. Sin datos de tarjeta (los cobros se registran como efectivo, transferencia, etc.). |
| Acceso | Admin y encargado: los de la sucursal. Preventista: lo que vendió. Transportista: lo que tiene asignado. Los pagos por REST son sólo lectura; se escriben por RPC. |
| Retención | Fiscal: ver la propuesta de [retencion-y-derechos-del-titular.md](retencion-y-derechos-del-titular.md). No se borra por pedido del titular mientras dure el plazo fiscal. |
| Destinatarios | Supabase; respaldos. |

## T3. Personal (empleados, sueldos, comisiones)

| | |
|---|---|
| Finalidad | Liquidar sueldos, adelantos y comisiones; llevar la cuenta de cada empleado. |
| Base legal | Ejecución del contrato laboral; obligación legal laboral y previsional. `a confirmar por el dueño` |
| Titulares | Empleados. |
| Datos | `empleados`: `nombre`, `puesto`, `cuil`, `fecha_ingreso`, `telefono`, `usuario_id`, `cliente_id` (si compra), `vehiculo_id`, `activo`, `fecha_baja`. `empleado_arreglos`: `sueldo`, `frecuencia`, `comisiona`. `empleado_movimientos`: mercadería, reintegro, adelanto, ajuste (`monto`, `observacion`). Más gastos y liquidaciones. |
| Acceso | Tablas «de server»: sin lectura REST; se leen y escriben por RPC de Personal. Admin (y quien la RPC define); `audit_logs` de personal sólo lo lee un admin de todas las sucursales. |
| Retención | Mientras dure la relación y el plazo laboral y previsional después. `a confirmar por el dueño` (con el contador). |
| Destinatarios | Supabase; respaldos. |
| Nota de riesgo | CUIL y sueldos sin cifrado de columna: pendiente de aceptar en [riesgos-aceptados.md](riesgos-aceptados.md) (RA-02). |

## T4. Usuarios de la app

| | |
|---|---|
| Finalidad | Autenticar, autorizar y trazar quién hace qué. |
| Base legal | Ejecución del contrato laboral o de servicio; interés legítimo (seguridad). |
| Datos | `perfiles`: `id`, `email`, `nombre`, `rol`, `activo`, `created_at`, `zona`. Roles extra: `perfil_roles`. Sucursales: `usuario_sucursales`. En Supabase Auth: email, hash de contraseña, sesiones e IP. |
| Acceso | Cada usuario lee su perfil; el `email` de otro lo ven sólo admin y encargado (RPC `emails_de_usuarios`). Un admin gestiona a los usuarios que comparten sucursal con él. Nadie edita su propio perfil. |
| Retención | Mientras trabaje; al irse se desactiva (no se borra: figura en el historial). |
| Destinatarios | Supabase Auth; Sentry (id y email del usuario conectado, ver [proveedores.md](proveedores.md)). |

## T5. Auditoría (`audit_logs`)

| | |
|---|---|
| Finalidad | Seguridad y trazabilidad: quién cambió qué. |
| Base legal | Interés legítimo (seguridad e integridad); obligación de control interno. |
| Datos | `tabla`, `registro_id`, `accion`, `old_data` y `new_data` (la fila completa, incluidos datos de `clientes` como el CUIT y de `perfiles` como el email), `campos_modificados`, `usuario_id`, `usuario_email`, `usuario_rol`, `ip_address`, `user_agent`, `session_id`, `sucursal_id`, `created_at`. |
| Acceso | Sólo admin, de su sucursal activa; las tablas de personal sólo un admin de todas las sucursales. Sin lectura para otros roles. |
| Retención | Vigente: 24 meses, la borra `purgar_retencion()`. |
| Pendiente | La fila completa guarda datos personales que una supresión no alcanza: decisión abierta ([retencion-y-derechos-del-titular.md](retencion-y-derechos-del-titular.md), sección 4). |

## T6. Bot de Telegram

| | |
|---|---|
| Finalidad | Que usuarios vinculados consulten y operen por Telegram; resumen diario para admins. |
| Base legal | Ejecución del contrato laboral o de servicio; consentimiento al vincular la cuenta. |
| Titulares | Usuarios vinculados (personal); y, indirectamente, clientes cuyos datos se consultan. |
| Datos | `bot_usuarios`: `telegram_user_id`, `telegram_username`, `perfil_id`, `rol`, `sucursal_id`. `bot_conversaciones`: últimos turnos de la charla (JSONB). `bot_audit_log`: `texto_usuario`, `texto_bot`, `tool_name`, `parametros`. `bot_pedidos_pendientes`, `bot_codigos_vinculacion`, `bot_cupo_uso`, `bot_costo_llm_chat`, `telegram_digest_disparos`. Audios que el usuario manda (se transcriben). |
| Acceso | Todas son tablas de server (sin policies para anon ni authenticated): sólo las edge functions con service role. El bot aplica el rol del usuario vinculado. |
| Retención | Vigente (`purgar_retencion()`): conversaciones, borradores y códigos 30 días; cupos 7 días; `bot_audit_log` 90 días; gasto por chat 13 meses. `bot_usuarios` mientras esté vinculado. |
| Destinatarios | Telegram (texto y audios); Gemini y, según configuración, OpenAI o Groq (texto del usuario y resultados de consultas, audios para transcribir). |

## T7. Facturas de proveedores (escanear-factura)

| | |
|---|---|
| Finalidad | Cargar compras leyendo la imagen de la factura. |
| Base legal | Obligación legal contable; interés legítimo. |
| Datos | Imagen de la factura (nombre y CUIT del proveedor, renglones, montos). Va en el pedido, se lee y se descarta; de ella queda sólo la compra que se registra. |
| Acceso | Admin y encargado. El depósito no lee compras. |
| Retención | La imagen no se guarda. La que sube una app sin actualizar la borra la función al leerla; si esa lectura no llega a empezar, queda en el bucket privado `facturas`, junto con las anteriores a este cambio, hasta que se vacíe a mano. La compra, fiscal, igual que T2. El comprobante es el papel. |
| Destinatarios | Google Gemini (la imagen); Supabase Storage, sólo las que suba una app sin actualizar. |

## T8. Ubicación y rutas

| | |
|---|---|
| Finalidad | Armar y optimizar el recorrido de reparto y de visitas. |
| Base legal | Ejecución del contrato; interés legítimo. |
| Datos | Dirección y coordenadas del cliente; posición GPS del preventista o transportista durante el recorrido (`a confirmar por el dueño`: tablas exactas y si se guarda histórico). |
| Acceso | Quien arma la ruta y quien la recorre; admin y encargado. |
| Retención | `a confirmar por el dueño`: propuesta en la sección 3 de [retencion-y-derechos-del-titular.md](retencion-y-derechos-del-titular.md). |
| Destinatarios | Google Maps Platform (direcciones y coordenadas de clientes, puntos de visita). |

## T9. Respaldos

| | |
|---|---|
| Finalidad | Poder recuperar la base. |
| Base legal | Interés legítimo; medida de seguridad. |
| Datos | Copia completa de la base, cifrada. |
| Acceso | Quien tenga la passphrase y el acceso al servidor o a Drive ([accesos-y-secretos.md](accesos-y-secretos.md)). |
| Retención | Diaria en el servidor y mensual en Drive; la poda la hace `scripts/backup/retention.sh`. `a confirmar por el dueño`: cuántas copias de cada tipo. Un dato suprimido en producción persiste en los respaldos hasta que rota la copia. |
| Destinatarios | Servidor propio; Google Drive. |

## T10. Telemetría de errores (Sentry)

| | |
|---|---|
| Finalidad | Detectar y corregir fallas. |
| Base legal | Interés legítimo. |
| Datos | Errores, rendimiento y grabación de sesión (10 % de las sesiones y todas las que fallan, con texto e inputs enmascarados). `id`, `email` y nombre del usuario conectado. Los campos sensibles, textos y URLs se redactan antes de enviar. |
| Acceso | Cuentas del equipo en Sentry. |
| Retención | La del plan de Sentry: `a confirmar por el dueño`. |
| Destinatarios | Sentry. |
