## Amendment 2026-12-14 (owner, #2880, #2949): a figshare collection of up to 100 members, and DataCite rights when figshare gives none

Resolver `license-lineage/9` (the DOI cache key stays `doi4:`), carried by contributor PR #3082, with a "version 9" entry in the `RESOLVER_VERSION` docblock.
As with `/8`, the bump keeps a source record cached under `/8` from being served; a stored review verdict changes only when the request is reviewed again.
The owner's rule stands: anything the resolver cannot determine is `unresolved` (an administrator's decision, no depositor mail), and a failed read never moves an outcome toward permission.

- **A figshare collection of up to 100 members is read whole.**
  The resolver lists the members through figshare's API in two pages, `/v2/collections/<id>/articles?page_size=100&page=1` and `page=2`.
  The first page holds at most 100 members and the second must be empty; a second page that holds any member (more than 100 members, or a server that did not honor `page_size`) leaves the collection `unresolved`.
  A failed page read, a page that is not a list, or a member without an integer id leaves it `unresolved`, as does a collection with no member.
  Each member's license is read as before (`/v2/articles/<id>`), at most 8 reads in flight, and every member is judged on its own as the amendment of 2026-11-27 requires; when several members fail, the first in list order names the cause.
  So that a full collection fits, `LINEAGE_FETCH_BUDGET` rises from 60 to 200 requests per lineage (a 100-member collection's first attempts are 103: its DataCite record, two list pages and 100 members; the other sources and the retries keep the 60 they had, rounded up); this is still far below the Worker's subrequest allowance (`SUBREQUESTS_PER_INVOCATION`, 10,000).
  This supersedes the bound of ten members of the amendment of 2026-11-27 ("data containers are not publications").
- **A figshare dataset with no license on figshare reads its DataCite rights.**
  When figshare's API gives a data-like article (a `dataset`, or a paper-typed record whose files are data, amendment of 2026-11-28) no license, the resolver reads the DataCite record of the DOI figshare gives for that article version, once, with the lineage's retries.
  It uses that record's `rightsList` only when every entry `dataciteLicenses` keeps is a recognized license (none reads `other` or `none`): `InC/1.0` alone, `InC/1.0` beside a waiver (kept by the amendment of 2026-12-12, so it reads `other`), an unrecognized text, or an empty list leaves the source `unresolved`, as it was.
  A record DataCite does not hold (404), and a figshare record whose DOI is not registered (the resolver's `figshare:` fallback id), are `unresolved`, as before; a DataCite read that fails (a 5xx, a timeout, a body that is not a record) is a failed read, never cached, so the next lineage tries again.
  The source's `evidence_url` is then the DataCite record that gave the license, so the decision card and `show` link to where the license was read; its declared licenses are DataCite's entries.
  Figshare's own license, when it gives one, always decides, and DataCite is never read for it.
  This narrows the amendment of 2026-11-27 ("figshare article URLs") that a figshare dataset with no license is `unresolved`.
- **Reported cases.** #2880: the collection `10.6084/m9.figshare.c.8887521` (12 members, each CC BY on figshare) read `unresolved` under the bound of ten. #2949: articles on figshare and institutional figshare (`10.25452/figshare.plus.*`, `10.5522/04/*`) whose v2 record has no license while DataCite's `rightsList` gives `CC-BY-4.0` or `CC0-1.0`; 46 upload stops were recorded under `figshare_api_license_missing` on 2026-12-06.
- **Pinned in tests** (`test/license-lineage-repositories.test.ts`, with the registry stand-in): 100 members resolve and 101 are `unresolved`; a short first page with a non-empty second page is `unresolved`; a failed member read is `unresolved`; the DataCite fallback reads a recognized license with the DataCite `evidence_url`, and leaves `InC/1.0` alone, `InC/1.0` beside CC0, an unrecognized text, a 404 and a 503 `unresolved` (the 503 not cached); a figshare license present means no DataCite request.
