#!/usr/bin/env bash
# Puts the pinned Chronos-3 mini model (Amazon, Apache-2.0) into a folder. A file that is already there and right stays.
# Usage: fetch-model.sh <folder>
set -euo pipefail

revision=beab35ff4ac40b6a0c1c814cc2911c87af64cc2f
folder=${1:?Usage: fetch-model.sh <folder>}

is_right() {
  [[ -f $1 ]] && sha256sum --check --status <<<"$2  $1"
}

fetch() {
  local name=$1 sum=$2
  if is_right "$folder/$name" "$sum"; then
    return
  fi
  curl --fail --silent --show-error --location --retry 3 --output "$download/$name" \
    "https://huggingface.co/amazon/chronos-3-mini/resolve/$revision/$name"
  if ! is_right "$download/$name" "$sum"; then
    echo "fetch-model.sh: $name does not have the pinned checksum" >&2
    exit 1
  fi
  mv -- "$download/$name" "$folder/$name"
}

mkdir -p -- "$folder"
# The files move within one file system, so an interrupted run leaves no half file under its final name.
download=$(mktemp -d -- "$folder/.download.XXXXXX")
trap 'rm -rf -- "$download"' EXIT
fetch config.json 3cef5aa4c2a8621292c12b2918b43a817a303efca30af38859726c4245a7b014
fetch model.safetensors dc42c2b3f18cfac3838af76fc325a54a88ddf44b170268a80f719b133504ca4c
