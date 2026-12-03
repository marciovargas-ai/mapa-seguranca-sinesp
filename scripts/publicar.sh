#!/usr/bin/env bash
# Publica no ramo atual os arquivos gerados por um robô, com novas tentativas.
#
# Uso: bash scripts/publicar.sh "Mensagem do commit" caminho1 [caminho2 ...]
#
# O push pode falhar por motivos passageiros: outro robô publicou antes
# (rejeição "fetch first") ou erro interno do GitHub (ex.: "fatal error in
# commit_refs_rules", que derrubou o robô de bairros do OSM em 03/12/2026).
# Cada tentativa traz o que mudou no remoto, reaplica o commit do robô por
# cima (em conflito, vale o dado novo do robô) e tenta de novo, esperando um
# pouco mais a cada vez. Só falha depois de esgotar as tentativas.
set -uo pipefail

MSG="$1"; shift
TENTATIVAS="${PUBLICAR_TENTATIVAS:-6}"
RAMO="$(git rev-parse --abbrev-ref HEAD)"

git config user.name "robo-sinesp"
git config user.email "robo-sinesp@users.noreply.github.com"

git add -- "$@"
if git diff --cached --quiet; then
  echo "Nada mudou; nada a publicar."
  exit 0
fi
git commit -q -m "$MSG"

for i in $(seq 1 "$TENTATIVAS"); do
  if git pull -q --rebase -X theirs origin "$RAMO" || { git rebase --abort 2>/dev/null; false; }; then
    if git push origin "HEAD:$RAMO"; then
      echo "Publicado na tentativa $i."
      exit 0
    fi
  fi
  ESPERA=$((i * 20))
  echo "::warning::Tentativa $i de $TENTATIVAS falhou; nova tentativa em ${ESPERA}s."
  sleep "$ESPERA"
done

echo "::error::Não foi possível publicar depois de $TENTATIVAS tentativas."
exit 1
