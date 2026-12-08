/**
 * Node-only entry point.
 *
 * Anything that touches the filesystem lives here so the main entry stays
 * importable from a browser bundle.
 */
export * from "./config-file.js";
