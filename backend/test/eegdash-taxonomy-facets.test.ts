import { describe, expect, test } from "bun:test";
import {
  type DatasetClassification,
  classificationToDataCiteSubjects,
} from "../../shared/eegdash-taxonomy";

describe("classificationToDataCiteSubjects", () => {
  test("maps accepted/high-confidence terms to coded DataCite subjects and excludes low-confidence unreviewed terms", () => {
    const classification: DatasetClassification = {
      taxonomy: "eegdash-v2",
      review: "unreviewed",
      pathology: [
        { label: "Parkinson's", confidence: 0.9 },
        { label: "Depression", confidence: 0.4 },
      ],
      experiment_type: [{ label: "Resting-state", confidence: 0.85 }],
      stimulus_modality: [{ label: "Auditory", confidence: 0.95 }],
    };

    const subjects = classificationToDataCiteSubjects(classification);
    expect(subjects.map((s) => s.subject)).toEqual(["Parkinson's", "Resting-state", "Auditory"]);
    expect(subjects[0]?.subjectScheme).toBe("MeSH");
    expect(subjects[0]?.valueUri).toBe("http://id.nlm.nih.gov/mesh/D010300");
    expect(subjects[2]?.subjectScheme).toBe("HED");
    expect(subjects[2]?.valueUri).toBe("https://www.hedtags.org/hed-vocabulary/Auditory-presentation");
  });

  test("includes all terms when review is accepted", () => {
    const classification: DatasetClassification = {
      taxonomy: "eegdash-v2",
      review: "accepted",
      pathology: [{ label: "Healthy", confidence: 0.5 }],
    };
    const subjects = classificationToDataCiteSubjects(classification);
    expect(subjects).toHaveLength(1);
    expect(subjects[0]?.subjectScheme).toBe("SNOMED-CT");
  });
});
