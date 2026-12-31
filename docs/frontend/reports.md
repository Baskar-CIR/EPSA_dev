# Frontend Report Flow

Frontend report experience depends on backend API + async workers.

---

## Runtime Requirements

For report generation/testing in local development, keep all running:

- Backend API (`uvicorn app.main:app --reload --port 8000`)
- Report worker (`python -m app.workers.report_generator`)
- Export worker (`python -m app.workers.export_worker`)
- Redis (`docker-compose up -d redis`)
- Frontend (`npm run dev`)

If workers are not running, report/export actions may stay pending or fail.

---

## Frontend Responsibilities

- Trigger report-related backend actions from user workflow
- Display processing/progress states
- Fetch and present final report/export outputs
- Handle transient errors with retry-friendly UI behavior

---

## Troubleshooting

### Report stuck in processing

- Confirm both workers are running
- Confirm Redis is healthy (`redis-cli ping` via container)
- Check backend logs for queue/worker errors

### Export action fails

- Confirm export worker is active
- Confirm backend env has required integrations configured

## Distribution Interconnection Procedure

Reports > Electrical Infrastructure > **IC Procedure** (after Distribution Lines), and a matching
numbered subsection in the PDF. Both report views use
`components/report/components/InterconnectionProcedures.tsx`.

The tab is content only: no map layer, legend, map image or layer panel entry. Sections follow the DDR
layout: process flow figure, review level chart, framework, qualification, fees, pre-application and
documentation, mailing address and contacts, summary. Only the utility serving the site is shown, matched
by service territory (see [database.md](../backend/database.md)); when the site overlaps more than one,
the tab has a switch and the PDF lists each. When no territory has a utility, the coverage map is used and
the tab and PDF say so. The contact table is split out of the
application text by `_split_contacts` in `electric_infra.py`; it lists only e-mail addresses, phone and fax numbers and postal addresses, without the wording around them. The tab also lists the steps and levels as tables; the PDF leaves those out
because the figures show them. Figures and tables carry no source column or line. Short utility names are
expanded by `INTERCONNECTION_FULL_NAMES` in `electric_infra.py`. The figures are drawn from the data in
`InterconnectionFigures.tsx` and `pdf_interconnection_figures.py`; keep the two in step.

`interconnection_procedures` in the electrical section data means:

| Value | Shown |
| --- | --- |
| list | One entry per utility serving the site; an empty list reads that none is on file for it, or that the utility could not be identified (`interconnection_source` = `unidentified`) |
| `null` | The procedure or service territory lookup failed |
| missing | The report predates this feature; generate the electrical section again |
