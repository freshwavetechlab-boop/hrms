# Reusable smart bulk import

The smart bulk-import UI is module-neutral. A module supplies a `BulkImportDefinition`; the mapper reads an arbitrary `.xlsx` or `.csv`, maps source column ordinals to canonical target fields, and produces a canonical workbook for that module's existing server-side import endpoint.

## Shared flow

1. Upload a standard template, or choose **Map any spreadsheet**.
2. Detect worksheets, headers and sample values in the browser.
3. Auto-map exact canonical names and configured aliases.
4. Let the user replace mappings by drag-and-drop or by selecting source then target.
5. Open **Preview uploaded Excel** to inspect every source column and data row. Each column header contains a searchable **Map** chip for direct target selection.
6. Keep mapped source columns, connector lines, target fields and final canonical-preview columns on the same colour identity.
7. Omit unmapped source columns.
8. Block review while a required target is unmapped.
9. Generate the module's canonical workbook.
10. Use the shared editable preview and paginated renderer.
11. Submit to the existing module endpoint, where all master-data and business validation still runs.

The browser mapping is not treated as server authorization or business validation. Employee imports still pass through the existing Employee import repository.

## Reusable files

- `payroll-ui/src/components/SmartBulkUploadMapper.tsx`
- `payroll-ui/src/components/SmartBulkSourcePreview.tsx`
- `payroll-ui/src/components/SmartBulkUploadMapper.css`
- `payroll-ui/src/utils/smartBulkImport.ts`
- `payroll-ui/src/components/BulkUploadPreviewModal.tsx`
- `payroll-ui/src/components/BulkUploadProgressModal.tsx`

## Module adapter

Employee fields and aliases are defined in:

- `payroll-ui/src/config/bulkImportDefinitions.ts`

To add another module, create another `BulkImportDefinition`, pass it to `SmartBulkUploadMapper`, and handle `onPrepared` by calling that module's existing import-preview/import flow. Target field codes and canonical headers must be allowlisted in the definition; never use uploaded header text as a database identifier.

## Employee behavior

- Existing HRMS template and multi-sheet Employee imports remain available.
- Arbitrary mapping generates a flat `Employees` sheet.
- In a flat new or mixed employee workbook, a blank code can update an employee identified by an existing Employee ID or get a new code for a clear, unmatched new employee. Same-name hints and conflicting identifiers still require review. Update-only and infotype workbooks retain their existing code requirements.
- Employee Code Apply runs an identity-only check. Import runs complete validation and queues the reviewed workbook in the background. These requests allow up to two minutes. Check Notifications if the browser times out while starting an import.
- Resolve lists every unresolved blank code with its row, employee name, field and reason. **Download exceptions** exports those rows and their **Findings** without starting an import or skipping anyone. Update only never creates a new code.
- For Employee Master, use the most common unambiguous code prefix in the file, otherwise the client prefix. Default numbering starts at 00001. Continue above the largest number in that series across the client and file, preserving the widest padding (up to 12 digits) unless the user explicitly sets the width. Keep supplied codes unchanged.
- Employee import review shows the API's specific blocking reasons on each affected row. A row can report several fields, including an identifier assigned to another employee or shared by another worksheet row.
- The editable Employees preview checks the client’s masters, manager hierarchy, optional identifiers, configured fields and salary references. Clicking **Import** checks Department, Designation, Grade, Employee Type, Employee Category and Work Location in a flat Employee Master upload. Each unresolved value appears once with its affected Excel rows.
- **Resolve master values** offers activation or creation with the relevant settings permission. Shared activation requires an unrestricted administrator. Users can map to an active value, clear optional cells or skip whole rows and export them with Findings. A mismatched location ID can be cleared while keeping the name. Mapping a location writes its ID so identical names stay distinct.
- Recheck the edited file before reviewing employee conflicts. Show a final confirmation after a master decision. Save approved master changes during import only for values used by included, validated drafts. Reuse the module-neutral BulkMasterResolution dialog and applyMasterDecisions helper with a module’s own scoped review and persistence rules.
- The employee conflict dialog offers to clear listed optional cells in the upload. This includes every duplicate copy. Saved values survive blank cells on updates. The edited upload is reviewed again before saving. Keep values preserves the original input for the exceptions workbook. The next dialog offers to download and skip flagged rows or review them individually.
- In **Review individually**, **Clear** removes the listed optional values only from that card’s upload row. The same review stays open while the whole file is rechecked. Matching values in other rows stay intact. The comparison shows only identifiers with an actual Employee Master match. Confirm the refreshed review before importing.
- The preview and review cards show the affected column and its full value from the current upload. **Will clear** identifies the cells the action will empty. Employee Master comparisons keep their existing masking.
- An employee-specific conflict during final processing leaves the other Employees rows eligible. Download any late exceptions from the active job result while the uploaded file is still available in the page. Job-level failures and the separate multi-sheet infotype workflow keep their existing handling.
- **Skip all issues & download Excel** prepares clear matches for confirmation and exports unresolved or skipped rows from the reviewed workbook. **Findings** lists each issue using the row number in **Employees** and the original import row. Correct **Employees** and upload the workbook again. Employee bulk upload ignores **Findings**.
- `Portal Access` and `Active` default to `TRUE` when not mapped.
- `Change Reason` defaults to `Smart spreadsheet import`.
- Employee master validation, lookups, infotypes, upsert and login provisioning continue through the current API.
- The Employee Master worker still locks and commits one employee at a time. It reads identity candidates again inside the lock, then runs the shared identity rules. A duplicate introduced after preview remains a row exception. Salary, personal, bank, history and audit writes use fewer database requests within that transaction.
- The job publishes committed and skipped counts every two seconds while rows are being processed. The final status includes the last partial interval. A slow row can span an interval without changing the count.

## Browser coverage

The guarded test is:

- `playwright-e2e/tests/employees/employee-smart-bulk-upload.spec.ts`

It is intentionally skipped unless `RUN_EMPLOYEE_BULK_MUTATIONS=1` is supplied. It verifies arbitrary headers, auto/manual mapping, connector colours, skipped columns, canonical preview, import request, completion and Employee Master visibility.
