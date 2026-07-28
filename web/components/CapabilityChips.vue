<script setup lang="ts">
/** Capability or requirement chips. A browser-reachable endpoint is outlined,
 *  because those are the ones needing a public ingress with TLS. */

interface Chip {
  name: string;
  protocol: string;
  port?: number | null;
  browser?: boolean;
}

const props = defineProps<{ chips: Chip[]; empty?: string }>();

function label(chip: Chip): string {
  return chip.port ? `${chip.name}:${chip.port}` : chip.name;
}

function title(chip: Chip): string {
  return chip.browser ? `${chip.protocol} (browser-reachable)` : chip.protocol;
}
</script>

<template>
  <span v-if="chips.length === 0" class="muted">{{ empty ?? "none" }}</span>
  <div v-else class="caps">
    <span
      v-for="chip in chips"
      :key="chip.name"
      class="cap"
      :class="{ browser: chip.browser }"
      :title="title(chip)"
    >
      {{ label(chip) }}
    </span>
  </div>
</template>
