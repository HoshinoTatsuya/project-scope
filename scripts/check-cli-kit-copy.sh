#!/usr/bin/env bash
# src/cli-kit is shared by the command-line tools of the package family and copied verbatim between their
# repositories. This compares this repository's copy with another repository's: any difference, or a missing
# copy there, fails. It does not skip when the other repository is absent ("not compared" must not read as
# "identical"); the CI job clones the other repository first and fails if it cannot.
#
# Run: scripts/check-cli-kit-copy.sh <path of the other repository>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OTHER="${1:?usage: scripts/check-cli-kit-copy.sh <path of the other repository>}"
if [[ ! -d "${OTHER}/src/cli-kit" ]]; then
  echo "cli-kit copy: ${OTHER}/src/cli-kit does not exist" >&2
  exit 1
fi
count="$(find "${ROOT}/src/cli-kit" -type f | wc -l | tr -d ' ')"
if [[ "${count}" -lt 10 ]]; then
  echo "cli-kit copy: only ${count} files in ${ROOT}/src/cli-kit, the comparison would prove nothing" >&2
  exit 1
fi
if diff -r "${ROOT}/src/cli-kit" "${OTHER}/src/cli-kit"; then
  echo "cli-kit copy: identical (${count} files)"
else
  echo "cli-kit copy: ${ROOT}/src/cli-kit and ${OTHER}/src/cli-kit differ" >&2
  exit 1
fi
