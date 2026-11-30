#!/usr/bin/env bash
# Instala o Valorian num servidor Ubuntu 24.04. Rode como root:
#   bash install.sh
# Pode ser repetido: mantém os dados e a configuração já feitos.
set -euo pipefail

DIR="${VALORIAN_DIR:-/opt/valorian}"
IMAGE="${VALORIAN_IMAGE:-ghcr.io/jlorenzoururahy/valorian:latest}"

say()  { printf '\n\033[1m%s\033[0m\n' "$*"; }
die()  { printf '\033[31mErro: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "rode como root (sudo bash install.sh)."

say "1/5 Docker"
if ! command -v docker >/dev/null; then
  apt-get update -qq && apt-get install -y -qq curl ca-certificates >/dev/null
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null || die "o plugin docker compose não está instalado."

say "2/5 Endereço"
mkdir -p "$DIR" && cd "$DIR"
DOMAIN="$( [ -f .env ] && grep -E '^DOMAIN=' .env | cut -d= -f2- || true)"
if [ -z "$DOMAIN" ]; then
  read -r -p "Endereço do Valorian, sem https:// (ex.: valorian.seudominio.com.br): " DOMAIN </dev/tty
fi
DOMAIN="$(printf '%s' "$DOMAIN" | tr 'A-Z' 'a-z')"; DOMAIN="${DOMAIN#https://}"; DOMAIN="${DOMAIN%/}"
[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || die "endereço inválido: $DOMAIN"
SERVER_IP="$(curl -fsS https://api.ipify.org || true)"
DNS_IP="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1{print $1}' || true)"
if [ -n "$SERVER_IP" ] && [ "$SERVER_IP" != "$DNS_IP" ]; then
  printf '\033[33m! %s aponta para "%s", mas este servidor é %s. O HTTPS só funciona quando o DNS apontar para cá.\033[0m\n' "$DOMAIN" "${DNS_IP:-nada}" "$SERVER_IP"
fi

( umask 077; printf 'DOMAIN=%s\nVALORIAN_IMAGE=%s\n' "$DOMAIN" "$IMAGE" > .env )

cat > docker-compose.yml <<'YAML'
services:
  valorian:
    image: ${VALORIAN_IMAGE}
    restart: unless-stopped
    environment:
      VALORIAN_ISSUER: https://${DOMAIN}/auth
    volumes:
      - data:/data

  # HTTPS automático. O domínio precisa apontar para o IP do servidor.
  caddy:
    image: caddy:2
    restart: unless-stopped
    depends_on: [valorian]
    ports: ["80:80", "443:443"]
    command: caddy reverse-proxy --from ${DOMAIN} --to valorian:8080
    volumes:
      - caddy:/data

volumes:
  data:
  caddy:
YAML

say "3/5 Baixando o Valorian"
if ! docker compose pull valorian; then
  die "não consegui baixar $IMAGE. Se o pacote no GitHub for privado, rode 'docker login ghcr.io' (usuário do GitHub e um token com permissão read:packages) e repita."
fi

say "4/5 Iniciando"
if command -v ufw >/dev/null; then ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null; fi
docker compose up -d

say "5/5 Sua conta"
if docker compose exec -T valorian node cli.mjs list | grep -q '@'; then
  echo "Já existe conta. Para criar outra: cd $DIR && docker compose exec valorian node cli.mjs create-user"
else
  docker compose exec valorian node cli.mjs create-user
fi

say "Pronto: https://$DOMAIN"
cat <<TXT
Comandos úteis (dentro de $DIR):
  Atualizar:       docker compose pull && docker compose up -d
  Trocar a senha:  docker compose exec valorian node cli.mjs set-password
  Registros:       docker compose logs -f valorian
TXT
