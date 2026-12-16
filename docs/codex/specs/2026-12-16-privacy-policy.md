# Public privacy policy

Status: Approved design

## Context and goals

Google Drive backup needs a public explanation of Google access, use, storage,
sharing and deletion. A visitor must be able to find it before authorizing
access. Describe the other studio data flows too, with code evidence in
`docs/privacy-audit.md` and explicit placeholders for facts the code cannot prove.

## Scope and implementation boundary

Render checked-in policy text at `app/privacy/page.tsx` with the documentation
shell. Link it from SiteFooter and BackupPanel, list it in the sitemap and
llms.txt, and test public discovery and the Google disclosures.

## Non-goals

Leave auth, backup, retention, analytics, provider requests and deployment
unchanged. This review cannot certify compliance or establish vendor terms.
