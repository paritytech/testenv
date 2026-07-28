/**
 * Entry point. Reads the data document that vite injected into #data (see
 * vite.config.ts) and mounts the explorer.
 */

import { createApp } from "vue";

import App from "./App.vue";
import type { Model } from "./model";

const payload = document.getElementById("data")?.textContent;
if (!payload) throw new Error("missing #data payload in the page shell");

const model = JSON.parse(payload) as Model;

createApp(App, { model }).mount("#app");
