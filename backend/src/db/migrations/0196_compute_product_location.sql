-- Where a pipeline job's product and a derivative's files live (derivative-store-direct, card D1).
--
-- WHAT THIS IS FOR. A pipeline job's product is to go straight into the public bucket under
-- `{dataset}/nemar-derivatives/{folder}/`, with its full private files in the records bucket under
-- `derivative-records/{dataset}/{folder}/`, instead of being copied into the R2 derivative bucket under `d/<key>/`.
-- Every reader asks one module where an object is (`services/compute-product-location.ts`); these three columns are
-- what it reads. Nothing here goes direct yet: no code sets the two stamp columns, and every derivative row keeps
-- its `d/<key>/` location.
--
-- `compute_pipeline_stamps.product_signed_until`: set means the stamp's job had its product signed straight into
-- the public and records buckets, and until when the addresses it was handed live. NULL is a job that uploaded to
-- the results bucket, every stamp that exists when this lands included. On the stamp, not on `compute_jobs`, whose
-- columns are frozen.
--
-- `compute_pipeline_stamps.product_swept_at`: when a direct product that never became a derivative was swept from
-- the buckets. NULL until a sweep marks it.
--
-- `compute_derivatives.location`: set means a row whose files were copied into the R2 derivative bucket, under
-- exactly this prefix (`d/<key>/`); NULL means a row stored direct, whose files are under its folder's prefixes.
-- Every row that exists when this lands is a copied row, so each gets `'d/' || key || '/'`, and the store's insert
-- writes the same. The column can be dropped once no copied row is left.
--
-- ADDITIVE AND NULLABLE. No CHECK, no index, no table; no column on `compute_jobs`. The one UPDATE writes only the
-- new column, which no trigger of the table guards (a published row keeps its class, its state and its doi).

ALTER TABLE compute_pipeline_stamps ADD COLUMN product_signed_until TEXT;

ALTER TABLE compute_pipeline_stamps ADD COLUMN product_swept_at TEXT;

ALTER TABLE compute_derivatives ADD COLUMN location TEXT;

UPDATE compute_derivatives SET location = 'd/' || key || '/';
