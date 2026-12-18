# Documentos de seguridad y privacidad

Los documentos base del sistema de gestión de seguridad (SOC 2, ISO/IEC 27001:2022, ISO/IEC 27701). Describen
controles y procesos, no vulnerabilidades ni secretos: el repo es público. El reporte externo de
vulnerabilidades está en [`SECURITY.md`](../../SECURITY.md) (raíz).

Lo que no se puede saber desde el repo dice `a confirmar por el dueño`. Buscarlo con
`grep -rn "a confirmar por el dueño" docs/seguridad`.

| Documento | Para qué | SOC 2 (criterios) | ISO 27001:2022 (Anexo A) | ISO 27701 / Ley 25.326 |
|---|---|---|---|---|
| [politica-de-seguridad.md](politica-de-seguridad.md) | Alcance, roles, principios y revisión anual | CC1.1–CC1.5, CC2.2, CC3.1 | 5.1, 5.2, 5.3, 5.4, 5.36 (cláusulas 4–5, 9.3) | 5.2, 6.2 |
| [respuesta-a-incidentes.md](respuesta-a-incidentes.md) | Clasificar, contener, notificar y aprender | CC7.3, CC7.4, CC7.5, P6.3 | 5.24, 5.25, 5.26, 5.27, 5.28, 6.8 | 6.13, 7.3, 8.5 (aviso a titulares y a la AAIP) |
| [inventario-de-activos.md](inventario-de-activos.md) | Qué hay, de quién y qué tan crítico | CC6.1, CC3.2 | 5.9, 5.10, 5.11, 5.12 | 6.5 |
| [registro-de-tratamientos.md](registro-de-tratamientos.md) | RAT: finalidad, base, datos, acceso, retención, destinatarios | P1.1, P3.1, P3.2, P4.1 | 5.34 | 7.2.8 (registro), 7.2.1–7.2.2 (finalidad y base), 8.2.6 |
| [proveedores.md](proveedores.md) | Terceros que reciben datos, región y DPA | CC9.2, P6.1, P6.4 | 5.19, 5.20, 5.21, 5.22, 5.23 | 7.5, 8.5, 8.2.1 (encargados y transferencias) |
| [retencion-y-derechos-del-titular.md](retencion-y-derechos-del-titular.md) | Plazos y respuesta a acceso, rectificación y supresión | P4.2, P4.3, P5.1, P5.2, C1.2 | 5.33, 5.34, 8.10 | 7.3.x, 7.4.7 (retención y borrado) |
| [accesos-y-secretos.md](accesos-y-secretos.md) | Alta, baja y revisión trimestral de accesos; custodia y rotación de secretos | CC6.1, CC6.2, CC6.3, CC6.7 | 5.15, 5.16, 5.17, 5.18, 8.2, 8.5, 8.24 | 6.6 |
| [riesgos-aceptados.md](riesgos-aceptados.md) | Riesgos que se aceptan por escrito | CC3.2, CC3.4, CC9.1 | 6.1.2, 6.1.3, 8.3 (cláusulas 6, 8) | 5.4.1 |

## Fuera de esta carpeta (ya existen)

| Documento | Controles |
|---|---|
| [`docs/ROLLBACK.md`](../ROLLBACK.md) | Reversión de deploys (SOC 2 CC8.1; A.8.32) |
| [`scripts/backup/restore-runbook.md`](../../scripts/backup/restore-runbook.md) y [`drill-log.md`](../../scripts/backup/drill-log.md) | Respaldo y restauración (A1.2, A1.3; A.8.13, A.5.30) |
| [`CLAUDE.md`](../../CLAUDE.md) | Controles técnicos: permisos, RLS, `search_path`, desactivados, retención |
| [`SECURITY.md`](../../SECURITY.md) | Reporte de vulnerabilidades |

## Mantenimiento

- Revisión anual de todo: ver [politica-de-seguridad.md](politica-de-seguridad.md), sección 5.
- Revisión de accesos: trimestral ([accesos-y-secretos.md](accesos-y-secretos.md), sección 3).
- Quien cambia un proveedor, un dato personal o un activo actualiza el documento que corresponde en el mismo PR.
- La numeración de controles es una guía de mapeo; confirmarla contra el texto de las normas antes de una auditoría.
