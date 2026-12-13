# Staff Home review

The first change should connect the overdue alert directly to the affected invoices. Preserve the existing role templates, saved layouts and permission checks.

## 1. Desktop overview · Clear alert, unclear follow-through

![Owner Home at 1366 × 940](01-desktop.png)

The alert is prominent, but the overdue amount is on another card. Show “2 overdue invoices · ₦430,000” together and open exactly those invoices. The alert in `apps/api/src/services/dashboard-service.ts` currently supplies the invoices route without a status filter. The invoice chart, pipeline and task callbacks in `apps/web/src/features/dashboard/StaffDashboardPage.tsx` also discard the selected segment.

Use explicit status names and unbroken amounts below the donut. A narrow legend currently splits each amount across three lines. Offer the revenue values on focus and tap as well as hover. Use native links or buttons for interactive record rows and test keyboard activation.

Label cash collected by its period and open receivables as current. The collection percentage compares net receipts with invoices issued in the period and caps the result at 100%. Receipts can settle older invoices. Give the ratio an explanation, or show the share of the selected invoices actually settled.

## 2. Mobile overview · Readable cards, too much scrolling

![Owner Home at 390 × 844](02-mobile.png)

The date, layout and action controls take three rows. Keep the selected period and a single Create menu on the first row, with layout editing under a secondary menu. Bring the alert and today’s deadlines above the longer card list. Let staff pin individual indicators within the existing metrics widget.

## Scope

Local Chrome captures of the current build using a synthetic owner, three customers and three invoices. Live updates were disabled for capture. Routing and calculations were checked in code. This review did not measure production usage, screen reader behavior or physical device interactions. No application files were changed.
