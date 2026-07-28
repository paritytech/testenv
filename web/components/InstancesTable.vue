<script setup lang="ts">
/**
 * Every component instance across every environment.
 *
 * Rows highlight in step with the graph: `impacted` is passed down, so no class
 * has to be applied by hand after render.
 */

import { computed } from "vue";

import KindChip from "./KindChip.vue";
import type { Environment, Node as EnvNode } from "../model";

const props = defineProps<{
  environments: Environment[];
  activeEnv: string | null;
  impacted: Set<string> | null;
}>();

interface Row {
  key: string;
  env: string;
  id: string;
  node: EnvNode;
}

const rows = computed<Row[]>(() =>
  props.environments.flatMap((env) =>
    Object.entries(env.nodes)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, node]) => ({ key: `${env.name}/${id}`, env: env.name, id, node })),
  ),
);

function isImpacted(row: Row): boolean {
  return row.env === props.activeEnv && (props.impacted?.has(row.id) ?? false);
}

/** Constraints that change how a component may be operated, not just described. */
function constraints(node: EnvNode): { text: string; warn: boolean }[] {
  const out: { text: string; warn: boolean }[] = [];
  if (!node.scalable) out.push({ text: "replicas 1 only", warn: true });
  if (node.signing) out.push({ text: "signs extrinsics", warn: true });
  if (node.group !== null) out.push({ text: `group ${node.group}`, warn: false });
  return out;
}
</script>

<template>
  <div class="panel tablewrap">
    <table>
      <thead>
        <tr>
          <th>instance</th>
          <th>environment</th>
          <th>kind</th>
          <th>version</th>
          <th>para</th>
          <th>in-place update</th>
          <th>constraints</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="row in rows"
          :key="row.key"
          :class="{ impacted: isImpacted(row) }"
          :data-env="row.env"
          :data-id="row.id"
        >
          <td>
            <code>{{ row.id }}</code>
          </td>
          <td class="muted">{{ row.env }}</td>
          <td><KindChip :kind="row.node.kind" /></td>
          <td class="ver">
            {{ row.node.version }}
            <span
              v-if="row.node.fromBuild"
              class="cap"
              title="fixed by the build spec that produced this artifact"
            >
              build
            </span>
          </td>
          <td class="num">{{ row.node.paraId ?? "" }}</td>
          <td>
            <span v-if="row.node.hotswap" class="cap">{{ row.node.hotswap }}</span>
            <span v-else class="muted">respawn</span>
          </td>
          <td>
            <template v-if="constraints(row.node).length">
              <span
                v-for="flag in constraints(row.node)"
                :key="flag.text"
                :class="flag.warn ? 'warnflag' : 'cap'"
              >
                {{ flag.text }}
              </span>
            </template>
            <span v-else class="muted">—</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
