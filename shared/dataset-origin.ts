/**
 * Where a dataset was first available, read from what its depositor declared (ADR 0199).
 *
 * The one place that turns a declared address into `datasets.source` and `datasets.source_id`: the
 * upload, the publication, the check script and the test of the backfill migration all use it, so
 * they cannot name one archive in two ways. No network, no Node or Worker imports.
 */

import { parseJsonObject } from "./attestation-upstream.js";
import type { DatasetSource } from "./contract/dataset.js";
import { normalizeDoiKey } from "./never-data-paper.js";

export interface DatasetOrigin {
  source: DatasetSource;
  /** The address there: a bare lower-case DOI, or a URL. Several of one archive are joined by "; ". */
  source_id: string | null;
}

export const ORIGIN_UNKNOWN: DatasetOrigin = { source: "unknown", source_id: null };
const FIRST_ON_NEMAR: DatasetOrigin = { source: "nemar", source_id: null };

/** A named archive. `openneuro` is not one here: a deposit never gets it (see `datasetSourceSchema`). */
type Archive = Exclude<DatasetSource, "openneuro" | "other" | "unknown">;

/** Each pattern matches the start of a normalized DOI. Institutional shoulders are listed one by one. */
const DOI_ARCHIVES: readonly (readonly [RegExp, Archive])[] = [
  [/^10\.82901\//, "nemar"],
  [/^10\.5281\/zenodo\./, "zenodo"],
  [/^10\.(?:6084|25452)\//, "figshare"],
  // PLOS deposits the supplementary files of its articles on figshare.
  [/^10\.1371\/journal\.p[a-z]+\.\d+\.s\d+$/, "figshare"],
  // Carnegie Mellon, Monash, Stockholm, Technical University of Denmark, Amsterdam, Newcastle.
  [
    /^10\.(?:1184\/r1|26180|17045\/sthlmuni|11583\/dtu|21942\/uva|25405\/data\.ncl)[/.]/,
    "figshare",
  ],
  [/^10\.7910\/dvn\//, "dataverse"],
  // DataverseNL, KU Leuven, Recherche Data Gouv, DANS, NTU Singapore, Borealis, FreiData, Max
  // Planck (Edmond), DataverseNO, Yale.
  [
    /^10\.(?:34894\/|48804\/|57745\/|17026\/|21979\/n9\/|5683\/sp\d?\/|60493\/|17617\/3\.|18710\/|60600\/yu\/)/,
    "dataverse",
  ],
  [/^10\.17605\/osf\.io\//, "osf"],
  // The second is the University of California, San Francisco, whose deposits are on Dryad.
  [/^10\.(?:5061\/dryad\.|7272\/)/, "dryad"],
  [/^10\.17632\//, "mendeley"],
  [/^10\.13026\//, "physionet"],
  [/^10\.12751\//, "gin"],
  [/^10\.(?:57760|11922)\/sciencedb\./, "scidb"],
  [/^10\.57967\//, "huggingface"],
  [/^10\.26275\//, "pennsieve"],
  [/^10\.48324\//, "dandi"],
  [/^10\.7303\//, "synapse"],
];

/** Hosts, matched whole or as the end of a host name (`plos.figshare.com`). */
const HOST_ARCHIVES: Readonly<Record<string, Archive>> = {
  "nemar.org": "nemar",
  "zenodo.org": "zenodo",
  "figshare.com": "figshare",
  "kilthub.cmu.edu": "figshare",
  "bridges.monash.edu": "figshare",
  "data.dtu.dk": "figshare",
  "dataverse.harvard.edu": "dataverse",
  "dataverse.nl": "dataverse",
  "osf.io": "osf",
  "datadryad.org": "dryad",
  "data.mendeley.com": "mendeley",
  "physionet.org": "physionet",
  "bnci-horizon-2020.eu": "bnci_horizon_2020",
  "gin.g-node.org": "gin",
  "scidb.cn": "scidb",
  "huggingface.co": "huggingface",
  "pennsieve.io": "pennsieve",
  "github.com": "github",
  "dandiarchive.org": "dandi",
  "synapse.org": "synapse",
};
/** The server of BNCI Horizon 2020 at Graz, which also hosts other pages. */
const BNCI_FILES = /^https?:\/\/lampx\.tugraz\.at\/~bci\/database(?:\/|$)/i;

/**
 * DOI prefixes of publishers and preprint servers. An article is not an origin: it describes the
 * data and does not hold them. A publisher missing here would be kept as `other`.
 */
const PUBLISHER_DOI =
  /^10\.(?:1001|1002|1007|1016|1017|1021|1038|1055|1056|1073|1080|1088|1089|1093|1097|1098|1101|1103|1109|1111|1113|1117|1121|1126|1145|1152|1155|1159|1162|1167|1177|1186|1212|1371|1523|2139|2196|3389|3390|3758|7554|21105|26599|31219|31234|48550|64898)\//;

/** The short forms some deposits use (`zenodo:18982867`, `physionet:grabmyo`), as addresses. */
const SHORT_FORMS: Readonly<Record<string, string>> = {
  zenodo: "https://zenodo.org/records/",
  figshare: "https://figshare.com/articles/dataset/",
  physionet: "https://physionet.org/content/",
  dandi: "https://dandiarchive.org/dandiset/",
};
const SHORT_FORM = /^(zenodo|figshare|physionet|dandi):([\w-]+)$/i;

/** Declared addresses in free text: URLs, short forms, and bare DOIs. */
const DECLARED =
  /\b(?:https?|s3):\/\/[^\s"'<>]+|\b(?:zenodo|figshare|physionet|dandi):(?!10\.)[\w-]+|\b10\.\d{4,9}\/[^\s"'<>]+/gi;
const DOI_INSIDE = /\b10\.\d{4,9}\/[^\s"'<>?&#]+/i;
/** Where NEMAR keeps files on their way in: never where a dataset comes from. */
const NEMAR_STAGED = /^https?:\/\/(?:[^/]+\.)?nemar\.org\/staged\//i;
const ZENODO_RECORD = /zenodo\.org\/(?:records?|deposit)\/(\d+)/i;

function hostArchive(url: string): Archive | null {
  if (BNCI_FILES.test(url)) return "bnci_horizon_2020";
  const host = /^https?:\/\/(?:[^/@]*@)?([^/:?#]+)/i.exec(url)?.[1].toLowerCase();
  if (!host) return null;
  for (const [known, archive] of Object.entries(HOST_ARCHIVES)) {
    if (host === known || host.endsWith(`.${known}`)) return archive;
  }
  return null;
}

/** One declared address, or null when it is an article or a staging address. */
function originOfAddress(declared: string): DatasetOrigin | null {
  const short = SHORT_FORM.exec(declared);
  const address = short ? `${SHORT_FORMS[short[1].toLowerCase()]}${short[2]}` : declared;
  if (NEMAR_STAGED.test(address)) return null;
  const isUrl = /^[a-z0-9]+:\/\//i.test(address);
  const url = address.replace(/[.,;:)\]]+$/, "");
  const zenodo = isUrl ? ZENODO_RECORD.exec(url) : null;
  const doi = zenodo ? `10.5281/zenodo.${zenodo[1]}` : DOI_INSIDE.exec(address)?.[0];
  if (doi !== undefined) {
    const key = normalizeDoiKey(doi);
    const archive = DOI_ARCHIVES.find(([shape]) => shape.test(key))?.[1];
    if (archive) return { source: archive, source_id: key };
    if (PUBLISHER_DOI.test(key)) return null;
    return { source: (isUrl && hostArchive(url)) || "other", source_id: key };
  }
  return isUrl ? { source: hostArchive(url) ?? "other", source_id: url } : null;
}

/**
 * The origin a text declares, or null when it names no place where data are kept. The first address
 * decides the archive, because `source` holds one; the other addresses of the same archive follow it
 * in `source_id`, and those of another archive are left to the attestation, which keeps the text.
 */
export function originOfText(text: string): DatasetOrigin | null {
  const found = (text.match(DECLARED) ?? [])
    .flatMap((address) => address.split(";"))
    .map(originOfAddress)
    .filter((origin) => origin !== null);
  if (found.length === 0) return null;
  const { source } = found[0];
  const ids = new Set(found.filter((o) => o.source === source).map((o) => o.source_id));
  return { source, source_id: [...ids].join("; ") };
}

/** The origin `SourceDatasets` of a `dataset_description.json` declares, or null. */
export function originOfDescription(descriptionText: string | null): DatasetOrigin | null {
  const entries = parseJsonObject(descriptionText)?.SourceDatasets;
  if (!Array.isArray(entries)) return null;
  const addresses = entries.flatMap((entry: { DOI?: unknown; URL?: unknown } | null) => {
    const address = [entry?.DOI, entry?.URL].find((v) => typeof v === "string" && v.trim() !== "");
    return address === undefined ? [] : [address as string];
  });
  return originOfText(addresses.join(" "));
}

/**
 * The origin of a deposit from its stored attestation (`datasets.attestation`, or null) and, once
 * the repository has one, its description. Never null: a redistribution that names no home, and a
 * deposit with no attestation (an older command line), are `unknown`.
 */
export function originOfDeposit(
  attestationColumn: string | null,
  descriptionText: string | null = null,
): DatasetOrigin {
  const attestation = parseJsonObject(attestationColumn);
  const upstream = attestation?.upstream_source;
  const declared = typeof upstream === "string" ? originOfText(upstream) : null;
  return (
    declared ??
    originOfDescription(descriptionText) ??
    (attestation?.deposit_type === "owner" ? FIRST_ON_NEMAR : ORIGIN_UNKNOWN)
  );
}
