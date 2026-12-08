import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListResourcesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js';

export interface McpStdioBridgeOptions {
  /** Base URL of CRM Studio (e.g. https://crm.yourdomain.com or http://localhost:4000) */
  baseUrl: string;
  /** Scoped CRM Studio API key (crm_live_...) */
  apiKey: string;
  /** Optional custom fetch implementation (useful for unit tests) */
  fetchImpl?: typeof fetch;
}

export function resolveMcpEndpointUrl(baseUrl: string): URL {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  const full = trimmed.endsWith('/mcp') ? trimmed : `${trimmed}/mcp`;
  return new URL(full);
}

export function parseBridgeCliArgs(argv: string[], env: Record<string, string | undefined> = process.env): McpStdioBridgeOptions {
  let baseUrl = env.CRM_STUDIO_URL ?? env.CRM_STUDIO_MCP_URL ?? 'http://localhost:4000';
  let apiKey = env.CRM_STUDIO_API_KEY ?? '';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === '--url' || arg === '-u') && argv[i + 1]) {
      baseUrl = argv[++i]!;
    } else if ((arg === '--api-key' || arg === '-k') && argv[i + 1]) {
      apiKey = argv[++i]!;
    }
  }

  if (!apiKey) {
    throw new Error('Missing CRM Studio API key. Provide CRM_STUDIO_API_KEY or --api-key <key>.');
  }

  return { baseUrl, apiKey };
}

export async function createMcpRemoteClient(options: McpStdioBridgeOptions): Promise<Client> {
  const endpoint = resolveMcpEndpointUrl(options.baseUrl);
  const client = new Client(
    {
      name: 'crm-studio-mcp-stdio',
      version: '0.1.0',
    },
    {
      capabilities: {},
    },
  );

  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: options.fetchImpl,
    requestInit: {
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
      },
    },
  });

  await client.connect(transport);
  return client;
}

export async function createStdioBridgeServer(options: McpStdioBridgeOptions): Promise<{
  server: Server;
  remoteClient: Client;
  close: () => Promise<void>;
}> {
  const remoteClient = await createMcpRemoteClient(options);

  const server = new Server(
    {
      name: 'crm-studio-mcp-stdio',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const res = await remoteClient.listTools();
    return { tools: res.tools };
  });

  server.setRequestHandler(CallToolRequestSchema, async req => {
    const res = await remoteClient.callTool({
      name: req.params.name,
      arguments: req.params.arguments ?? {},
    });
    return res;
  });

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    const res = await remoteClient.listResources();
    return { resources: res.resources };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async req => {
    const res = await remoteClient.readResource({ uri: req.params.uri });
    return { contents: res.contents };
  });

  return {
    server,
    remoteClient,
    close: async () => {
      await server.close();
      await remoteClient.close();
    },
  };
}

export async function runStdioBridge(options: McpStdioBridgeOptions): Promise<void> {
  const { server, close } = await createStdioBridgeServer(options);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  const onSignal = async () => {
    await close();
    process.exit(0);
  };
  process.on('SIGINT', () => void onSignal());
  process.on('SIGTERM', () => void onSignal());
}
