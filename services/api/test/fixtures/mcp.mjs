import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const server = new Server({ name: 'review-fixture', version: '1.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'echo.test', description: 'Echo a value for regression testing', inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] } }] }));
server.setRequestHandler(CallToolRequestSchema, async req => {
  if (req.params.name !== 'echo.test') throw new Error('Original wire name was lost');
  return { content: [{ type: 'text', text: 'TOOL_RESULT:' + req.params.arguments.value }] };
});
await server.connect(new StdioServerTransport());
