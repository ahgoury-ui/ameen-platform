#!/bin/sh
# Puts a release onto this machine, or a newer one beside the one that runs. Run it as root.
# Usage: sh install.sh <release> <node>
#   <release>  a directory with what tools/assemble-image.mjs puts together, its packs signed for the release
#   <node>     the program of Node 24
# What is there of settings and secrets is left alone. Nothing is started.
set -eu
release="${1:?name the directory of the release}"
node="${2:?name the program of Node 24}"
here="$(cd "$(dirname "$0")" && pwd)"
[ "$(id -u)" = 0 ] || { echo 'install: run it as root' >&2; exit 1; }
[ -f "$release/tools/serve.mjs" ] || { echo "install: $release is no release" >&2; exit 1; }
case "$("$node" --version)" in v24.*) ;; *) echo "install: $node is not Node 24" >&2; exit 1 ;; esac

getent group ameen >/dev/null || groupadd --system ameen
nologin="$(command -v nologin || echo /bin/false)"
for user in ameen ameen-reader; do
  getent passwd "$user" >/dev/null || useradd --system --gid ameen --no-create-home --home-dir / --shell "$nologin" "$user"
done

# Named by what is in it: the same release has the same name, and another never takes its place.
sum="$(cd "$release" && find . -type f -exec sha256sum {} + | sort | sha256sum | cut -c1-16)"
to="/opt/ameen/releases/$sum"
install -d -m 0755 /opt/ameen /opt/ameen/releases /opt/ameen/node /opt/ameen/node/bin
if [ ! -d "$to" ]; then
  rm -rf "$to.new"
  cp -R "$release" "$to.new"
  chown -R root:root "$to.new"
  chmod -R u=rwX,go=rX "$to.new"
  mv "$to.new" "$to"
fi
install -m 0755 "$node" /opt/ameen/node/bin/node.new
mv /opt/ameen/node/bin/node.new /opt/ameen/node/bin/node
# Where to go back to: the release that was there before this one.
before="$(readlink /opt/ameen/current || true)"
if [ -n "$before" ] && [ "$before" != "$to" ]; then
  ln -sfn "$before" /opt/ameen/previous.new
  mv -T /opt/ameen/previous.new /opt/ameen/previous
fi
ln -sfn "$to" /opt/ameen/current.new
mv -T /opt/ameen/current.new /opt/ameen/current

install -d -m 0755 /etc/ameen /var/lib/ameen-models
install -d -m 0700 /etc/ameen/secrets
install -d -m 0700 -o ameen -g ameen /var/backups/ameen
umask 077
random() { "$node" -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"; }
keep() {
  [ ! -e "/etc/ameen/secrets/$1" ] || return 0
  cat > "/etc/ameen/secrets/$1.new"
  [ -s "/etc/ameen/secrets/$1.new" ] || { echo "install: $1 could not be made" >&2; exit 1; }
  mv "/etc/ameen/secrets/$1.new" "/etc/ameen/secrets/$1"
}
[ -e /etc/ameen/secrets/api-key-pepper ] || random | keep api-key-pepper
[ -e /etc/ameen/secrets/backup-key ] || random | keep backup-key
[ -e /etc/ameen/secrets/signing-key ] || (cd "$to" && "$node" tools/make-signing-key.mjs) | keep signing-key
# Whoever loses it loses what the tenants stored: keep a copy apart from the backups.
[ -e /etc/ameen/secrets/wrapping-key ] || (cd "$to" && "$node" tools/make-wrapping-key.mjs) | keep wrapping-key
# The services name all of them, so each must be there. These say that nobody has filled them in.
for name in model-key service-url owner-url backup-url collector-headers; do echo none | keep "$name"; done
umask 022
[ -e /etc/ameen/ameen.env ] || install -m 0644 "$here/ameen.env.example" /etc/ameen/ameen.env
[ -e /etc/ameen/caddy.env ] || printf 'AMEEN_HOSTS=chat.shop.example, platform.example\nAMEEN_UPSTREAM=127.0.0.1:8080\n' > /etc/ameen/caddy.env
for name in settings model-routes; do
  [ -e "/etc/ameen/$name.json" ] || install -m 0644 "$here/../compose/config/$name.example.json" "/etc/ameen/$name.json"
done
install -m 0644 "$here/ameen.service" "$here/ameen-reader.service" "$here/ameen-migrate.service" "$here/ameen-backup.service" "$here/ameen-backup.timer" "$here/ameen-restore@.service" /etc/systemd/system/
systemctl daemon-reload
# Public, and read by the user of the server, whatever umask it was copied with.
if [ -e /etc/ameen/pack-keys.json ]; then chmod 0644 /etc/ameen/pack-keys.json; else echo 'install: put the public keys of the release into /etc/ameen/pack-keys.json (install -m 0644)'; fi
# Without this a machine runs for months without a copy, and nobody is told.
if grep -q '^STORE=postgres' /etc/ameen/ameen.env && [ "$(cat /etc/ameen/secrets/backup-url)" = none ]; then
  echo 'install: NO BACKUPS CAN BE MADE: write the address of the role ameen_backup into /etc/ameen/secrets/backup-url' >&2
fi
systemctl is-enabled --quiet ameen-backup.timer || echo 'install: NOBODY MAKES BACKUPS YET: systemctl start ameen-backup && systemctl enable --now ameen-backup.timer' >&2
echo "install: $to is in place; nothing was started. With PostgreSQL: systemctl start ameen-migrate. Then, the first time, after a look through /etc/ameen: systemctl enable --now ameen-reader ameen; after that: systemctl restart ameen-reader ameen"
