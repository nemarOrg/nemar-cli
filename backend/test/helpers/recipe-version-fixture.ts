/**
 * `CUDA_REF` is nemar-process v0.1.12's CUDA image reference, used as an opaque test value for
 * `COMPUTE_RUNTIME_IMAGE`, and `CUDA_DIGEST` is its `sha256:` digest; it is not the deployed pin.
 * `COMPUTE_RUNTIME_IMAGE` is owner-set (production pins the v0.1.15 CUDA image since 0.10.77).
 * `test/fixtures/nemar-recipe-version.json` records the v0.1.12 CPU image's print (frozen),
 * `nemar-recipe-version-v0.1.14.json` the signed v0.1.14 CPU image's, and
 * `nemar-recipe-version-v0.1.16-cuda.json` the signed v0.1.16 CUDA image's manifest print.
 */

export const CUDA_REF =
  "ghcr.io/nemarorg/nemar-python@sha256:07024ff88265a5d6433636c4bcb60d6023cba3754d83af27c222a141d7d696e3";

export const CUDA_DIGEST = CUDA_REF.slice(CUDA_REF.indexOf("@") + 1);
