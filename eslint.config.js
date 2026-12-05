// @ts-check
import {
  createBoundariesConfig,
  createReactAppConfig,
} from "@pountzas/eslint-config";

const appEntries = [
  "src/App.tsx",
  "src/main.tsx",
  "src/settings-main.tsx",
  "src/SettingsApp.tsx",
];

/** @type {import('eslint-plugin-boundaries').Boundaries.Element[]} */
const boundaryElements = [
  { type: "views", pattern: "src/views" },
  { type: "components", pattern: "src/components" },
  { type: "ipc", pattern: "src/ipc" },
  { type: "lib", pattern: "src/lib" },
  { type: "window", pattern: "src/window" },
];

/** Entry files classified independently of folder elements (replaces mode: "file"). */
const boundaryFiles = appEntries.map((pattern) => ({
  pattern,
  category: "app",
}));

/** @type {import('eslint-plugin-boundaries').Boundaries.Policy[]} */
const boundaryPolicies = [
  { from: { file: { categories: "app" } }, allow: ["views", "components", "ipc", "window", "lib"] },
  { from: "views", allow: ["lib", "ipc", "components", "window"] },
  { from: "components", allow: ["lib", "ipc", "window"] },
  { from: "window", allow: ["lib", "ipc"] },
  { from: "lib", allow: ["ipc"] },
  { from: "ipc", allow: ["ipc"] },
];

/** @type {import('eslint-plugin-boundaries').Boundaries.Policy[]} */
const boundaryEntryPoints = [
  { target: { file: { categories: "app" } }, allow: ["views", "components", "ipc", "window", "lib"] },
  // Tests import JSON sensor fixtures from ipc/fixtures (not public module APIs).
  { target: "ipc", allow: ["fixtures/**", "mock/**", "**"] },
];

const boundariesBlock = createBoundariesConfig({
  files: "src/**/*.{ts,tsx}",
  elements: boundaryElements,
  policies: boundaryPolicies,
  entryPoints: boundaryEntryPoints,
});
boundariesBlock.settings = {
  ...boundariesBlock.settings,
  "boundaries/files": boundaryFiles,
};

export default [
  ...createReactAppConfig({
    tsconfigRootDir: import.meta.dirname,
    extraIgnores: [
      "src-tauri/**",
      "docs/**",
      "*.config.js",
      "*.config.ts",
      "**/*.d.ts",
    ],
  }),
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      // Touch-first UI: keep label / aria / focus from the strict a11y preset;
      // warn on static click handlers that the keyboard surface still needs.
      "jsx-a11y/click-events-have-key-events": "warn",
      "jsx-a11y/no-static-element-interactions": "warn",
    },
  },
  boundariesBlock,
];