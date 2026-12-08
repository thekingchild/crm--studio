import { describe, expect, it } from 'vitest';
import { parseBridgeCliArgs, resolveMcpEndpointUrl } from './bridge.js';

describe('@crm-studio/mcp-stdio bridge helpers', () => {
  it('resolves base URLs and explicit /mcp URLs cleanly', () => {
    expect(resolveMcpEndpointUrl('https://crm.example.com').toString()).toBe('https://crm.example.com/mcp');
    expect(resolveMcpEndpointUrl('https://crm.example.com/').toString()).toBe('https://crm.example.com/mcp');
    expect(resolveMcpEndpointUrl('https://crm.example.com/mcp').toString()).toBe('https://crm.example.com/mcp');
  });

  it('parses CLI flags and environment variables', () => {
    const fromEnv = parseBridgeCliArgs([], {
      CRM_STUDIO_URL: 'https://studio.local',
      CRM_STUDIO_API_KEY: 'crm_live_test_123',
    });
    expect(fromEnv).toEqual({
      baseUrl: 'https://studio.local',
      apiKey: 'crm_live_test_123',
    });

    const fromFlags = parseBridgeCliArgs(['--url', 'http://127.0.0.1:4000', '--api-key', 'crm_live_override'], {});
    expect(fromFlags).toEqual({
      baseUrl: 'http://127.0.0.1:4000',
      apiKey: 'crm_live_override',
    });

    expect(() => parseBridgeCliArgs([], {})).toThrow(/Missing CRM Studio API key/);
  });
});
