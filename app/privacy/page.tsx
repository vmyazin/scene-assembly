import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Metadata } from 'next';
import AccountPageShell from '@/components/account/AccountPageShell';
import { brand } from '@/lib/brand';
import { renderDocsMarkdown } from '@/lib/docs/markdown';

export const dynamic = 'force-static';

const title = `Privacy policy · ${brand.name}`;
const description = 'How Scene Assembly handles your prompts, media and account information, what Google Drive backup copies, and how to remove your data.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/privacy' },
  openGraph: { title, description, url: '/privacy', siteName: brand.name, type: 'website' },
  twitter: { card: 'summary', title, description },
};

// Only render the checked-in policy. The docs renderer trusts its Markdown.
const policy = renderDocsMarkdown(readFileSync(path.join(process.cwd(), 'app/privacy/policy.md'), 'utf8'));

export default function PrivacyPage() {
  return (
    <AccountPageShell eyebrow={brand.name} title="Privacy policy" description={description}>
      <article className="doc-prose mt-10" dangerouslySetInnerHTML={{ __html: policy }} />
    </AccountPageShell>
  );
}
