// The HED presence helpers live in `shared/hed-presence.ts`, so the metadata checker
// (shared/metadata-quality/) reads HED the way the catalog does. Re-exported here so every
// existing import keeps working.
export * from "../../../shared/hed-presence.js";
