# Decision log

Record significant technical and product decisions here, newest at the bottom.

| Date | Decision | Reason | Who |
| ---- | -------- | ------ | --- |
| 2026-12-13 | Approved staging deployment with 4 known high-severity Prisma dependency vulnerabilities; remediation tracked in #6. | Staging uses test data, and the affected dependencies were assessed as setup and migration tooling. | Bharath, Deep |