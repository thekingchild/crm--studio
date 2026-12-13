import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { editorDataSchema } from '@crm-studio/shared';
import { DraftComparison } from './EditorDraft.js';

const email = { kind: 'email', version: 1, recipient: 'client@example.test', body: 'Earlier', later: false, when: '' } as const;
describe('UX03 recovery copies', () => {
  it('shows the changed text without rendering markup or repeating unchanged addresses', () => {
    const html = renderToStaticMarkup(<DraftComparison local={email} saved={{ ...email, body: '<img src="test">', later: true }} />);
    expect(html).toContain('Earlier');
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('<img');
    expect(html).not.toContain(email.recipient);
    expect(html).toContain('Saved copy');
  });
  it('rejects provider settings, pasted credentials, and delivery instructions', () => {
    for (const value of [
      { ...email, kind: 'provider' },
      { ...email, body: 'Password: secret-example' },
      { ...email, sendAt: '2033-01-01' },
      { ...email, requestId: 'send' },
      { ...email, body: 'Bearer 123456789abcdef' },
    ])
      expect(editorDataSchema.safeParse(value).success).toBe(false);
    expect(editorDataSchema.safeParse({ ...email, body: 'Please reset my password.' }).success).toBe(true);
  });
});
