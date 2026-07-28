#!/usr/bin/env python3
"""Tests for the site generator.

    python3 -m unittest discover -s scripts -p 'test_*.py'

Three groups: the data document produced by `sitegen.model`, its contract with the
TypeScript, and the page vite builds from it. stdlib unittest only, so CI needs no
dependency beyond what validation already installs.

The page group needs `just site` to have run; it skips otherwise. `just test`
builds first, and CI builds before testing.
"""

from __future__ import annotations

import json
import re
import typing
import unittest

from _common import ROOT, load_components, load_environments, load_builds
from sitegen import build_model, shapes
from sitegen.types import render_dts

BUILT_PAGE = ROOT / "site" / "index.html"


class ModelTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model = build_model(load_components(), load_environments(), load_builds())
        cls.envs = {e["name"]: e for e in cls.model["environments"]}
        cls.components = {c["name"]: c for c in cls.model["components"]}

    def test_both_environments_present(self):
        self.assertEqual(sorted(self.envs), ["paseo-next-v2", "previewnet"])

    def test_producers(self):
        self.assertEqual(self.envs["paseo-next-v2"]["artifact"]["producer"], "bite")
        self.assertEqual(self.envs["previewnet"]["artifact"]["producer"], "build")

    def test_build_env_inherits_chain_versions_from_build_spec(self):
        """A `build` artifact fixes chain versions in its build spec, so the
        environment must not be the source of truth for them."""
        for name in ("relay", "asset-hub", "people", "bulletin", "web3-storage"):
            node = self.envs["previewnet"]["nodes"][name]
            self.assertTrue(node["fromBuild"], f"{name} should inherit from the build spec")
            self.assertNotEqual(node["version"], "—", f"{name} resolved to nothing")

    def test_bite_env_owns_chain_versions(self):
        """For a fork the binary replaying the state is chosen per environment."""
        for name in ("relay", "asset-hub", "people", "bulletin"):
            node = self.envs["paseo-next-v2"]["nodes"][name]
            self.assertFalse(node["fromBuild"], f"{name} should not inherit")
            self.assertEqual(node["version"], "stable2606")

    def test_services_always_pin_in_environment(self):
        for env in self.envs.values():
            node = env["nodes"]["identity-api"]
            self.assertFalse(node["fromBuild"])
            self.assertNotEqual(node["version"], "—")

    def test_structural_relay_edge(self):
        """Parachains depend on the relaychain even though nothing wires to it.
        Without this a relay bump would appear to affect nothing."""
        for env in self.envs.values():
            for para in ("asset-hub", "people", "bulletin"):
                self.assertIn("relay", env["edges"][para], f"{para} -> relay missing")

    def test_wiring_edges(self):
        edges = self.envs["paseo-next-v2"]["edges"]
        self.assertIn("people", edges["identity-api"])
        self.assertIn("identity-db", edges["identity-api"])
        self.assertIn("asset-hub", edges["eth-rpc"])
        self.assertIn("bulletin", edges["ipfs"])

    def test_artifact_references_do_not_create_edges(self):
        """${artifact.*} resolves against the artifact, not another component, so
        it must not add a graph edge."""
        self.assertNotIn("artifact", self.envs["paseo-next-v2"]["edges"].get("dotli", []))

    def test_artifact_group_surfaced(self):
        for name in ("identity-api", "identity-chain-writer", "username-indexer"):
            self.assertEqual(self.components[name]["group"], "identity-backend")

    def test_scalability_and_signing_flags(self):
        writer = self.components["identity-chain-writer"]
        self.assertFalse(writer["scalable"])
        self.assertTrue(writer["signing"])

    def test_hotswap_surfaced(self):
        # The chain component is the node, so a version change is a restart. The
        # set_code path lives on its `-runtime` component; see
        # test_node_and_runtime_hotswap_differently.
        self.assertEqual(self.components["asset-hub-next"]["hotswap"], "restart")
        self.assertEqual(
            self.components["asset-hub-next-runtime"]["hotswap"], "runtime-upgrade"
        )
        self.assertIsNone(self.components["postgres"]["hotswap"], "postgres is stateful")

    def test_binary_only_components_have_no_image(self):
        self.assertIsNone(self.components["eth-rpc"]["image"])
        self.assertTrue(self.components["eth-rpc"]["binary"])

    def test_catalogue_records_usage(self):
        usage = {
            u["env"]
            for u in self.components["identity-api"]["usage"]
            if u["source"] == "environment"
        }
        self.assertEqual(usage, {"paseo-next-v2", "previewnet"})

    def test_runtimes_are_build_only(self):
        """A runtime is named by a build spec, never instantiated in an environment, so
        it would otherwise look unused in the catalogue."""
        runtime = self.components["bulletin-runtime"]
        self.assertEqual(runtime["kind"], "runtime")
        self.assertTrue(runtime["usage"], "runtime shows as unused")
        self.assertEqual({u["source"] for u in runtime["usage"]}, {"build"})

    def test_node_and_runtime_hotswap_differently(self):
        """set_code replaces a runtime; a node version change needs a restart."""
        self.assertEqual(self.components["bulletin-runtime"]["hotswap"], "runtime-upgrade")
        self.assertEqual(self.components["bulletin"]["hotswap"], "restart")

    def test_parachain_nodes_share_one_artifact_group(self):
        """All four use parity/polkadot-omni-node, so a node bump moves all of them."""
        groups = {
            n: self.components[n]["group"]
            for n in ("asset-hub-next", "people-next", "bulletin", "web3-storage")
        }
        self.assertEqual(set(groups.values()), {"polkadot-omni-node"}, groups)

    def test_one_graph_definition_shared_by_every_consumer(self):
        """The validator, the impact tool and the explorer must agree on what a
        dependency is. They derived it separately once, and a rule change had to be
        found in three places."""
        from _common import build_edges, resolve_instances

        components = load_components()
        for env_name, env in load_environments().items():
            direct = build_edges(env, resolve_instances(env, components))
            via_model = self.envs[env_name]["edges"]
            self.assertEqual(direct, via_model, f"{env_name}: graphs disagree")

    def test_structural_relay_edge_is_not_declared_anywhere(self):
        """It is derived, not written down — so assert it is actually derived rather
        than silently absent."""
        for env in self.envs.values():
            para_edges = {
                name: env["edges"].get(name, [])
                for name, node in env["nodes"].items()
                if node["kind"] == "parachain"
            }
            self.assertTrue(para_edges, "no parachains to check")
            for name, targets in para_edges.items():
                self.assertIn("relay", targets, f"{name} has no edge to the relaychain")

    def test_deterministic(self):
        """No timestamps or set iteration leaking into the output, so a rebuild
        with unchanged definitions produces an identical page."""
        again = build_model(load_components(), load_environments(), load_builds())
        self.assertEqual(
            json.dumps(self.model, sort_keys=True), json.dumps(again, sort_keys=True)
        )


class ContractTest(unittest.TestCase):
    """Cross-check the emitted document against the declared TypeScript contract.

    shapes.py declares the TypedDicts, model.py is annotated with them, and
    types.py projects them into web/model.d.ts. These tests close the last gap:
    that the dicts model.py actually emits carry exactly the declared keys.
    """

    @classmethod
    def setUpClass(cls):
        cls.model = build_model(load_components(), load_environments(), load_builds())

    @staticmethod
    def declared_keys(shape):
        """Emitted JSON keys for a TypedDict, honouring the `as_` -> `as` rename."""
        return {
            shapes.KEY_OVERRIDES.get(name, name)
            for name in typing.get_type_hints(shape)
        }

    def assert_keys_match(self, shape, sample, where):
        declared = self.declared_keys(shape)
        actual = set(sample)
        self.assertEqual(
            actual,
            declared,
            f"{where}: emitted keys and {shape.__name__} in shapes.py disagree — "
            f"only emitted {sorted(actual - declared)}, "
            f"only declared {sorted(declared - actual)}",
        )

    def test_model_matches_contract(self):
        self.assert_keys_match(shapes.Model, self.model, "model root")

    def test_environment_matches_contract(self):
        for env in self.model["environments"]:
            self.assert_keys_match(shapes.Environment, env, f"environment {env['name']}")
            self.assert_keys_match(shapes.ArtifactInfo, env["artifact"], "artifact")
            self.assert_keys_match(shapes.UpgradeInfo, env["upgrade"], "upgrade")

    def test_node_matches_contract(self):
        for env in self.model["environments"]:
            for name, node in env["nodes"].items():
                self.assert_keys_match(shapes.Node, node, f"{env['name']}.{name}")

    def test_component_matches_contract(self):
        for comp in self.model["components"]:
            self.assert_keys_match(shapes.Component, comp, f"component {comp['name']}")

    def test_nested_shapes_match_contract(self):
        for comp in self.model["components"]:
            for cap in comp["provides"]:
                self.assert_keys_match(shapes.Capability, cap, f"{comp['name']}.provides")
            for req in comp["requires"]:
                self.assert_keys_match(shapes.Requirement, req, f"{comp['name']}.requires")
            for use in comp["usage"]:
                self.assert_keys_match(shapes.Usage, use, f"{comp['name']}.usage")

    def test_generated_dts_is_committed_and_current(self):
        path = ROOT / "web" / "model.d.ts"
        self.assertTrue(path.exists(), "web/model.d.ts is not committed")
        self.assertEqual(
            path.read_text(encoding="utf-8"),
            render_dts(),
            "web/model.d.ts is out of date — run `just gen-types`",
        )


@unittest.skipUnless(BUILT_PAGE.exists(), "run `just site` first")
class BuiltPageTest(unittest.TestCase):
    """Assertions on the page vite actually emits."""

    @classmethod
    def setUpClass(cls):
        cls.page = BUILT_PAGE.read_text(encoding="utf-8")

    def test_is_a_self_contained_document(self):
        self.assertTrue(self.page.lstrip().startswith("<!doctype html>"))
        self.assertIn('<html lang="en">', self.page)

    def test_mount_point_present(self):
        """The Vue app mounts into #app; without it the page renders nothing."""
        self.assertIn('<div id="app">', self.page)

    def test_assets_are_inlined_not_referenced(self):
        """vite-plugin-singlefile must leave no external asset references."""
        self.assertNotRegex(self.page, r'<link[^>]+rel="stylesheet"[^>]+href="\./')
        self.assertNotRegex(self.page, r'<script[^>]+src="\./')
        self.assertIn("--accent", self.page, "stylesheet not inlined")

    def test_no_external_requests(self):
        """A strict-CSP host and an offline reader should both work, so nothing may
        reference a remote origin except documentation links."""
        for match in re.findall(r'(?:src|href)="(https?://[^"]+)"', self.page):
            self.assertTrue(
                match.startswith("https://github.com/"),
                f"unexpected external reference: {match}",
            )

    def test_data_payload_round_trips(self):
        raw = re.search(
            r'<script id="data" type="application/json">(.*?)</script>',
            self.page,
            re.S,
        )
        self.assertIsNotNone(raw, "data payload not injected")
        parsed = json.loads(raw.group(1))
        self.assertEqual(
            {e["name"] for e in parsed["environments"]},
            {"paseo-next-v2", "previewnet"},
        )

    def test_data_cannot_close_the_script_element(self):
        payload = re.search(
            r'<script id="data" type="application/json">(.*?)</script>',
            self.page,
            re.S,
        ).group(1)
        self.assertNotIn("</", payload, "an unescaped </ would end the script early")



if __name__ == "__main__":
    unittest.main(verbosity=2)
