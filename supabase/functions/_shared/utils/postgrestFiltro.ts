// Armado de patrones para `.or()` de PostgREST (Bot-B18, #1690).
//
// Antes se escapaba `%_,().:` con `\` y se dejaba el valor SIN comillas
// (`nombre.ilike.%Pérez\, Juan%`). Fuera de comillas dobles, PostgREST no
// interpreta la barra: la coma igual corta el término y el filtro queda
// roto ("Pérez, Juan" buscaba `%Pérez\` y después un término `Juan%` mal
// formado). La gramática de PostgREST manda otra cosa: un valor con
// caracteres reservados (`,` `.` `:` `(` `)`) va entre comillas dobles, y
// adentro la barra sólo escapa `"` y `\`.
//
// Dos capas, en este orden:
//   1. LIKE: `\`, `%` y `_` del usuario se escapan con `\` para que valgan
//      literal (el escape por defecto de LIKE es la barra).
//   2. Comillas de PostgREST: `\` y `"` se escapan con `\`. Por eso el `%`
//      literal sale como `\\%` en la URL: PostgREST le saca una barra y a
//      Postgres le llega `\%`.

/** Patrón `%texto%` listo para usar como valor de `ilike` dentro de un `.or()`. */
export function patronContieneOr(texto: string): string {
  // El `*` también: PostgREST lo convierte en `%` en un like/ilike, así que sin
  // escapar sería un comodín. Escapado llega a Postgres como `\%`, un literal:
  // no hace de comodín (la revisión de #1757).
  const like = texto.replace(/[\\%_*]/g, "\\$&");
  const entreComillas = `%${like}%`.replace(/[\\"]/g, "\\$&");
  return `"${entreComillas}"`;
}

/** `.or()` de "nombre o código contiene el texto", sin romperse con comas, puntos ni comillas. */
export function filtroOrNombreCodigo(texto: string): string {
  const patron = patronContieneOr(texto);
  return `nombre.ilike.${patron},codigo.ilike.${patron}`;
}
