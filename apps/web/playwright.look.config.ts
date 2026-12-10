import base from "./playwright.config.ts";
export default {
  ...base,
  projects: (base.projects ?? []).map((project) =>
    project.name === "desktop"
      ? {
        ...project,
        use: { ...project.use, viewport: { width: 1440, height: 900 } },
      }
      : project
  ),
};
