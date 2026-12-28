#!/bin/sh
# Fetches the programs of a release into a directory: each by version, and only when its checksum is the one written
# here. A new version is a change of this file, with the checksum its own project publishes.
# Usage: sh tools/release/tools.sh <directory> <name>…
set -eu
into=$1
shift
mkdir -p "$into"
cd "$into"
case "$(uname -m)" in
  x86_64) machine=amd64 ;;
  aarch64) machine=arm64 ;;
  *) echo "tools.sh: no program for $(uname -m)" >&2; exit 1 ;;
esac
fetch() { curl --fail --silent --show-error --location --proto '=https' --retry 3 --output "$1" "$2" && echo "$3  $1" | sha256sum --check --strict; }
github=https://github.com
for name in "$@"; do
  case "$name-$machine" in
    cosign-amd64) fetch cosign $github/sigstore/cosign/releases/download/v3.1.7/cosign-linux-amd64 51c91de4d1a42872db0067b48518175e8cb08f6c1d53c21bdc8cb1c552f53afe ;;
    cosign-arm64) fetch cosign $github/sigstore/cosign/releases/download/v3.1.7/cosign-linux-arm64 c84ae4e7cf6e53144927a255cc74f160d737d916332d2e78eec681ec33b90977 ;;
    syft-amd64) fetch syft.tar.gz $github/anchore/syft/releases/download/v1.58.0/syft_1.58.0_linux_amd64.tar.gz 8bf6b1b9f1cd0b9eaca595f8f4b45f5d2815850a5b0f78d31fac0023772d24e8 ;;
    syft-arm64) fetch syft.tar.gz $github/anchore/syft/releases/download/v1.58.0/syft_1.58.0_linux_arm64.tar.gz 3d9c44f7ce58599d3bd81461dfec1db79d0df5590485376831b079896448b1e2 ;;
    grype-amd64) fetch grype.tar.gz $github/anchore/grype/releases/download/v0.124.0/grype_0.124.0_linux_amd64.tar.gz eac3d7bfde660dcf286c32da3e470e1dd957fe5fe31bf4b32967587b35fb28fe ;;
    grype-arm64) fetch grype.tar.gz $github/anchore/grype/releases/download/v0.124.0/grype_0.124.0_linux_arm64.tar.gz aa47fcf12b17facbb55c7d620ce2eb819e2bc4a2fd3f1b5a67c416532cb5f145 ;;
    oras-amd64) fetch oras.tar.gz $github/oras-project/oras/releases/download/v1.5.0/oras_1.5.0_linux_amd64.tar.gz a3f9600ede822fa0eacc1160cb27243c1253f62cf2ddada7bebe203c551e6bb6 ;;
    oras-arm64) fetch oras.tar.gz $github/oras-project/oras/releases/download/v1.5.0/oras_1.5.0_linux_arm64.tar.gz 26a0cc897d9237b828c997b767d096798cdb46184183e20765d623edaf3eba95 ;;
    helm-amd64) fetch helm.tar.gz https://get.helm.sh/helm-v4.3.2-linux-amd64.tar.gz d1c0278d46beab79582d7e50f5b3dc206944ba8e577cde618513fd07daa53983 ;;
    helm-arm64) fetch helm.tar.gz https://get.helm.sh/helm-v4.3.2-linux-arm64.tar.gz df31cb61680ef728f82c770e5280dd565617bee6b039d37e85c677288be4bbb0 ;;
    kubectl-amd64) fetch kubectl https://dl.k8s.io/release/v1.37.0/bin/linux/amd64/kubectl 6129359f4e1f3848a5572ccb0b26cf28b8ca08cef38c95a765b2f64a2c961a2f ;;
    tofu-amd64) fetch tofu.tar.gz $github/opentofu/opentofu/releases/download/v1.13.13/tofu_1.13.13_linux_amd64.tar.gz a3abfbe70027d0fe860b3c47d8fb4cdc7c306a74cc7ffaf1761cd7a99234088f ;;
    tofu-arm64) fetch tofu.tar.gz $github/opentofu/opentofu/releases/download/v1.13.13/tofu_1.13.13_linux_arm64.tar.gz 379df860e3b0961bb78d25762a6ef2b670a461cf40df4da9684221b4d9625a8e ;;
    *) echo "tools.sh: $name is not on the list for $machine" >&2; exit 1 ;;
  esac
  if [ -f "$name.tar.gz" ]; then
    if [ "$name" = helm ]; then tar --extract --gzip --file helm.tar.gz --strip-components 1 "linux-$machine/helm"; else tar --extract --gzip --file "$name.tar.gz" "$name"; fi
    rm "$name.tar.gz"
  fi
  chmod 0755 "$name"
done
