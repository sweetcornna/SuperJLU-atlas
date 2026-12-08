#!/bin/bash

apple="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

release_inputs() {
  : "${ASC_KEY_PATH:?请设置 ASC_KEY_PATH，指向 App Store Connect 的 .p8 文件}"
  : "${ASC_KEY_ID:?请设置 ASC_KEY_ID}"
  : "${ASC_ISSUER_ID:?请设置 ASC_ISSUER_ID}"
  : "${APPLE_TEAM_ID:?请设置 APPLE_TEAM_ID}"
  if [[ ! -f "$ASC_KEY_PATH" || ! -r "$ASC_KEY_PATH" ]]; then
    printf 'ASC_KEY_PATH 指向的私钥文件不可读。\n' >&2
    return 1
  fi

  mkdir -p "$1"
  out="$(cd "$1" && pwd)"
  work="$(mktemp -d "${TMPDIR:-/tmp}/superjlu-$2.XXXXXX")"
  version=()
  if [[ -n "${APPLE_VERSION:-}" ]]; then
    version+=("MARKETING_VERSION=$APPLE_VERSION")
  fi
  if [[ -n "${APPLE_BUILD_NUMBER:-}" ]]; then
    version+=("CURRENT_PROJECT_VERSION=$APPLE_BUILD_NUMBER")
  fi
}

signing_output() {
  /usr/bin/perl -pe '
    for my $name (qw(ASC_KEY_PATH ASC_KEY_ID ASC_ISSUER_ID APPLE_TEAM_ID)) {
      my $value = $ENV{$name};
      s/\Q$value\E/[redacted]/g if defined($value) && length($value);
    }
  '
}
