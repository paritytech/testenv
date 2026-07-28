<script setup lang="ts">
/**
 * Root of the explorer.
 *
 * Owns which environment is selected and passes the current impact set down, so
 * the graph and the instances table stay in step without either of them reaching
 * into the other's DOM.
 */

import { computed, ref } from "vue";

import CatalogueTable from "./components/CatalogueTable.vue";
import DependencyGraph from "./components/DependencyGraph.vue";
import InstancesTable from "./components/InstancesTable.vue";
import { KINDS } from "./graph";
import type { Environment, Model } from "./model";

const props = defineProps<{ model: Model }>();

const selected = ref<string>(props.model.environments[0]?.name ?? "");
const impacted = ref<Set<string> | null>(null);

const graph = ref<InstanceType<typeof DependencyGraph> | null>(null);

const env = computed<Environment | undefined>(() =>
  props.model.environments.find((e) => e.name === selected.value),
);

const counts = computed(() => [
  `${props.model.components.length} components`,
  `${props.model.environments.length} environments`,
  "generated from source definitions",
]);

/** Environment facts worth seeing before the graph. */
const meta = computed(() => {
  const current = env.value;
  if (!current) return [];
  const a = current.artifact;
  const rows: [string, string][] = [
    ["source", a.detail],
    ["cache policy", `${a.policy} · max age ${a.maxAge}`],
    ["providers", current.providers.join(", ") || "—"],
    ["stability", current.stability],
    ["cadence", current.cadence],
    ["components", String(Object.keys(current.nodes).length)],
    ["qa gate", current.qaGate.join(", ") || "—"],
    ["update pr", `${current.upgrade.cadence} · ${current.upgrade.enactor}`],
    [
      "in-place updates",
      current.upgrade.applyToRunningInstances ? "allowed" : "respawn only",
    ],
  ];
  if (a.producer === "build" && a.steps.length > 0) {
    rows.push([
      "bootstrap (offline)",
      `${a.steps.length} step(s), ${a.hrmp} HRMP channels`,
    ]);
  }
  return rows;
});

function select(name: string): void {
  selected.value = name;
  impacted.value = null;
}
</script>

<template>
  <div class="wrap" @keydown.esc="graph?.clearPin()">
    <header class="top">
      <span class="eyebrow">paritytech/testenv</span>
      <h1>Component &amp; environment explorer</h1>
      <p class="lede">
        Every environment is a pinned set of components restored from a cached artifact
        and wired together. This view answers the question the definitions exist to
        answer:
        <strong>if I bump this, what has to be re-tested?</strong>
      </p>
      <div id="counts" class="counts">
        <span v-for="count in counts" :key="count" class="count">{{ count }}</span>
      </div>
    </header>

    <section>
      <h2>Environments</h2>
      <div id="tabs" class="tabs" role="tablist">
        <button
          v-for="option in model.environments"
          :key="option.name"
          class="tab"
          role="tab"
          :aria-selected="option.name === selected"
          :data-env="option.name"
          @click="select(option.name)"
        >
          {{ option.name }}
        </button>
      </div>
    </section>

    <section v-if="env" id="env-detail">
      <div class="envmeta">
        <div class="cell">
          <span class="k">producer</span>
          <span class="v">
            <span class="pill" :class="env.artifact.producer">
              {{ env.artifact.producer }}
            </span>
          </span>
        </div>
        <div v-for="[key, value] in meta" :key="key" class="cell">
          <span class="k">{{ key }}</span>
          <span class="v">{{ value }}</span>
        </div>
      </div>

      <p class="lede" style="margin-top: 14px">{{ env.description }}</p>

      <div style="margin-top: 14px">
        <DependencyGraph ref="graph" :env="env" @impact="(set) => (impacted = set)" />
      </div>
    </section>

    <section>
      <h2>Component kinds</h2>
      <div id="legend" class="legend">
        <span v-for="kind in KINDS" :key="kind">
          <span class="swatch" :style="`background:var(--${kind})`"></span>
          {{ kind }}
        </span>
      </div>
    </section>

    <section>
      <h2>Instances across environments</h2>
      <div id="instances">
        <InstancesTable
          :environments="model.environments"
          :active-env="selected"
          :impacted="impacted"
        />
      </div>
    </section>

    <section>
      <h2>Component catalogue</h2>
      <div id="catalogue">
        <CatalogueTable :components="model.components" />
      </div>
    </section>

    <footer>
      <span>
        Generated from
        <code>components/</code>
        ,
        <code>environments/</code>
        and
        <code>recipes/</code>
        .
      </span>
      <span>
        Impact rule:
        <code>{{ "{C} ∪ artifactGroup(C) ∪ {X : X depends on C}" }}</code>
      </span>
    </footer>
  </div>
</template>
