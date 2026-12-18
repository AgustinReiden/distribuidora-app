# Respuesta a incidentes

Qué hacer cuando algo sale mal con la seguridad o con datos personales. Corto a propósito: se lee en
medio de un problema. Este documento no lleva datos de contacto reales (el repo es público): las
personas y teléfonos están en `a confirmar por el dueño`, fuera del repo.

## 1. Qué es un incidente

Un evento que afecta la confidencialidad, la integridad o la disponibilidad de los datos o del sistema.
Ejemplos: una clave o token expuesto; un acceso que no corresponde; datos a la vista de quien no debía;
datos borrados o alterados; un deploy que rompe cobros o pedidos; un backup que falla; un proveedor
que avisa de una brecha; una alerta de los gates de permisos o de integridad.

## 2. Clasificación

| Nivel | Criterio | Plazo para actuar |
|---|---|---|
| **Crítico** | Hay datos personales o secretos expuestos o accedidos por terceros; datos de producción borrados o corruptos; la app caída para todos. | Ya. Contención en las primeras horas. |
| **Alto** | Un secreto expuesto sin evidencia de uso; un rol que ve de más; una función de la app rota (cobros, pedidos); backup fallando. | El mismo día. |
| **Medio** | Una vulnerabilidad encontrada sin explotación; un gate rojo que no afecta a prod. | Dentro de la semana. |
| **Bajo** | Hallazgo menor, sin datos ni accesos en juego. | Se agenda como issue. |

Ante la duda, un nivel arriba.

## 3. Roles y contactos

| Rol | Persona | Contacto |
|---|---|---|
| Responsable de incidentes (decide) | El dueño | `a confirmar por el dueño` |
| Técnico (contiene y corrige) | Desarrollador | `a confirmar por el dueño` |
| Suplente | `a confirmar por el dueño` | `a confirmar por el dueño` |
| Asesor legal (datos personales) | `a confirmar por el dueño` | `a confirmar por el dueño` |
| Soporte de proveedores | Supabase, GitHub, Coolify, Sentry, Telegram, Google | Cada panel; ver [proveedores.md](proveedores.md) |

## 4. Pasos

1. **Detectar y anotar.** Quién lo vio, cuándo, qué. Abrir un issue **privado** o una nota fuera del
   repo (el repo es público: nada de detalles de una vulnerabilidad abierta). Hora de inicio.
2. **Clasificar** con la tabla de arriba y avisar al responsable.
3. **Contener** (primero frenar, después entender):
   - Credencial o token expuesto: rotarlo ya (pasos en [accesos-y-secretos.md](accesos-y-secretos.md)).
   - Usuario comprometido: desactivarlo desde la app (un desactivado no tiene rol aunque su token siga vivo) y
     cerrar sus sesiones en el panel de Supabase Auth.
   - Deploy roto: volver atrás con [docs/ROLLBACK.md](../ROLLBACK.md).
   - Bot: revocar el token del bot o el webhook desde Telegram si el bot está siendo abusado.
   - Datos borrados o corruptos: no sobreescribir producción; restaurar a un proyecto aparte con
     [scripts/backup/restore-runbook.md](../../scripts/backup/restore-runbook.md) y reconciliar.
4. **Preservar evidencia** antes de limpiar: logs de Supabase, `audit_logs` y `bot_audit_log`, historial de
   Actions, Sentry, capturas. No borrar nada hasta cerrar el incidente.
5. **Investigar el alcance:** qué datos, de quiénes (clientes, empleados, usuarios), desde cuándo, por qué
   camino. Si hay datos personales, anotar categorías y cantidad aproximada de titulares.
6. **Erradicar y recuperar:** corregir la causa por PR (con test), rotar lo que haya que rotar, restaurar lo
   necesario, verificar con los gates de integridad.
7. **Notificar** (sección 5).
8. **Post-mortem** (sección 6) y cerrar.

## 5. Notificar

**A los titulares** (clientes, empleados, usuarios) cuando el incidente involucra sus datos personales y
puede causarles un perjuicio. Lo decide el dueño con el asesor legal. El aviso dice, en lenguaje simple: qué
pasó, qué datos, qué se hizo, qué puede hacer el titular y a quién escribir.

**A la autoridad.** La autoridad de control de la Ley 25.326 es la Agencia de Acceso a la Información
Pública (AAIP). `a confirmar por el dueño` (con el asesor legal): si en el momento del incidente rige una
obligación expresa de notificarle y en qué plazo. El repo no lo asume: se decide caso por caso, y la decisión
y sus fundamentos se anotan en el registro del incidente.

**A proveedores y a la cadena:** si el origen es un proveedor, pedirle su informe; si el incidente afecta a
un tercero (otra sucursal, otro negocio), avisarle.

## 6. Post-mortem

Dentro de los 7 días del cierre, sin culpables. Se guarda **fuera del repo público** si tiene detalles sensibles;
si no, como issue cerrado. Plantilla:

```
Incidente: <título corto>        Nivel: <crítico|alto|medio|bajo>
Inicio / detección / contención / cierre: <horas>
Qué pasó:
Alcance (datos, titulares, sucursales):
Causa raíz:
Qué funcionó / qué no:
Notificaciones hechas (a quién, cuándo) o decisión de no hacerlas y por qué:
Acciones correctivas (issue por cada una, con responsable y fecha):
¿Cambia algún riesgo, el inventario o el registro de tratamientos?
```

Cada acción correctiva es un issue de GitHub. Si el incidente muestra un riesgo que no se va a arreglar,
va a [riesgos-aceptados.md](riesgos-aceptados.md).

## 7. Simulacro

Una vez al año, junto con la revisión de la [política](politica-de-seguridad.md): se elige un escenario
(clave expuesta, usuario comprometido, borrado accidental) y se recorren los pasos. Se anota la fecha y lo
que faltaba.
