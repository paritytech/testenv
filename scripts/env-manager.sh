#!/usr/bin/env bash
# Spawns, waits for, collects the logs of and deletes an instance on env-manager
# (paritytech/testenv-manager).
#
#   scripts/env-manager.sh definition <definition.yaml> [overrides]   prints the definition as JSON,
#                                     with the overrides (JSON, see README.md) applied
#   scripts/env-manager.sh spawn <environment> <definition.yaml> [overrides]   prints the instance id;
#                                     the definition replaces the one merged on testenv's main
#   scripts/env-manager.sh urls <instance id>    prints instance_url=<API URL> and ui_url=<web UI URL>
#   scripts/env-manager.sh get <instance id>     prints its detail
#   scripts/env-manager.sh wait <instance id>    once it runs, prints its stack descriptor URL,
#                                     or an empty line when it doesn't publish one
#   scripts/env-manager.sh logs <instance id> <dir>  saves its detail, events, bite log and pods' logs
#   scripts/env-manager.sh delete <instance id>  succeeds when the instance is already gone or being deleted
#   scripts/env-manager.sh conclude <instance id> <dir>  logs, then delete, also when logs fails
#
# ENV_MANAGER_API_KEY is the key. spawn reads ENV_MANAGER_BITE (fresh, the default, or auto)
# and ENV_MANAGER_DESCRIPTION. The instance is owned by the calling workflow run.
set -euo pipefail

base="${ENV_MANAGER_URL:-https://env-manager.netbird.parity.io}"
api="$base/api/v1"
owner="github:${GITHUB_REPOSITORY:-local}/${GITHUB_WORKFLOW:-}#${GITHUB_RUN_ID:-0}"
# Prints the last attempt's body only: with -o, curl truncates the file before a retry,
# where on stdout it would append the retry's body to the failed attempt's.
call_api() {
  local body_file status=0
  body_file=$(mktemp)
  curl -sS --fail-with-body --max-time 60 --retry 3 -o "$body_file" \
    -H "X-API-Key: $ENV_MANAGER_API_KEY" -H "X-EM-Owner: $owner" \
    -H 'Content-Type: application/json' "$@" || status=$?
  cat "$body_file"
  rm -f "$body_file"
  return "$status"
}

prepare_definition() {
  local definition_json
  definition_json=$(yq -o=json 'explode(.)' "$1" |
    jq --argjson overrides "${2:-"{}"}" -f "$(dirname "$0")/overrides.jq" 2>&1) ||
    { echo "::error::can't prepare $1: $definition_json" >&2; return 1; }
  echo "$definition_json"
}

case "${1:-}" in
  definition)
    prepare_definition "$2" "${3:-}"
    ;;
  spawn)
    definition_json=$(prepare_definition "$3" "${4:-}")
    description=${ENV_MANAGER_DESCRIPTION:-"$owner $2 attempt ${GITHUB_RUN_ATTEMPT:-1}"}
    # The Idempotency-Key makes a retried POST return the instance an earlier attempt created.
    key=$(uuidgen)
    response=$(call_api -X POST "$api/instance/$2" -H "Idempotency-Key: $key" \
      -d "$(jq -n --arg description "$description" --arg bite "${ENV_MANAGER_BITE:-fresh}" \
        --argjson definition "$definition_json" '{$description, $bite, $definition}')") ||
      { echo "::error::env-manager rejected the spawn of $2: $response" >&2; exit 1; }
    jq -er .instance_id <<<"$response"
    ;;
  urls)
    echo "instance_url=$api/instance/$2"
    echo "ui_url=$base/#instances/$2"
    ;;
  get)
    call_api "$api/instance/$2"
    ;;
  wait)
    status=""
    while :; do
      detail=$(call_api --retry 20 --retry-delay 15 --retry-connrefused "$api/instance/$2") ||
        { echo "::error::can't read $2: $detail" >&2; exit 1; }
      previous_status=$status
      status=$(jq -r .status <<<"$detail")
      [ "$status" = "$previous_status" ] || echo "$2: $status" >&2
      case "$status" in
        running) break ;;
        pending) sleep 30 ;;
        failed)
          echo "::error::$2 failed: $(jq -r '.failure.reason // "env-manager did not report a reason"' <<<"$detail")" >&2
          exit 1 ;;
        *) echo "::error::$2 is $status and will not run" >&2; exit 1 ;;
      esac
    done
    url=$(jq -r '.stack_url // empty' <<<"$detail")
    if [ -n "$url" ]; then
      # A new instance's hostname can take several minutes to resolve after it runs.
      curl -sS --fail --max-time 10 --retry 90 --retry-delay 10 --retry-all-errors -o /dev/null "$url" ||
        { echo "::error::$2 runs but its stack descriptor $url doesn't answer" >&2; exit 1; }
    fi
    echo "$url"
    ;;
  logs)
    detail=$(call_api "$api/instance/$2") || { echo "::warning::can't read $2: $detail" >&2; exit 1; }
    mkdir -p "$3"
    echo "$detail" > "$3/instance.json"
    call_api "$api/instance/$2/events" > "$3/events.json" || echo "can't read the events of $2" >&2
    call_api "$api/instance/$2/logs/bite" > "$3/bite.log" ||
      { rm -f "$3/bite.log"; echo "can't read the bite log of $2" >&2; }
    # Nodes and satellites run in pods; runtimes and genesis patches don't have a log.
    jq -r '.components[].component | select(test("/nodes/|^satellites/"))' <<<"$detail" |
      while read -r component; do
        call_api "$api/instance/$2/logs/$component?tail=5000" > "$3/${component//\//_}.log" ||
          echo "can't read the log of $component" >&2
      done
    ;;
  delete)
    if response=$(call_api -X DELETE "$api/instance/$2" -d '{"retention_mode": "delete"}'); then
      jq -c . <<<"$response"
    elif jq -e '.error.code == "not_found"' <<<"$response" > /dev/null 2>&1; then
      echo "$2 is already deleted"
    elif jq -e '.error.code == "conflict"' <<<"$response" > /dev/null 2>&1; then
      echo "$2 is already being deleted"
    else
      echo "::error::can't delete $2: $response" >&2; exit 1
    fi
    ;;
  conclude)
    "$0" logs "$2" "$3" || echo "::warning::the logs of $2 are incomplete" >&2
    "$0" delete "$2"
    ;;
  *)
    sed -n 's/^#   //p' "$0" >&2
    exit 2 ;;
esac
