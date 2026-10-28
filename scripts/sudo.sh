#!/bin/sh
# Dispatches the calls given as arguments as Alice's one sudo call on the chain
# at $RPC, batched when there are several, and fails unless sudo reports it
# succeeded. Each argument is a call and its arguments separated by spaces, as
# `dot` takes them: "Hrmp.force_open_hrmp_channel 1502 1500 8 1048576".
set -eu

DOT_HOME=$(mktemp -d)
export DOT_HOME DOT_NO_UPDATE_CHECK=1
dot() { npx -y polkadot-cli@1.25.0 "$@"; }

dot chain add target --rpc "$RPC" >/dev/null

calls=""
for call in "$@"; do
    # Unquoted on purpose: the call and its arguments are separate words.
    # shellcheck disable=SC2086
    calls="${calls:+$calls,}$(dot target.tx.$call --encode)"
done
[ "$#" -eq 1 ] || calls=$(dot target.tx.Utility.batch_all "$calls" --encode)

# The extrinsic succeeds even when the call sudo dispatched fails, so the
# outcome is read from the Sudid event.
dot target.tx.Sudo.sudo "$calls" --from alice --json | node -e '
    const result = require("fs").readFileSync(0, "utf8").trim().split("\n").pop();
    console.log(result);
    const sudid = (JSON.parse(result).events ?? []).find((e) => e.pallet === "Sudo" && e.name === "Sudid");
    process.exit(sudid?.fields.sudo_result.success ? 0 : 1);
'
