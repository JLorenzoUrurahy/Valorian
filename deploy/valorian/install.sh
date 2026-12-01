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

old() { [ -f .env ] && grep -E "^$1=" .env | cut -d= -f2- || true; }
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# Servidor só para o Valorian: ele mesmo cuida do HTTPS nas portas 80 e 443.
# Servidor já com outro projeto: se 80/443 estão ocupadas, o Valorian fica
# numa porta interna e o proxy que já existe (nginx, Caddy...) aponta para ela.
MODE="$(old VALORIAN_MODE)"
if [ -z "$MODE" ]; then
  if port_busy 80 || port_busy 443; then MODE=proxy; else MODE=caddy; fi
fi
PORT="$(old VALORIAN_PORT)"
if [ "$MODE" = proxy ] && [ -z "$PORT" ]; then
  PORT=8380
  while port_busy "$PORT"; do PORT=$((PORT + 1)); done
fi

( umask 077; printf 'DOMAIN=%s\nVALORIAN_IMAGE=%s\nVALORIAN_MODE=%s\nVALORIAN_PORT=%s\n' "$DOMAIN" "$IMAGE" "$MODE" "$PORT" > .env )

if [ "$MODE" = caddy ]; then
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
else
cat > docker-compose.yml <<'YAML'
services:
  valorian:
    image: ${VALORIAN_IMAGE}
    restart: unless-stopped
    environment:
      VALORIAN_ISSUER: https://${DOMAIN}/auth
    # Só este servidor enxerga a porta; o HTTPS fica com o proxy que já existe.
    ports: ["127.0.0.1:${VALORIAN_PORT}:8080"]
    volumes:
      - data:/data

volumes:
  data:
YAML
fi

say "3/5 Baixando o Valorian"
if ! docker compose pull valorian; then
  die "não consegui baixar $IMAGE. Se o pacote no GitHub for privado, rode 'docker login ghcr.io' (usuário do GitHub e um token com permissão read:packages) e repita."
fi

say "4/5 Iniciando"
if [ "$MODE" = caddy ] && command -v ufw >/dev/null; then
  ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null
fi
docker compose up -d

say "5/5 Sua conta"
if docker compose exec -T valorian node cli.mjs list | grep -q '@'; then
  echo "Já existe conta. Para criar outra: cd $DIR && docker compose exec valorian node cli.mjs create-user"
else
  docker compose exec valorian node cli.mjs create-user
fi

if [ "$MODE" = proxy ]; then
  say "Falta um passo: ligar o endereço ao Valorian no proxy que já roda neste servidor"
  cat <<TXT
As portas 80/443 já estavam em uso por outro projeto, então o Valorian ficou em
127.0.0.1:$PORT. Acrescente um site para $DOMAIN no proxy que já existe:

Caddy (Caddyfile):
  $DOMAIN {
      reverse_proxy 127.0.0.1:$PORT
  }

nginx (depois rode: certbot --nginx -d $DOMAIN):
  server {
      server_name $DOMAIN;
      client_max_body_size 200m;
      location / {
          proxy_pass http://127.0.0.1:$PORT;
          proxy_http_version 1.1;
          proxy_set_header Upgrade \$http_upgrade;
          proxy_set_header Connection "upgrade";
          proxy_set_header Host \$host;
          proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
          proxy_set_header X-Forwarded-Proto \$scheme;
          proxy_read_timeout 1h;
      }
  }
TXT
fi

say "Pronto: https://$DOMAIN"
cat <<TXT
Comandos úteis (dentro de $DIR):
  Atualizar:       docker compose pull && docker compose up -d
  Trocar a senha:  docker compose exec valorian node cli.mjs set-password
  Registros:       docker compose logs -f valorian
TXT
