import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export interface McpHandle {
  call(name: string, args?: Record<string, unknown>): Promise<string>;
  close(): Promise<void>;
  tools(): Promise<unknown[]>;
}

/** Spawn an MCP server over stdio and return a tiny text-only client. */
export async function connect(command: string, args: string[], env?: Record<string, string>): Promise<McpHandle> {
  const transport = new StdioClientTransport({ command, args, env: { ...process.env, ...env } as Record<string, string>, stderr: 'ignore' });
  const client = new Client({ name: 'leanbrowse-test', version: '0.0.0' });
  await client.connect(transport);
  return {
    async call(name, args = {}) {
      const r: any = await client.callTool({ name, arguments: args }, undefined, { timeout: 120000 });
      return (r.content ?? []).map((c: any) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
    },
    close: () => client.close(),
    tools: async () => (await client.listTools()).tools,
  };
}
