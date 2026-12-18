import { version } from '../../package.json';
import { name } from '../shared';

interface Tool {
  name: string;
  description: string;
  inputSchema: object;
}

const protocols = ['2025-11-25', '2025-06-18', '2025-03-26'];

// Stateless Streamable HTTP on DSH's authenticated, owner-only Fetch channel.
export async function mcp(request: Request, tool: Tool, source: string, call: (args: unknown) => Promise<unknown>) {
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== source) return new Response(null, { status: 403 });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  if (request.headers.get('X-DSH-SSO-Login') !== '1') return new Response(null, { status: 403 });
  if (request.headers.get('Content-Type')?.split(';')[0].trim() !== 'application/json')
    return new Response(null, { status: 415 });
  const protocol = request.headers.get('MCP-Protocol-Version');
  if (protocol && !protocols.includes(protocol)) return new Response(null, { status: 400 });
  const headers = { 'Cache-Control': 'no-store' };
  let id: string | number | null = null;
  const error = (code: number, message: string, status = 200) =>
    Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status, headers });
  const result = (value: unknown) => Response.json({ jsonrpc: '2.0', id, result: value }, { headers });
  let body;
  try {
    body = await request.json();
  } catch {
    return error(-32700, 'Parse error', 400);
  }
  if (body?.jsonrpc !== '2.0' || typeof body.method !== 'string') return error(-32600, 'Invalid request', 400);
  if (body.id === undefined) return new Response(null, { status: 202 });
  if (typeof body.id !== 'string' && !Number.isSafeInteger(body.id)) return error(-32600, 'Invalid request', 400);
  id = body.id;
  const params = body.params;
  switch (body.method) {
    case 'initialize':
      if (typeof params?.protocolVersion !== 'string') return error(-32602, 'Missing protocolVersion');
      return result({
        protocolVersion: protocols.includes(params.protocolVersion) ? params.protocolVersion : protocols[0],
        capabilities: { tools: {} },
        serverInfo: { name, version },
      });
    case 'ping':
      return result({});
    case 'tools/list':
      return result({ tools: [tool] });
    case 'tools/call':
      if (params?.name !== tool.name) return error(-32602, 'Unknown tool');
      try {
        const data = await call(params.arguments);
        const isError = !!data && typeof data === 'object' && 'error' in data;
        return result({ isError, content: [{ type: 'text', text: JSON.stringify(data) }] });
      } catch {
        return result({ isError: true, content: [{ type: 'text', text: 'Operation failed.' }] });
      }
    default:
      return error(-32601, 'Method not found');
  }
}
