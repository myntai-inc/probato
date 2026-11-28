#!/bin/sh
# Fetch Mattermost's migration 000227 (AGPL-3.0, not vendored here) at a pinned commit.
set -eu
REV=d4d4e42a7a
DIR="$(cd "$(dirname "$0")" && pwd)/cases/mattermost-000227/migrations"
mkdir -p "$DIR"
for f in 000227_move_auto_add_to_membership_rule.up.sql 000227_move_auto_add_to_membership_rule.down.sql; do
  curl -fsSL "https://raw.githubusercontent.com/mattermost/mattermost/$REV/server/channels/db/migrations/postgres/$f" -o "$DIR/$f"
done
echo "fetched into $DIR"
