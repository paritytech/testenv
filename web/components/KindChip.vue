<script setup lang="ts">
/** Component kind, with its colour swatch. The hue is set in style.css per kind. */
defineProps<{ kind: string }>();
</script>

<template>
  <span class="kind">
    <span class="swatch" :style="`background:var(--${kind})`"></span>
    {{ kind }}
  </span>
</template>
