/**
 * Los cortes por `pedidos.fecha` de un cuerpo SQL ya sin comentarios (gate check-dia-de-venta.mjs).
 * Mira `<alias de pedidos>.fecha` comparada con un rango, y `fecha` pelada en un SELECT que lee sólo
 * `pedidos` sin alias. `fecha_entrega` y las demás columnas no cuentan.
 */
const COMPARA = String.raw`\s*(?:BETWEEN\b|>=|<=|<>|=|>|<)`;
// Al revés (`v_desde <= p.fecha`) o adentro de una función de período (`date_trunc('month', p.fecha)`).
const ANTES = String.raw`(?:(?:>=|<=|=|>|<)\s*|(?:date_trunc|to_char|extract|date_part)\s*\([^()]*?)`;
const NO_ALIAS = new Set(['where', 'on', 'join', 'left', 'right', 'inner', 'cross', 'group', 'order', 'limit', 'for', 'set', 'union', 'and', 'as', 'using', 'returning']);

export function cortesPorFechaDelPedido(cuerpo) {
  const sql = cuerpo.replace(/\s+/g, ' ');
  const hallados = new Set();
  const alias = new Set(['pedidos']);
  let sinAlias = false;
  for (const m of sql.matchAll(/(?:\b(?:FROM|JOIN)|,)\s+(?:public\.)?pedidos\b(?:\s+(?:AS\s+)?([a-z_][a-z0-9_]*))?/gi)) {
    const a = m[1]?.toLowerCase();
    if (a && !NO_ALIAS.has(a)) alias.add(a);
    else sinAlias = true;
  }
  for (const a of alias) {
    for (const m of sql.matchAll(new RegExp(String.raw`\b${a}\.fecha${COMPARA}`, 'gi'))) hallados.add(m[0]);
    for (const m of sql.matchAll(new RegExp(String.raw`${ANTES}\b${a}\.fecha\b`, 'gi'))) hallados.add(m[0]);
  }
  if (sinAlias) {
    for (const m of sql.matchAll(new RegExp(String.raw`\bFROM\s+(?:public\.)?pedidos\s+WHERE\b((?:(?!\bSELECT\b|\bUNION\b|\bGROUP BY\b)[^;])*)`, 'gi'))) {
      const c = new RegExp(String.raw`(?<![.\w])fecha${COMPARA}`, 'i').exec(m[1]);
      if (c) hallados.add(c[0]);
    }
  }
  return [...hallados];
}
