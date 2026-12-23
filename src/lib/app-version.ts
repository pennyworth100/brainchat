import release from "../../package.json";

// Bundled with the application: never infer a deployed version from a moving branch.
export const APP_VERSION = release.version;
