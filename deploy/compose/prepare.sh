#!/bin/sh
# Makes the secrets of this machine, once. What is there already is left alone.
# Usage: AMEEN_IMAGE=<image@digest> [ENGINE=docker|podman] sh prepare.sh
set -eu
cd "$(dirname "$0")"
: "${AMEEN_IMAGE:?name the image of the release with its digest}"
engine="${ENGINE:-docker}"

umask 077
mkdir -p secrets models backups
# Nobody but the owner of this directory can reach the files in it. The files themselves can be read,
# because a container is given each one by itself and its user is not a user of this machine.
chmod 0700 secrets backups
chmod 0755 models

inside() { "$engine" run --rm --network none --read-only --cap-drop ALL "$AMEEN_IMAGE" "$@"; }
# Written under another name first, so that a run that was cut off leaves no half of a secret.
keep() {
  if [ -s "secrets/$1" ]; then return 0; fi
  cat > "secrets/$1.new"
  [ -s "secrets/$1.new" ] || { rm -f "secrets/$1.new"; echo "prepare: $1 could not be made" >&2; exit 1; }
  chmod 0444 "secrets/$1.new"
  mv "secrets/$1.new" "secrets/$1"
  echo "prepare: made secrets/$1"
}
random() { inside -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"; }

for name in postgres-password owner-password service-password backup-password backup-key api-key-pepper; do
  [ -s "secrets/$name" ] || random | keep "$name"
done
# base64url has no sign that would mean something in an address.
printf 'postgres://ameen_owner:%s@postgres:5432/ameen' "$(cat secrets/owner-password)" | keep owner-url
printf 'postgres://ameen_service:%s@postgres:5432/ameen' "$(cat secrets/service-password)" | keep service-url
printf 'postgres://ameen_backup:%s@postgres:5432/ameen' "$(cat secrets/backup-password)" | keep backup-url
[ -s secrets/signing-key ] || inside tools/make-signing-key.mjs | keep signing-key
# Whoever loses it loses what the tenants stored: keep a copy apart from the backups of the database.
[ -s secrets/wrapping-key ] || inside tools/make-wrapping-key.mjs | keep wrapping-key
if [ ! -s secrets/model-key ]; then
  echo 'prepare: put the key of the model provider into secrets/model-key (chmod 0444), or one word where it needs none' >&2
fi
for name in settings model-routes; do
  if [ ! -e "config/$name.json" ]; then cp "config/$name.example.json" "config/$name.json"; chmod 0644 "config/$name.json"; echo "prepare: look through config/$name.json"; fi
done
# Backups belong to whoever runs this: the container that writes them has the same user. An engine that
# runs without root gives its own root that user.
backup_user="$(id -u):0"
if [ "$engine" = podman ] && [ "$(id -u)" != 0 ]; then backup_user=0:0; fi
if [ ! -e .env ]; then echo "prepare: write BACKUP_USER=$backup_user into .env, or run this again when it is there" >&2
elif ! grep -q '^BACKUP_USER=' .env; then printf 'BACKUP_USER=%s\n' "$backup_user" >> .env; echo "prepare: BACKUP_USER=$backup_user is in .env"; fi
# No secret is in these. The users in the containers are none of this machine's, so whatever the umask was, others must be able to read.
chmod a+rx config
chmod a+r config/*.json postgres/10-roles.sh ../caddy/Caddyfile
[ -e config/pack-keys.json ] || echo 'prepare: put the public keys of the release into config/pack-keys.json (install -m 0644)' >&2
