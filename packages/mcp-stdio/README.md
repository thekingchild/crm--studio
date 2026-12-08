# `@crm-studio/mcp-stdio`

Thin stdio Model Context Protocol (MCP) CLI bridge that connects desktop AI assistants (Claude Desktop, Cursor, Antigravity) to any self-hosted **CRM Studio** `/mcp` Streamable HTTP endpoint.

## Configuration

Generate a scoped API key in **CRM Studio → Settings → API & Webhooks**, then configure your MCP client:

```json
{
  "mcpServers": {
    "crm-studio": {
      "command": "npx",
      "args": ["-y", "@crm-studio/mcp-stdio"],
      "env": {
        "CRM_STUDIO_URL": "https://crm.yourdomain.com",
        "CRM_STUDIO_API_KEY": "crm_live_..."
      }
    }
  }
}
```
