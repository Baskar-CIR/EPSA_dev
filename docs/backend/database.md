# Database Notes

EPSA uses a production-managed database in the current standard workflow.
Local DB setup is not required for day-to-day development.

---

## Current Model

- Backend reads database connection details from `backend/.env`
- Connection targets managed infrastructure (not local docker DB)
- Schema/state are managed by the platform environment and team process

---

## Developer Expectations

- Use OneDrive-provided env values
- Do not create/maintain local Postgres/PostGIS for normal setup
- Coordinate with the team before changing database config assumptions

---

## Troubleshooting

If backend fails with database connection errors:

- Verify DB host/user/password/db values in `backend/.env`
- Verify network/VPN/access requirements for managed DB
- Check with team if managed DB credentials rotated
- Restart backend after env updates

## Distribution Interconnection Procedure

Used only by the Electrical Infrastructure report tab and its PDF. It has no map layer.

`public.distribution_interconnection_procedure` has one row per utility and state (`operator_id` is
the key). It has no geometry and no mapping table. The report takes the rows whose `state` equals the
project's state and keeps those of utilities whose area in `public.electric_retail_service_territory`
intersects the site. When more than one matches, the tab has a switch and the PDF lists each one.
The application's database login needs `SELECT` on it.

Utilities are matched by name, using `INTERCONNECTION_TERRITORIES` in
`backend/app/api/v1/electric_infra.py`. **A new `operator_id` needs an entry there**, or its
procedure is never shown.

**Coverage map fallback.** Only when no retail utility covers the site (federal wholesale suppliers
such as WAPA do not count), the utility is read from `public.utility_coverage` instead and matched
using `COVERAGE_NAMES`. The report says so and asks the reader to confirm. The login needs `SELECT`
on that table too. It has no utilities for AZ, GA, ID, NC, ND, NM, SD, TX, UT, VA or WI, and misses some
elsewhere, so there the report says the utility could not be identified or has none on file.

### Creating the table

Neither the application nor the upload script creates or alters this table. On a database that does
not have it, the database owner runs this once, before the first upload:

```sql
CREATE TABLE public.distribution_interconnection_procedure (
    operator_id                               text PRIMARY KEY,
    operator_name                             text NOT NULL,
    state                                     text NOT NULL,
    small_generator_interconnection_framework text,
    qualification_for_application             text,
    application_and_fees                      text,
    pre_application_report                    text,
    online_application_and_documentation      text,
    summary_of_findings                       text,
    process_flow                              jsonb,
    timeline                                  jsonb,
    answers_file                              text,
    model                                     text,
    created_at                                timestamptz
);

-- Replace app_login with the application's database login.
GRANT SELECT ON public.distribution_interconnection_procedure TO app_login;
```

The login used for uploads also needs `SELECT`, `INSERT` and `UPDATE`.

### Reloading

The scripts are not in this repository. In the Interconnection Distribution Procedure project run
`make_combined_parquet.py`, then `Interconnection_procedure_upload.py`. The upload updates by
`operator_id` and never deletes rows. It stops without writing anything if the table does not exist.
