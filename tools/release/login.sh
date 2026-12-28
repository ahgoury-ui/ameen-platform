#!/bin/sh
# Signs in to the registry a release goes to. The token GitHub gives a job is for GitHub's own registry and is
# shown to no other: there a name and a password of that registry are needed.
#   IMAGE_NAME; NAME and PASSWORD of the registry; TOKEN and GITHUB_ACTOR, for ghcr.io alone
set -eu
registry=${IMAGE_NAME%%/*}
if [ "$registry" = ghcr.io ]; then
  name=${NAME:-$GITHUB_ACTOR}
  password=${PASSWORD:-$TOKEN}
elif [ -n "${NAME:-}" ] && [ -n "${PASSWORD:-}" ]; then
  name=$NAME
  password=$PASSWORD
else
  echo "login.sh: $registry needs the variable REGISTRY_USERNAME and the secret REGISTRY_PASSWORD of the environment release" >&2
  exit 1
fi
printf '%s' "$password" | oras login "$registry" --username "$name" --password-stdin
