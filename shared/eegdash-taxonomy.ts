/**
 * EEGDash dataset taxonomy (pathology, experiment type, stimulus modality)
 * and DataCite subject mapping (issue #1889).
 *
 * Zero external dependencies so both `shared/`, `src/`, and `backend/` can
 * import the controlled vocabulary and DataCite mapping.
 */

export const EEGDASH_TAXONOMY_VERSION = "eegdash-v2" as const;

export const EEGDASH_PATHOLOGY_VALUES = [
  "Healthy",
  "Epilepsy",
  "Psychiatric (transdiagnostic)",
  "Other clinical",
  "Parkinson's",
  "Stroke",
  "ALS",
  "Unknown",
  "Spinal cord injury",
  "Depression",
  "Dementia",
  "Schizophrenia spectrum",
  "Chronic pain",
  "TBI",
  "Obesity",
  "Alcohol use disorder",
  "Cancer",
  "Autism",
  "Dyslexia",
  "Disorders of consciousness",
] as const;

export const EEGDASH_EXPERIMENT_TYPE_VALUES = [
  "Perception",
  "Attention",
  "Motor",
  "Clinical",
  "Language",
  "Intervention",
  "Memory",
  "Learning",
  "Resting-state",
  "Affect",
  "Decision-making",
  "Sleep",
  "Other",
  "Unknown",
  "Consciousness",
] as const;

export const EEGDASH_STIMULUS_MODALITY_VALUES = [
  "Visual",
  "No stimulus",
  "Auditory",
  "Multisensory",
  "Unknown",
  "Tactile",
  "Other",
] as const;

export type ClassificationReviewStatus = "unreviewed" | "accepted" | "corrected";

export interface ClassificationTerm {
  label: string;
  scheme?: string;
  uri?: string;
  confidence?: number;
}

export interface DatasetClassification {
  taxonomy: string;
  pathology?: ClassificationTerm[];
  experiment_type?: ClassificationTerm[];
  stimulus_modality?: ClassificationTerm[];
  source?: string;
  model?: string;
  config_hash?: string;
  tagged_at?: string;
  review?: ClassificationReviewStatus;
}

export interface DataCiteSubject {
  subject: string;
  subjectScheme?: string;
  schemeUri?: string;
  valueUri?: string;
}

export const DEFAULT_TAXONOMY_CONFIDENCE_THRESHOLD = 0.7;

const PATHOLOGY_MESH_URIS: Record<string, { scheme: string; schemeUri: string; valueUri: string }> =
  {
    Healthy: {
      scheme: "SNOMED-CT",
      schemeUri: "http://snomed.info/sct",
      valueUri: "http://purl.bioontology.org/ontology/SNOMEDCT/102957003",
    },
    Epilepsy: {
      scheme: "MeSH",
      schemeUri: "http://id.nlm.nih.gov/mesh",
      valueUri: "http://id.nlm.nih.gov/mesh/D004827",
    },
    "Parkinson's": {
      scheme: "MeSH",
      schemeUri: "http://id.nlm.nih.gov/mesh",
      valueUri: "http://id.nlm.nih.gov/mesh/D010300",
    },
    Stroke: {
      scheme: "MeSH",
      schemeUri: "http://id.nlm.nih.gov/mesh",
      valueUri: "http://id.nlm.nih.gov/mesh/D020521",
    },
    Dementia: {
      scheme: "MeSH",
      schemeUri: "http://id.nlm.nih.gov/mesh",
      valueUri: "http://id.nlm.nih.gov/mesh/D003704",
    },
  };

const STIMULUS_HED_URIS: Record<string, { scheme: string; schemeUri: string; valueUri: string }> = {
  Visual: {
    scheme: "HED",
    schemeUri: "https://www.hedtags.org/hed-vocabulary",
    valueUri: "https://www.hedtags.org/hed-vocabulary/Visual-presentation",
  },
  Auditory: {
    scheme: "HED",
    schemeUri: "https://www.hedtags.org/hed-vocabulary",
    valueUri: "https://www.hedtags.org/hed-vocabulary/Auditory-presentation",
  },
  Tactile: {
    scheme: "HED",
    schemeUri: "https://www.hedtags.org/hed-vocabulary",
    valueUri: "https://www.hedtags.org/hed-vocabulary/Somatosensory-presentation",
  },
};

function isTermEligibleForDoi(
  term: ClassificationTerm,
  review: ClassificationReviewStatus | undefined,
  minConfidence: number,
): boolean {
  if (review === "accepted" || review === "corrected") return true;
  return typeof term.confidence === "number" && term.confidence >= minConfidence;
}

/**
 * Convert an EEGDash `DatasetClassification` into coded DataCite `subjects`.
 * Unreviewed terms below `minConfidence` (default 0.7) are excluded so low-confidence
 * LLM tags never pollute minted DOIs.
 */
export function classificationToDataCiteSubjects(
  classification: DatasetClassification | null | undefined,
  opts?: { minConfidence?: number },
): DataCiteSubject[] {
  if (!classification) return [];
  const minConfidence = opts?.minConfidence ?? DEFAULT_TAXONOMY_CONFIDENCE_THRESHOLD;
  const subjects: DataCiteSubject[] = [];

  for (const term of classification.pathology ?? []) {
    if (!isTermEligibleForDoi(term, classification.review, minConfidence)) continue;
    const mapped = PATHOLOGY_MESH_URIS[term.label];
    subjects.push({
      subject: term.label,
      subjectScheme: term.scheme ?? mapped?.scheme ?? EEGDASH_TAXONOMY_VERSION,
      ...(mapped?.schemeUri ? { schemeUri: mapped.schemeUri } : {}),
      ...(term.uri || mapped?.valueUri ? { valueUri: term.uri ?? mapped?.valueUri } : {}),
    });
  }

  for (const term of classification.experiment_type ?? []) {
    if (!isTermEligibleForDoi(term, classification.review, minConfidence)) continue;
    subjects.push({
      subject: term.label,
      subjectScheme: term.scheme ?? EEGDASH_TAXONOMY_VERSION,
      ...(term.uri ? { valueUri: term.uri } : {}),
    });
  }

  for (const term of classification.stimulus_modality ?? []) {
    if (!isTermEligibleForDoi(term, classification.review, minConfidence)) continue;
    const mapped = STIMULUS_HED_URIS[term.label];
    subjects.push({
      subject: term.label,
      subjectScheme: term.scheme ?? mapped?.scheme ?? EEGDASH_TAXONOMY_VERSION,
      ...(mapped?.schemeUri ? { schemeUri: mapped.schemeUri } : {}),
      ...(term.uri || mapped?.valueUri ? { valueUri: term.uri ?? mapped?.valueUri } : {}),
    });
  }

  return subjects;
}
