# One image for every topology (docs/plan/2-ARCHITECTURE.md, section 7; decision 0098).
#
#   docker build -f deploy/docker/Dockerfile -t ameen .
#       packs with the public development key: such an image does not start in production
#   docker build -f deploy/docker/Dockerfile --build-arg PACKS=release --build-arg PACK_KEY_ID=<id> --secret id=pack_key,src=<file> -t ameen .
#       packs signed with the key of the release; the key is in no layer. The id is in the file of its public half
#
# The bases are named by digest. The word before it is for people and is not looked at.
FROM docker.io/library/node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS build
ARG PACKS=development
WORKDIR /src
COPY .npmrc package.json package-lock.json ./
COPY packages packages
COPY apps apps
RUN npm ci --no-audit --no-fund
COPY . .
RUN node_modules/.bin/tsc -b packages/server packs apps/widget && node tools/build-console.mjs && node tools/assemble-image.mjs /out/app
# Signed after it was put together, so that nothing of the key can have been copied. A build does not notice
# another secret and would take the layer that the old key signed: the id is what tells it.
ARG PACK_KEY_ID=
RUN --mount=type=secret,id=pack_key,required=false \
  case "$PACKS" in \
    release) node tools/sign-packs.mjs --release --key /run/secrets/pack_key --key-id "$PACK_KEY_ID" --root /out/app ;; \
    development) echo 'packs with the development key: not for production' ;; \
    *) echo 'PACKS is release or development' >&2; exit 1 ;; \
  esac
# Everything belongs to root and can be written by nobody, whichever user it runs as. The one directory
# is where the reader makes its socket: its user writes there, and the group, which the server has, may only look.
RUN chmod -R u=rwX,go=rX /out/app && install -d -o 65533 -g 0 -m 0750 /out/run/ameen-reader

FROM gcr.io/distroless/nodejs24-debian13:nonroot@sha256:5fdb66b60fd1637afb585b529db7d4a3c58df77d6deecae93e6fb918844497fe
ARG PACKS=development
ARG PACK_KEY_ID=
ARG VERSION=0.0.0
ARG REVISION=unknown
LABEL org.opencontainers.image.title="ameen-platform" org.opencontainers.image.version="$VERSION" org.opencontainers.image.revision="$REVISION" ameen.packs="$PACKS" ameen.pack-key="$PACK_KEY_ID"
COPY --from=build /out/ /
WORKDIR /app
# Production unless somebody says otherwise: a container that is started without its settings names what is missing and ends.
ENV NODE_ENV=production APP_ENV=production HOST=0.0.0.0 PORT=8080
# Any other user works as well. Group 0 is the one an arbitrary user of OpenShift has.
USER 65532:0
EXPOSE 8080
STOPSIGNAL SIGTERM
# Distroless starts Node with this. The reader of documents is the same image with tools/serve-reader.mjs.
CMD ["tools/serve.mjs"]
