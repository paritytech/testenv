<script setup lang="ts">
/**
 * The layered dependency graph, with impact highlighting.
 *
 * The impact set is derived state: hovering or pinning a node recomputes it and
 * the class bindings below follow, so no class is applied by hand and nothing has
 * to be re-synced after a render.
 */

import { computed, ref, watch } from "vue";

import { GRAPH_GEOMETRY, impactSet, layout } from "../graph";
import type { Environment } from "../model";

const props = defineProps<{ env: Environment }>();
const emit = defineEmits<{ impact: [Set<string> | null] }>();

const { NODE_W, NODE_H } = GRAPH_GEOMETRY;

const hovered = ref<string | null>(null);
const pinned = ref<string | null>(null);

/** A pin outlives the pointer; hover only applies while nothing is pinned. */
const active = computed(() => pinned.value ?? hovered.value);

const geometry = computed(() => layout(props.env));

const impact = computed(() =>
  active.value === null ? null : impactSet(props.env, active.value),
);

const nodes = computed(() =>
  [...geometry.value.pos.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([id, pos]) => {
      const node = props.env.nodes[id];
      if (!node) return [];
      const badges = [
        !node.scalable && "×1",
        node.group !== null && "⊞",
        node.paraId !== null && String(node.paraId),
      ].filter((x): x is string => typeof x === "string");
      return [{ id, node, pos, badges: badges.join(" · ") }];
    }),
);

const edges = computed(() =>
  Object.entries(props.env.edges).flatMap(([consumer, producers]) => {
    const to = geometry.value.pos.get(consumer);
    if (!to) return [];
    return producers.flatMap((producer) => {
      const from = geometry.value.pos.get(producer);
      if (!from) return [];
      const x1 = from.x + NODE_W;
      const y1 = from.y + NODE_H / 2;
      const y2 = to.y + NODE_H / 2;
      const mx = (x1 + to.x) / 2;
      return [
        {
          key: `${consumer}<-${producer}`,
          consumer,
          producer,
          d: `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${to.x},${y2}`,
        },
      ];
    });
  }),
);

const hint = computed(() => {
  const current = impact.value;
  if (!current || active.value === null) return null;
  return {
    id: active.value,
    count: current.impacted.size,
    total: Object.keys(props.env.nodes).length,
    siblings: [...current.seed].filter((x) => x !== active.value),
  };
});

/** The instances table highlights alongside the graph. */
watch(impact, (value) => emit("impact", value ? value.impacted : null));

/** Switching environment must not leave a pin pointing at a component that has gone. */
watch(
  () => props.env.name,
  () => {
    pinned.value = null;
    hovered.value = null;
  },
);

function enter(id: string): void {
  if (pinned.value === null) hovered.value = id;
}

function leave(): void {
  if (pinned.value === null) hovered.value = null;
}

function toggle(id: string): void {
  pinned.value = pinned.value === id ? null : id;
  hovered.value = pinned.value;
}

function clearPin(): void {
  pinned.value = null;
  hovered.value = null;
}

defineExpose({ clearPin });
</script>

<template>
  <div class="panel">
    <div class="graphwrap">
      <svg
        class="graph"
        :class="{ probing: active !== null }"
        :viewBox="`0 0 ${geometry.width} ${geometry.height}`"
        preserveAspectRatio="xMinYMin meet"
        role="img"
        :aria-label="`Dependency graph for ${env.name}`"
      >
        <g class="edges">
          <path
            v-for="edge in edges"
            :key="edge.key"
            class="edge"
            :class="{
              impacted:
                impact?.impacted.has(edge.consumer) &&
                impact?.impacted.has(edge.producer),
            }"
            :data-from="edge.consumer"
            :data-to="edge.producer"
            :d="edge.d"
          />
        </g>

        <g class="nodes">
          <g
            v-for="item in nodes"
            :key="item.id"
            class="node"
            :class="{
              impacted: impact?.impacted.has(item.id),
              seed: impact?.seed.has(item.id),
            }"
            :data-id="item.id"
            :data-kind="item.node.kind"
            tabindex="0"
            role="button"
            :aria-label="`${item.id}, ${item.node.kind}, version ${item.node.version}`"
            :transform="`translate(${item.pos.x},${item.pos.y})`"
            @mouseenter="enter(item.id)"
            @mouseleave="leave"
            @focus="enter(item.id)"
            @blur="leave"
            @click="toggle(item.id)"
            @keydown.enter.prevent="toggle(item.id)"
            @keydown.space.prevent="toggle(item.id)"
          >
            <rect class="box" :width="NODE_W" :height="NODE_H" rx="4" />
            <rect class="stripe" width="3" :height="NODE_H" rx="1.5" />
            <text class="n-name" x="12" y="17">{{ item.id }}</text>
            <text class="n-ver" x="12" y="32">
              {{ item.node.version }}
              <tspan v-if="item.badges" class="n-meta" dx="8">{{ item.badges }}</tspan>
            </text>
          </g>
        </g>
      </svg>
    </div>

    <div class="hint">
      <span class="hint-text">
        <template v-if="hint">
          Bumping
          <b>{{ hint.id }}</b>
          forces
          <b>{{ hint.count }}</b>
          of {{ hint.total }} components to be re-tested.
          <template v-if="hint.siblings.length">
            Shares a build artifact with
            <b>{{ hint.siblings.join(", ") }}</b>
            , so they bump together.
          </template>
        </template>
        <template v-else>
          Hover a component to see what a version bump would force you to re-test. Click
          to pin.
        </template>
      </span>
      <span class="muted">Esc clears a pin</span>
    </div>
  </div>
</template>
