#!/bin/sh
# A registry on this machine and for this job alone, on localhost:5000. What it holds is gone with the job.
set -eu
docker run --detach --name release-registry --publish 127.0.0.1:5000:5000 docker.io/library/registry@sha256:b16f50434f3fc0f545c4b340b166b0d80f229c027859729bff1407396d006586 > /dev/null
for _ in $(seq 60); do
  if curl --silent --fail --output /dev/null http://localhost:5000/v2/; then exit 0; fi
  sleep 0.5
done
docker logs release-registry >&2
exit 1
