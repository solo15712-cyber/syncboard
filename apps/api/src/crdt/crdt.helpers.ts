import * as Y from 'yjs';

export interface BoardItem {
  id: string;
  kind: 'sticky' | 'service' | 'database';
  title: string;
  body: string;
  x: number;
  y: number;
  color: string;
  updatedBy: string;
}

export function createSeededDoc(kind: 'architecture' | 'roadmap'): Y.Doc {
  const doc = new Y.Doc();
  const items = doc.getMap<BoardItem>('items');

  const seed: BoardItem[] =
    kind === 'architecture'
      ? [
          {
            id: 'node-gw',
            kind: 'service',
            title: 'API Gateway + Nginx',
            body: 'TLS termination, WebSocket upgrade & rate limiting',
            x: 80,
            y: 90,
            color: '#6366f1',
            updatedBy: 'System',
          },
          {
            id: 'node-nest',
            kind: 'service',
            title: 'NestJS CRDT Cluster',
            body: 'Stateless WS nodes synced over Redis Pub/Sub',
            x: 370,
            y: 90,
            color: '#0ea5e9',
            updatedBy: 'System',
          },
          {
            id: 'node-pg',
            kind: 'database',
            title: 'PostgreSQL 16',
            body: 'Binary Yjs snapshots + version audit trail',
            x: 660,
            y: 90,
            color: '#10b981',
            updatedBy: 'System',
          },
          {
            id: 'note-1',
            kind: 'sticky',
            title: 'Try Offline CRDT Merge',
            body: 'Click "Go Offline", drag or edit cards, then reconnect — zero conflicts!',
            x: 120,
            y: 280,
            color: '#f59e0b',
            updatedBy: 'Architect',
          },
          {
            id: 'note-2',
            kind: 'sticky',
            title: 'Live Dual-Client Test',
            body: 'Click "Open Split View" in the top bar to see 2 live cursors sync in real time.',
            x: 440,
            y: 280,
            color: '#ec4899',
            updatedBy: 'Lead Dev',
          },
        ]
      : [
          {
            id: 'rm-1',
            kind: 'sticky',
            title: 'Q1: CRDT Core Engine',
            body: 'Yjs binary delta sync + Redis horizontal fanout',
            x: 60,
            y: 60,
            color: '#d97706',
            updatedBy: 'Product',
          },
          {
            id: 'rm-2',
            kind: 'sticky',
            title: 'Q2: Presence & Cursors',
            body: 'Sub-20ms cursor broadcast + live awareness badges',
            x: 360,
            y: 60,
            color: '#059669',
            updatedBy: 'Product',
          },
          {
            id: 'rm-3',
            kind: 'service',
            title: 'Q3: Snapshot Time-Travel',
            body: 'PostgreSQL binary state versioning & 1-click restore',
            x: 60,
            y: 250,
            color: '#0284c7',
            updatedBy: 'Engineering',
          },
          {
            id: 'rm-4',
            kind: 'database',
            title: 'Q4: Offline Reconciliation',
            body: 'Zero-conflict local queue merge across partitioned peers',
            x: 360,
            y: 250,
            color: '#059669',
            updatedBy: 'Engineering',
          },
        ];

  doc.transact(() => {
    for (const item of seed) {
      items.set(item.id, item);
    }
  });
  return doc;
}

export function encodeDocState(doc: Y.Doc): string {
  const update = Y.encodeStateAsUpdate(doc);
  return Buffer.from(update).toString('base64');
}

export function applyBase64Update(doc: Y.Doc, b64: string, origin?: unknown): void {
  if (!b64) return;
  const buf = Buffer.from(b64, 'base64');
  Y.applyUpdate(doc, new Uint8Array(buf), origin);
}
