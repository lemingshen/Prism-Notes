// @ts-check

import zotero from "@zotero-plugin/eslint-config";

export default zotero({
  overrides: [
    {
      ignores: [
        ".scaffold/**",
        "build/**",
        "coverage/**",
        "dist/**",
        "node_modules/**",
        "typings/i10n.d.ts",
        "typings/prefs.d.ts",
      ],
    },
  ],
});
