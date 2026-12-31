// .dependency-cruiser.js —— 只写会真正拦住问题的规则
export default {
  forbidden: [
    { name: "no-framework-in-shared",
      severity: "error",
      from: { path: "^packages/shared", pathNot: "\\.test\\.ts$" },
      to:   { path: "node_modules/(?!typescript)" } },

    { name: "frontend-only-sdk",
      severity: "error",
      from: { path: "^apps/(web|mini)" },
      to:   { path: "^(apps/api|packages/shared/src/.*(repository|service))" } },

    { name: "modules-cannot-read-others-repository",
      severity: "error",
      from: { path: "^apps/api/src/modules/([^/]+)/" },
      to:   { path: "^apps/api/src/modules/(?!$1)[^/]+/.*\\.repository\\.ts$" } },

    { name: "adapters-must-not-depend-on-modules",
      severity: "error",
      from: { path: "^apps/api/src/adapters" },
      to:   { path: "^apps/api/src/modules" } }
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "^(apps|packages)/[^/]+/dist/" },
    tsConfig: { fileName: "tsconfig.base.json" },
  }
};
