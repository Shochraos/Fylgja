#!/usr/bin/env bash
# Prints the image tags for one pushed ref, one per line.
# Usage: image-tags.sh <ref type> <ref name> < remote tag names
#   branch main -> latest
#   tag vX.Y.Z  -> X.Y.Z, plus release when it is the highest stable version
#   tag vX.Y.Z-pre -> X.Y.Z-pre
# Any other ref fails without printing a tag.
set -euo pipefail

ref_type="${1:-}"
ref_name="${2:-}"
number='(0|[1-9][0-9]*)'
stable="^v$number\\.$number\\.$number\$"
pre_release="^v$number\\.$number\\.$number-[0-9A-Za-z.-]+\$"

refuse() {
  echo "$1" >&2
  exit 1
}

case "$ref_type" in
  branch)
    [[ "$ref_name" == main ]] || refuse "Only main publishes an image, not the branch $ref_name."
    echo latest
    ;;
  tag)
    version="${ref_name#v}"
    (( ${#version} <= 128 )) || refuse "The version in $ref_name is longer than the 128 characters an image tag can hold."
    if [[ "$ref_name" =~ $pre_release ]]; then
      echo "$version"
      exit 0
    fi
    [[ "$ref_name" =~ $stable ]] || refuse "The tag $ref_name is no version of the form vX.Y.Z or vX.Y.Z-pre."
    highest="$( (grep -E "$stable" || true) | sort -V | tail -n 1)"
    echo "$version"
    if [[ "$highest" == "$ref_name" ]]; then echo release; fi
    ;;
  *)
    refuse "Unknown ref type $ref_type."
    ;;
esac
