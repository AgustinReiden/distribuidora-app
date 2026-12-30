#!/bin/bash
# ¿El cambio entre dos commits toca algo que miran los gates o los ensayos de SQL? Lo usa
# .github/workflows/sql-local.yml, que corre en todos los PR y termina enseguida si no hay nada de SQL.
#
#   bash scripts/ci/toca-sql.sh <base> <cabeza>
#
# Escribe `sql=true` o `sql=false` (y en $GITHUB_OUTPUT, si está). Si no puede comparar, sale con
# error y no escribe nada: «no sé» no es «no hay SQL», y ese verde dejaría entrar una migración rota.
set -u

BASE="${1:-}"
CABEZA="${2:-}"
if [ -z "$BASE" ] || [ -z "$CABEZA" ]; then
  echo "::error::toca-sql.sh necesita los dos commits a comparar." >&2
  exit 2
fi
for c in "$BASE" "$CABEZA"; do
  if ! git rev-parse --verify --quiet "$c^{commit}" > /dev/null; then
    echo "::error::toca-sql.sh no encuentra el commit $c: no se puede saber si el cambio toca SQL." >&2
    exit 2
  fi
done

# Los `*.espejo.json` de src son la otra mitad de los gates de espejo: cambiarlos solos también los rompe.
# `--no-renames`: mudar un archivo afuera de estas carpetas es borrarlo de acá.
git diff --quiet --no-renames "$BASE" "$CABEZA" -- \
  ':(top)migrations' \
  ':(top)scripts' \
  ':(top,glob)src/**/*.espejo.json' \
  ':(top).github/workflows/sql-local.yml' \
  ':(top).github/workflows/esquema-base.yml'
case $? in
  0) SQL=false ;;
  1) SQL=true ;;
  *) echo "::error::git no pudo comparar $BASE con $CABEZA." >&2; exit 2 ;;
esac

echo "sql=$SQL"
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "sql=$SQL" >> "$GITHUB_OUTPUT"; fi
