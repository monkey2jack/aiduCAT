import { once } from 'node:events';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { createLarkChannel } from '@larksuite/channel';
import { expect, it, vi } from 'vitest';

// Resolve the same transport and codec that the pinned channel SDK actually uses.
const require = createRequire(import.meta.url);
const channelRequire = createRequire(require.resolve('@larksuite/channel'));
const sdkRequire = createRequire(channelRequire.resolve('@larksuiteoapi/node-sdk'));
const { WebSocketServer } = sdkRequire('ws');
const { parse } = sdkRequire('protobufjs');

// Feishu long-connection wire fields used for event delivery and acknowledgement.
const frameType = parse(`
  message Header { required string key = 1; required string value = 2; }
  message Frame {
    required uint64 seqId = 1;
    required uint64 logId = 2;
    required int32 service = 3;
    required int32 method = 4;
    repeated Header headers = 5;
    optional bytes payload = 8;
  }
`).root.lookupType('Frame');

interface Peer {
  on(event: 'message', handler: (data: Buffer) => void): void;
  send(data: Uint8Array): void;
  terminate(): void;
}

function cardActionFrame(id: string): Uint8Array {
  const payload = {
    schema: '2.0',
    header: { event_id: id, event_type: 'card.action.trigger' },
    event: {
      context: { open_message_id: id, open_chat_id: 'oc_test' },
      operator: { open_id: 'ou_test' },
      action: { tag: 'button', value: { action: 'status' } },
    },
  };
  return frameType.encode({
    seqId: 1, logId: 1, service: 1, method: 1,
    headers: [
      { key: 'type', value: 'event' }, { key: 'message_id', value: id },
      { key: 'sum', value: '1' }, { key: 'seq', value: '0' },
    ],
    payload: Buffer.from(JSON.stringify(payload)),
  }).finish();
}

it('reconnects the Feishu SDK and delivers a card callback response over the new socket', async () => {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    switch (req.url) {
      case '/open-apis/auth/v3/tenant_access_token/internal':
        res.end(JSON.stringify({ code: 0, tenant_access_token: 'offline-token', expire: 7200 }));
        break;
      case '/open-apis/bot/v3/info':
        res.end(JSON.stringify({ code: 0, bot: { open_id: 'ou_bot', app_name: 'test' } }));
        break;
      case '/callback/ws/endpoint': {
        const { port } = server.address() as AddressInfo;
        res.end(JSON.stringify({ code: 0, data: {
          URL: `ws://127.0.0.1:${port}/ws?device_id=test&service_id=1`,
          ClientConfig: { PingInterval: 60, ReconnectCount: 2, ReconnectInterval: 1, ReconnectNonce: 0 },
        } }));
        break;
      }
      default:
        res.writeHead(404).end();
    }
  });
  const wsServer = new WebSocketServer({ server });
  const peers: Peer[] = [];
  wsServer.on('connection', (peer: Peer) => peers.push(peer));
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const { port } = server.address() as AddressInfo;
  const channel = createLarkChannel({
    appId: 'cli_0000000000000000', appSecret: 'offline-test-only', domain: `http://127.0.0.1:${port}`,
    connectTimeoutMs: 3000, loggerLevel: 1,
  });
  const reconnected = vi.fn();
  const handled: string[] = [];
  channel.on({
    reconnected,
    cardAction(event) {
      handled.push(event.messageId);
      return { toast: { type: 'success', content: event.messageId } };
    },
  });
  // Keep the SDK's loopback HTTP requests local even when the runner sets a proxy.
  vi.stubEnv('no_proxy', '127.0.0.1');
  try {
    await channel.connect();
    expect(peers).toHaveLength(1);
    peers[0]!.terminate();
    await vi.waitFor(() => expect(reconnected).toHaveBeenCalledOnce(), { timeout: 5000 });
    expect(channel.getConnectionStatus()?.state).toBe('connected');
    expect(peers).toHaveLength(2);

    const peer = peers[1]!;
    const frames: Buffer[] = [];
    peer.on('message', (data) => frames.push(data));
    peer.send(cardActionFrame('om_after_reconnect'));
    await vi.waitFor(() => {
      const ack = frames.map((data) => frameType.decode(data)).find((frame) => frame.method === 1);
      expect(ack).toBeDefined();
      const response = JSON.parse(Buffer.from(ack.payload).toString());
      expect(response.code).toBe(200);
      expect(JSON.parse(Buffer.from(response.data, 'base64').toString())).toEqual({
        toast: { type: 'success', content: 'om_after_reconnect' },
      });
    }, { timeout: 3000 });
    expect(handled).toEqual(['om_after_reconnect']);
  } finally {
    vi.unstubAllEnvs();
    await channel.disconnect();
    for (const peer of peers) peer.terminate();
    await new Promise<void>((resolve) => wsServer.close(resolve));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 15000);
