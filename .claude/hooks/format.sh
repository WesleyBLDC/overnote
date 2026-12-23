#!/usr/bin/env bash
# Claude Code runs this after every Edit and Write: it formats the edited file with Prettier.
# It works from the root of the checkout that holds the file, because Prettier reads .prettierignore there and the
# main checkout's one skips .claude/worktrees/.
file=$(jq -r '.tool_input.file_path // empty')
case "$file" in "$CLAUDE_PROJECT_DIR"/*) ;; *) exit 0 ;; esac
cd "$(git -C "$(dirname "$file")" rev-parse --show-toplevel)" || exit
exec "$CLAUDE_PROJECT_DIR/node_modules/.bin/prettier" --write --ignore-unknown --log-level warn "$file"
