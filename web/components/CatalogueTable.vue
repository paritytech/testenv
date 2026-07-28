<script setup lang="ts">
/** Every reusable component definition, and where it is used. */

import CapabilityChips from "./CapabilityChips.vue";
import KindChip from "./KindChip.vue";
import type { Component } from "../model";

defineProps<{ components: Component[] }>();

function requirementChips(component: Component) {
  return component.requires.map((r) => ({
    name: r.name,
    protocol: r.capability ?? "structured",
  }));
}

function shortRepo(repo: string): string {
  return repo.replace("https://github.com/", "");
}
</script>

<template>
  <div class="panel tablewrap">
    <table>
      <thead>
        <tr>
          <th>component</th>
          <th>kind</th>
          <th>artifact</th>
          <th>provides</th>
          <th>requires</th>
          <th>used in</th>
          <th>repo</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="c in components" :key="c.name">
          <td>
            <code>{{ c.name }}</code>
          </td>
          <td><KindChip :kind="c.kind" /></td>
          <td>
            <code v-if="c.image">{{ c.image }}</code>
            <span v-else-if="c.bundle" class="muted">static bundle</span>
            <template v-else-if="c.binary">
              <code>{{ c.binary }}</code>
              <span class="warnflag">no image — native only</span>
            </template>
            <span v-else class="muted">—</span>
          </td>
          <td><CapabilityChips :chips="c.provides" /></td>
          <td><CapabilityChips :chips="requirementChips(c)" /></td>
          <td class="muted">{{ c.usage.map((u) => u.env).join(", ") || "—" }}</td>
          <td>
            <a v-if="c.repo" :href="c.repo">{{ shortRepo(c.repo) }}</a>
            <span v-else class="muted">—</span>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
