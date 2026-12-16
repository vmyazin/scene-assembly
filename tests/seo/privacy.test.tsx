import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { GET as llmsTxt } from '@/app/llms.txt/route';
import PrivacyPage, { dynamic, metadata } from '@/app/privacy/page';
import SiteFooter from '@/components/SiteFooter';
import { brand } from '@/lib/brand';
import { PROVIDER_LABELS } from '@/lib/engines/registry';

describe('public privacy policy', () => {
  const page = new DOMParser().parseFromString(renderToStaticMarkup(<PrivacyPage />), 'text/html');

  it('is available in the initial HTML with its own canonical URL', async () => {
    expect(dynamic).toBe('force-static');
    expect(metadata.alternates?.canonical).toBe('/privacy');
    expect(page.querySelector('h1')?.textContent).toBe('Privacy policy');
    expect(await llmsTxt().text()).toContain(`[Privacy policy](${brand.siteUrl}/privacy)`);
  });

  it('shows the confirmed effective date and operator details without placeholders', () => {
    expect(page.body.textContent).not.toContain('[TODO');
    expect(page.body.textContent).toContain('December 16, 2026');
    expect(page.body.textContent).toContain('Simon Myazin');
    expect(page.body.textContent).toContain('the State of Florida, United States');
    expect(page.querySelector('a[href="mailto:support@mzork.com"]')?.textContent).toBe('support@mzork.com');
  });

  it('links from the server-rendered home footer without a session', () => {
    const home = new DOMParser().parseFromString(renderToStaticMarkup(<SiteFooter />), 'text/html');
    expect(home.querySelector('footer a[href="/privacy"]')?.textContent).toBe('Privacy policy');
  });

  it('explains both Google grants and links to Limited Use at the backup panel destination', () => {
    expect(page.getElementById('google-drive-backup')?.tagName).toBe('H2');
    expect(page.body.textContent).toContain('openid email profile');
    expect(page.body.textContent).toContain('https://www.googleapis.com/auth/drive.file');
    expect(page.body.textContent).toContain('Limited Use requirements');
    expect(page.querySelector('a[href="https://developers.google.com/terms/api-services-user-data-policy"]')?.textContent)
      .toBe('Google API Services User Data Policy');
  });

  it('names all generation providers', () => {
    for (const provider of Object.values(PROVIDER_LABELS)) expect(page.body.textContent).toContain(provider);
  });
});
