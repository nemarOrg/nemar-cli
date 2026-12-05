/**
 * The quality plugin manifest, `nemar.plugin-manifest.v2` (ADR 0134 decisions 6 and 9, ADR 0137 decision 4,
 * ADR 0146 decision 10; epics #2324 and #2524): what a plugin declares before it runs. A plugin is a Python
 * module; its manifest names it, its version, the module to load, the checkpoint it belongs to, what it
 * reads, its fixed parameters, and the metrics, class totals and views it writes. Declared once here;
 * nemar-process loads plugins and copies `plugin-manifest.schema.json` byte for byte.
 *
 * Why version 2: version 1 was edited in place while it was unpublished (ADR 0137 decision 4), but it
 * shipped in nemar-cli 0.10.44 and nemar-process pins it byte for byte, and the manifest is closed, so a v1
 * reader refuses any new member. Version 2 makes each metric declare its `axis`, `level`, `direction` and
 * `interpretation`, all four required (ADR 0146 decision 10: a plugin metric enters an axis by declaring
 * them, and enters as `descriptive`). Version 1 is not kept: both plugins are NEMAR's and move together.
 *
 * A declared metric without `headline`, `axis`, `level` and `interpretation`, with a run's `value` (a number
 * or null) and the plugin's `{name, version}`, is a valid neuroschema 0.8.0 `qualityMetric` (`direction` is
 * a `qualityMetric` member from 0.8.0): its `bounds` are the valid range the plugin declares for the value,
 * not a quality threshold. `headline` says the metric is also written to the record's `summaryMetrics`;
 * `axis`, `level` and `interpretation` live in the manifest only. A plugin's metric is named
 * `<plugin>:<name>` with its own name as the prefix (`metric_not_prefixed`); the name grammar is
 * neuroschema's `metricName`, and a plugin's name is neuroschema's `plugin.name`, the grammar of a metric
 * name's prefix.
 *
 * `outputs.categorical` (optional) declares the class totals a run sums from one of the plugin's own views
 * (neuroschema 0.8.0 `datasetRecipeSummary.categorical`, keyed by metric name): `from_view` names the view
 * whose per-recording content is summed, so the name has one producer. Its direction is always `none`, and
 * the view must be of a kind whose content holds classes (`PLUGIN_CATEGORICAL_KINDS`).
 *
 * A view is data a browser draws, never an image (ADR 0137): a kind and its version from the neuroschema
 * view registry, a caption, and its roles. A role is either produced by the plugin (a format, a byte cap
 * of at most 4 MiB, its dimensions in row-then-column order, and optionally its value unit and its
 * columns, a column's own unit overriding the role's) or
 * `{from: "recipe"}`, which the runner fills with the host recipe's file for that role. Whether the kind,
 * the format and a recipe role exist is the loader's check against the registry and the host recipe
 * (nemar-process), not this schema's: an unknown kind is still valid neuroschema.
 *
 * Every string cap counts code points, as JSON Schema does, so zod and Ajv agree on a string outside
 * the Basic Multilingual Plane.
 *
 * The manifest is closed (`.strict()`): it describes software NEMAR reviews, and an unknown key is a bug
 * to refuse. Rules a schema cannot state are in `pluginManifestProblem`. Like `./compute-progress.ts`,
 * this file is exempted by name in `test/contract-schemas.test.ts`.
 *
 * Nothing here reads a clock, a database or a network.
 */

import { z } from "zod";

/** The format word every manifest carries. */
export const PLUGIN_MANIFEST_FORMAT = "nemar.plugin-manifest.v2";

/**
 * The axes a plugin metric may belong to (ADR 0146 decision 10): metadata items are checked by NEMAR's
 * metadata checker, never by a plugin.
 */
export const PLUGIN_METRIC_AXES = ["signal", "annotation"] as const;

/** The level a plugin metric describes: the inventory's levels without `dataset`. */
export const PLUGIN_METRIC_LEVELS = ["recording", "channel", "component", "event"] as const;

/**
 * Whether a larger value is better: neuroschema 0.8.0 `qualityMetric.direction`, word for word the
 * inventory's `QUALITY_DIRECTIONS` (a test holds the three lists equal).
 */
export const PLUGIN_METRIC_DIRECTIONS = ["higher_better", "lower_better", "none"] as const;

/**
 * How a metric's value may be read (ADR 0146 decision 10): `descriptive` (a measurement), `normed` (against
 * a reference snapshot) or `criterion` (against a threshold an ADR or the attainment RFC sets). The schema
 * admits all three; `interpretation_unearned` refuses all but `descriptive` until an ADR lifts it.
 */
export const PLUGIN_METRIC_INTERPRETATIONS = ["descriptive", "normed", "criterion"] as const;

/** The checkpoints a plugin may belong to: plugins run at `quality` (ADR 0137 decision 1). */
export const PLUGIN_CHECKPOINTS = ["quality"] as const;

/** The largest file one produced view role may be, in bytes: the registry's `bytes_per_role`. */
export const PLUGIN_VIEW_MAX_BYTES = 4_194_304;

/** The largest manifest, in bytes. */
export const PLUGIN_MANIFEST_MAX_BYTES = 65_536;

export const PLUGIN_MAX_METRICS = 64;
/** The most class totals a plugin declares (`outputs.categorical`). */
export const PLUGIN_MAX_CATEGORICAL = 16;

/**
 * The view kinds a class total can be summed from: those whose content holds classes and their counts
 * (`content.nemar.ic-classes.v1`, the content `categoricalSummary` sums). The view registry has no
 * "categorical" flag, so the list is declared here and held to the registry by
 * test/plugin-manifest-contract.unit.test.ts (each kind is registered with that content, and no other
 * registered kind has it). A kind and its version: another version's content is not known to hold classes.
 */
export const PLUGIN_CATEGORICAL_KINDS = Object.freeze([
  Object.freeze({ kind: "nemar.ic-classes", kind_version: 1 }),
] as const);
export const PLUGIN_MAX_VIEWS = 16;
export const PLUGIN_MAX_VIEW_ROLES = 8;
/** At most two dimensions, rows then columns: a role is a table or a JSON document. */
export const PLUGIN_MAX_VIEW_DIMS = 2;
/** NEMAR's own cap on a produced role's `columns`; neuroschema sets none. */
export const PLUGIN_MAX_VIEW_COLUMNS = 64;
export const PLUGIN_MAX_PARAMETERS = 32;
export const PLUGIN_MAX_RECIPES = 8;
export const PLUGIN_PARAMETER_STRING_MAX = 256;
export const PLUGIN_PARAMETER_LIST_MAX = 64;
export const PLUGIN_METRIC_NAME_MAX = 128;

/** A plugin's name: neuroschema `processingTypes` `plugin.name`, the grammar of a metric name's prefix. */
export const PLUGIN_NAME_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}(?![\s\S])/;

/** A version: neuroschema `processingTypes` `version`. */
export const PLUGIN_VERSION_RE = /^[0-9A-Za-z._+-]{1,64}(?![\s\S])/;

/** A Python module path: dotted identifiers, at most 128 characters. */
export const PLUGIN_ENTRY_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*(?![\s\S])/;

/** A recipe id: neuroschema `processingTypes` `recipeId`. */
export const PLUGIN_RECIPE_RE = /^[a-z0-9-]{1,64}(?![\s\S])/;

/**
 * A metric's name: neuroschema `processingTypes` `metricName` (at most {@link PLUGIN_METRIC_NAME_MAX}
 * characters), a bare name or `<prefix>:<name>`. That a plugin's metric is prefixed, and by its own name, is
 * `metric_not_prefixed` in {@link pluginManifestProblem}.
 */
export const PLUGIN_METRIC_RE = /^[A-Za-z][A-Za-z0-9_-]*(?::[A-Za-z][A-Za-z0-9_-]*)?(?![\s\S])/;

/**
 * A view's, a role's, a dimension's or a parameter's name: neuroschema `viewKey`, `roleName` and `dimName`
 * share this grammar.
 */
export const PLUGIN_KEY_RE = /^[a-z][a-z0-9_]{0,63}(?![\s\S])/;

/** A view kind: neuroschema `processingTypes` `kindName` (at most 128 characters). */
export const PLUGIN_VIEW_KIND_RE = /^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9-]*)+(?![\s\S])/;

/** A data format: neuroschema `processingTypes` `formatName`. */
export const PLUGIN_VIEW_FORMAT_RE = /^[a-z][a-z0-9]{0,15}(?![\s\S])/;

/** A column's name: neuroschema `view` `columnName` (1 to 128 code points, no TAB, CR or LF). */
export const PLUGIN_VIEW_COLUMN_RE = /^[^\t\r\n]+(?![\s\S])/;

/** A column's value type: neuroschema `view` `valueType`. */
export const PLUGIN_VIEW_VALUE_TYPES = ["number", "integer", "string"] as const;

/** A string of `min` to `max` code points (JSON Schema counts code points; `.max` counts UTF-16 units). */
const codePoints = (min: number, max: number, base = z.string()) =>
  base.refine((s) => {
    const n = [...s].length;
    return n >= min && n <= max;
  }, `${min} to ${max} code points`);

const keyCount = (min: number, max: number) => (o: Record<string, unknown>) => {
  const n = Object.keys(o).length;
  return n >= min && n <= max;
};

const parameterValue = z.union([
  z.number(),
  codePoints(0, PLUGIN_PARAMETER_STRING_MAX),
  z.boolean(),
  z.null(),
  z.array(z.number()).max(PLUGIN_PARAMETER_LIST_MAX),
]);

const rangeSchema = z.object({ min: z.number().nullable(), max: z.number().nullable() }).strict();

/**
 * One metric a plugin writes: neuroschema `qualityMetric` without the run's value and the plugin, plus the
 * four members of version 2 (all required).
 */
export const PluginMetricSchema = z
  .object({
    unit: codePoints(1, 32),
    description: codePoints(1, 500),
    bounds: rangeSchema.optional(),
    headline: z.boolean().optional(),
    axis: z.enum(PLUGIN_METRIC_AXES),
    level: z.enum(PLUGIN_METRIC_LEVELS),
    direction: z.enum(PLUGIN_METRIC_DIRECTIONS),
    interpretation: z.enum(PLUGIN_METRIC_INTERPRETATIONS),
  })
  .strict();

/**
 * One class total a plugin declares: the per-recording content of its view `from_view` summed over a run's
 * recordings into neuroschema 0.8.0 `categoricalSummary` (`unit` and `description` are that summary's).
 * A class total has no better or worse, so its direction is `none`.
 */
export const PluginCategoricalSchema = z
  .object({
    from_view: z.string().regex(PLUGIN_KEY_RE),
    unit: codePoints(1, 32),
    description: codePoints(1, 500),
    axis: z.enum(PLUGIN_METRIC_AXES),
    level: z.enum(PLUGIN_METRIC_LEVELS),
    direction: z.literal("none"),
    interpretation: z.enum(PLUGIN_METRIC_INTERPRETATIONS),
  })
  .strict();

/** One column a produced role reads: neuroschema `view` `column`. */
export const PluginViewColumnSchema = z
  .object({
    name: codePoints(1, 128, z.string().regex(PLUGIN_VIEW_COLUMN_RE)),
    type: z.enum(PLUGIN_VIEW_VALUE_TYPES),
    unit: codePoints(1, 32).optional(),
  })
  .strict();

/**
 * A role the plugin produces: the runner checks the plugin's array or mapping against it and writes it.
 * `unit` is the role's value unit, with the grammar and cap of a neuroschema column `unit` (#2358): a role
 * without `columns` has nowhere else to state one. A column's own `unit` overrides it for that column.
 * Whether a generic kind's role must carry a unit (a role `unit` or `columns` with units) is the loader's
 * check per kind (nemar-process), not this schema's.
 */
export const PluginViewProducedRoleSchema = z
  .object({
    format: z.string().regex(PLUGIN_VIEW_FORMAT_RE),
    max_bytes: z.number().int().min(1).max(PLUGIN_VIEW_MAX_BYTES),
    dims: z
      .array(z.string().regex(PLUGIN_KEY_RE))
      .max(PLUGIN_MAX_VIEW_DIMS)
      .refine((a) => new Set(a).size === a.length, "dims repeat"),
    unit: codePoints(1, 32).optional(),
    columns: z.array(PluginViewColumnSchema).min(1).max(PLUGIN_MAX_VIEW_COLUMNS).optional(),
  })
  .strict();

/** A role the host recipe provides: the runner attaches the recipe's file (`role_unprovided` if none). */
export const PluginViewRecipeRoleSchema = z.object({ from: z.literal("recipe") }).strict();

export const PluginViewRoleSchema = z.union([
  PluginViewProducedRoleSchema,
  PluginViewRecipeRoleSchema,
]);

/** One view a plugin writes. */
export const PluginViewSchema = z
  .object({
    kind: z.string().max(128).regex(PLUGIN_VIEW_KIND_RE),
    kind_version: z.number().int().min(1).max(999),
    caption: codePoints(1, 500),
    roles: z
      .record(z.string().regex(PLUGIN_KEY_RE), PluginViewRoleSchema)
      .refine(keyCount(1, PLUGIN_MAX_VIEW_ROLES), `1 to ${PLUGIN_MAX_VIEW_ROLES} roles`),
  })
  .strict();

/** The manifest. */
export const PluginManifestSchema = z
  .object({
    format: z.literal(PLUGIN_MANIFEST_FORMAT),
    name: z.string().regex(PLUGIN_NAME_RE),
    version: z.string().regex(PLUGIN_VERSION_RE),
    entry: z.string().max(128).regex(PLUGIN_ENTRY_RE),
    checkpoint: z.enum(PLUGIN_CHECKPOINTS),
    reads: z
      .object({
        dataset: z.boolean(),
        recipes: z
          .array(z.string().regex(PLUGIN_RECIPE_RE))
          .max(PLUGIN_MAX_RECIPES)
          .refine((a) => new Set(a).size === a.length, "recipes repeat"),
      })
      .strict()
      .refine((r) => r.dataset || r.recipes.length > 0, "a plugin reads something"),
    parameters: z
      .record(z.string().regex(PLUGIN_KEY_RE), parameterValue)
      .refine(keyCount(0, PLUGIN_MAX_PARAMETERS), "too many parameters"),
    outputs: z
      .object({
        metrics: z
          .record(
            z.string().max(PLUGIN_METRIC_NAME_MAX).regex(PLUGIN_METRIC_RE),
            PluginMetricSchema,
          )
          .refine(keyCount(0, PLUGIN_MAX_METRICS), "too many metrics"),
        categorical: z
          .record(
            z.string().max(PLUGIN_METRIC_NAME_MAX).regex(PLUGIN_METRIC_RE),
            PluginCategoricalSchema,
          )
          .refine(
            keyCount(1, PLUGIN_MAX_CATEGORICAL),
            `1 to ${PLUGIN_MAX_CATEGORICAL} class totals`,
          )
          .optional(),
        views: z
          .record(z.string().regex(PLUGIN_KEY_RE), PluginViewSchema)
          .refine(keyCount(0, PLUGIN_MAX_VIEWS), "too many views"),
      })
      .strict(),
  })
  .strict();

export type PluginMetric = z.infer<typeof PluginMetricSchema>;
export type PluginCategorical = z.infer<typeof PluginCategoricalSchema>;
export type PluginViewRole = z.infer<typeof PluginViewRoleSchema>;
export type PluginView = z.infer<typeof PluginViewSchema>;
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

/** The words of {@link pluginManifestProblem}, in the order it checks them. */
export const PLUGIN_MANIFEST_PROBLEMS = [
  "bounds_reversed",
  "plugin_without_output",
  "metric_not_prefixed",
  "interpretation_unearned",
  "categorical_view_undeclared",
  "categorical_view_not_categorical",
  "categorical_name_taken",
] as const;

/**
 * The rules no schema states, in this order: a metric's bounds have `min <= max` when both are set
 * (`bounds_reversed`); a plugin declares at least one metric or view (`plugin_without_output`); every
 * metric and class total is named `<plugin>:<name>` with the manifest's own name as the prefix
 * (`metric_not_prefixed`); every metric and class total is `descriptive` until an ADR lifts the rule
 * (`interpretation_unearned`, ADR 0146 decision 10); a class total's `from_view` is one of the plugin's
 * own views (`categorical_view_undeclared`), of a kind in {@link PLUGIN_CATEGORICAL_KINDS}
 * (`categorical_view_not_categorical`); no class total shares a name with a metric
 * (`categorical_name_taken`). Null when they hold.
 */
export function pluginManifestProblem(
  manifest: PluginManifest,
): (typeof PLUGIN_MANIFEST_PROBLEMS)[number] | null {
  const { metrics, views } = manifest.outputs;
  const categorical = manifest.outputs.categorical ?? {};
  for (const metric of Object.values(metrics)) {
    const b = metric.bounds;
    if (b && b.min !== null && b.max !== null && b.min > b.max) return "bounds_reversed";
  }
  if (Object.keys(metrics).length === 0 && Object.keys(views).length === 0) {
    return "plugin_without_output";
  }
  const prefix = `${manifest.name}:`;
  for (const name of [...Object.keys(metrics), ...Object.keys(categorical)]) {
    if (!name.startsWith(prefix)) return "metric_not_prefixed";
  }
  for (const declared of [...Object.values(metrics), ...Object.values(categorical)]) {
    if (declared.interpretation !== "descriptive") return "interpretation_unearned";
  }
  for (const total of Object.values(categorical)) {
    if (!Object.hasOwn(views, total.from_view)) return "categorical_view_undeclared";
  }
  for (const total of Object.values(categorical)) {
    const view = views[total.from_view];
    const categoricalKind = PLUGIN_CATEGORICAL_KINDS.some(
      (k) => k.kind === view?.kind && k.kind_version === view?.kind_version,
    );
    if (!categoricalKind) return "categorical_view_not_categorical";
  }
  for (const name of Object.keys(categorical)) {
    if (Object.hasOwn(metrics, name)) return "categorical_name_taken";
  }
  return null;
}
