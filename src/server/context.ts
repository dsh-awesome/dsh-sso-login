import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';

type Next = () => Promise<void>;

export interface Peer {
  signal: AbortSignal;
  dispose(): Promise<void>;
}

export interface Host {
  logger?: { warn(message: string): void };
  profileContext: { name: string; dir: string };
  webStartup: { publicUrl?: string; trustedHosts: string[] };
  webServer: { host: string; protocol: string };
  connection: {
    fetch: {
      register(route: {
        path: string;
        methods: string[];
        requestBody: 'buffered';
        fetch(request: Request): Promise<Response>;
      }): void;
    };
    createPeer(options: { principal: { kind: 'owner' } }): Peer;
    authentication: {
      authenticate(request: { headers: Headers | IncomingHttpHeaders }): { peer?: Peer };
      register(provider: { authenticate(request: { headers: Headers | IncomingHttpHeaders }): Peer | undefined }): void;
    };
  };
  get(service: 'deviceHub'):
    | {
        bindLogin(peer: Peer, identity: { id: string; kind: 'browser'; secure: boolean; loginAt: number }): void;
      }
    | undefined;
  provide(service: 'dshSsoToken', value: object): () => Promise<void>;
  on(
    event: 'webserver/request',
    handle: (req: IncomingMessage, res: ServerResponse, next: Next) => Promise<void>,
    options?: { prepend: boolean },
  ): void;
  on(
    event: 'webserver/upgrade',
    handle: (req: IncomingMessage, socket: Duplex, head: Buffer, peer: Peer | undefined, next: Next) => Promise<void>,
    options?: { prepend: boolean },
  ): void;
  on(
    event: 'webserver/entry-url',
    handle: (base: string, entries: { label: string; url: string; open: boolean }[]) => void,
    options?: { prepend: boolean },
  ): void;
  effect(effect: () => () => Promise<void>): void;
}
