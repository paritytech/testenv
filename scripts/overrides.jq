# Applies the overrides described in README.md to a definition read as JSON. Fails on a chain or
# satellite the definition doesn't have, or a value it can't map.

def fail($message): error("overrides: \($message)");

def string_value($field):
  if type == "string" then . else fail("\($field) must be a string, not \(tojson)") end;

def split_image($component):
  string_value("the image for \($component)")
  | capture("^(?<image>[^@\\s]+):(?<tag>[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})$")
    // fail("the image \(tojson) for \($component) doesn't have a tag, as in docker.io/parity/polkadot:stable2609");

def chain_image_fields($chain):
  split_image($chain)
  | if .tag | startswith("polkadot-")
    then fail("the image tag \(.tag | tojson) for \($chain) starts with \"polkadot-\", which env-manager removes")
    else {image, version: .tag} end;

# env-manager fetches a runtime from a GitHub release, by repository, tag and the asset's name
# without its encoding (".compact.compressed.wasm", ...), so a release ref uses the asset name
# the chain declares.
def runtime_fields($chain; $declared_runtime):
  string_value("the runtime for \($chain)")
  | if test("^[A-Za-z]+://") then
      (capture("^https://github\\.com/(?<repo>[^/]+/[^/]+)/releases/download/(?<version>[^/]+)/(?<file>[^/]+)\\.wasm$")
        // fail("the runtime \(tojson) for \($chain) is not a GitHub release asset, https://github.com/<owner>/<repo>/releases/download/<tag>/<name>.wasm"))
      | {repo_url: "github.com/\(.repo)", version, name: (.file | sub("(\\.compact)?(\\.compressed)?$"; ""))}
    else
      (capture("^(?<repo>[^/@\\s]+/[^/@\\s]+)@(?<version>\\S+)$")
        // fail("the runtime \(tojson) for \($chain) is neither a release asset URL nor a release ref, <owner>/<repo>@<tag>"))
      | if $declared_runtime == null
        then fail("\($chain) doesn't declare a runtime, so a release ref doesn't identify the asset; pass the asset's URL")
        else {repo_url: "github.com/\(.repo)", version, name: $declared_runtime.name} end
    end
  | ($declared_runtime // {}) + .;

def check_keys($override_map; $known_names; $kind):
  ($override_map | keys - $known_names) as $unknown_keys
  | if $unknown_keys == [] then .
    else fail("\(.name) doesn't have the \($kind) \($unknown_keys | join(", ")); its \($kind)s: \($known_names | join(", ") | if . == "" then "none" else . end)") end;

if ($overrides | type) != "object" then fail("must be a JSON object, not \($overrides | tojson)") else . end
| ($overrides | keys - ["images", "runtimes", "services"]) as $unknown_keys
| if $unknown_keys != [] then fail("unknown keys \($unknown_keys | join(", ")); the keys are images, runtimes and services") else . end
| ($overrides.images // {}) as $images
| ($overrides.runtimes // {}) as $runtimes
| ($overrides.services // {}) as $services
| if ([$images, $runtimes, $services] | all(type == "object")) then . else fail("images, runtimes and services must be objects") end
| check_keys($images + $runtimes; [.relaychain.chain, .parachains[]?.chain]; "chain")
| check_keys($services; [.satellites[]?.name]; "satellite")
| (.relaychain, .parachains[]?) |= (
    .chain as $chain
    | .runtime as $runtime
    | if $images | has($chain) then .program |= del(.image_url) + ($images[$chain] | chain_image_fields($chain)) else . end
    | if $runtimes | has($chain) then .runtime = ($runtimes[$chain] | runtime_fields($chain; $runtime)) else . end
  )
| .satellites[]? |= (
    .name as $name
    | if $services | has($name) then . + ($services[$name] | split_image($name) | {image, image_tag: .tag}) else . end
  )
