import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import * as Y from 'yjs';
import Redis from 'ioredis';
import * as crypto from 'crypto';
import { WebSocket } from 'ws';
import { PrismaService } from '../prisma/prisma.service';
import { applyBase64Update, createSeededDoc, encodeDocState } from './crdt.helpers';

interface PeerClient {
  id: string;
  name: string;
  color: string;
  ws: WebSocket;
}

interface RoomState {
  slug: string;
  doc: Y.Doc;
  peers: Map<string, PeerClient>;
  persistTimer: NodeJS.Timeout | null;
  opsCount: number;
}

@Injectable()
export class CrdtService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(CrdtService.name);
  private readonly instanceId = crypto.randomBytes(4).toString('hex');
  private readonly rooms = new Map<string, RoomState>();
  private pub!: Redis;
  private sub!: Redis;

  constructor(private readonly prisma: PrismaService) {}

  private buildRedis(): Redis {
    return new Redis({
      host: process.env.REDIS_HOST || '127.0.0.1',
      port: Number(process.env.REDIS_PORT || 6385),
      password: process.env.REDIS_PASSWORD || undefined,
      db: Number(process.env.REDIS_DB || 1),
    });
  }

  async onModuleInit() {
    this.pub = this.buildRedis();
    this.sub = this.buildRedis();

    await this.sub.psubscribe('syncboard:room:*');
    this.sub.on('pmessage', (_pattern, channel, message) => {
      try {
        const parsed = JSON.parse(message) as {
          instanceId: string;
          roomSlug: string;
          type: 'crdt_update' | 'presence';
          payload: any;
        };
        if (parsed.instanceId === this.instanceId) return;
        const room = this.rooms.get(parsed.roomSlug);
        if (!room) return;
        if (parsed.type === 'crdt_update' && typeof parsed.payload?.update === 'string') {
          applyBase64Update(room.doc, parsed.payload.update, 'redis');
          this.broadcastToRoom(room, { type: 'crdt_update', update: parsed.payload.update });
        } else if (parsed.type === 'presence') {
          this.broadcastToRoom(room, { type: 'presence', ...parsed.payload });
        }
      } catch (err: any) {
        this.logger.warn(`Redis message error on ${channel}: ${err?.message}`);
      }
    });

    await this.ensureSeedRooms();
  }

  async onModuleDestroy() {
    for (const room of this.rooms.values()) {
      if (room.persistTimer) clearTimeout(room.persistTimer);
      await this.persistRoom(room.slug);
    }
    if (this.sub) await this.sub.quit();
    if (this.pub) await this.pub.quit();
  }

  private async ensureSeedRooms() {
    const existing = await this.prisma.room.count();
    if (existing > 0) return;

    const archDoc = createSeededDoc('architecture');
    const archB64 = encodeDocState(archDoc);
    const roadDoc = createSeededDoc('roadmap');
    const roadB64 = encodeDocState(roadDoc);

    const r1 = await this.prisma.room.create({
      data: {
        slug: 'arch-sprint-2026',
        title: 'System Architecture Board',
        description: 'Live CRDT diagram & sticky notes synced over Redis Pub/Sub',
        version: 1,
        stateBase64: archB64,
        bytesSize: Buffer.from(archB64, 'base64').length,
      },
    });

    await this.prisma.roomSnapshot.create({
      data: {
        roomId: r1.id,
        version: 1,
        bytesSize: r1.bytesSize,
        itemCount: archDoc.getMap('items').size,
        stateBase64: archB64,
      },
    });

    const r2 = await this.prisma.room.create({
      data: {
        slug: 'product-roadmap',
        title: 'Product Design & Roadmap',
        description: 'Collaborative planning canvas with offline reconciliation',
        version: 1,
        stateBase64: roadB64,
        bytesSize: Buffer.from(roadB64, 'base64').length,
      },
    });

    await this.prisma.roomSnapshot.create({
      data: {
        roomId: r2.id,
        version: 1,
        bytesSize: r2.bytesSize,
        itemCount: roadDoc.getMap('items').size,
        stateBase64: roadB64,
      },
    });
  }

  async getOrLoadRoom(slug: string): Promise<RoomState> {
    const cached = this.rooms.get(slug);
    if (cached) return cached;

    let dbRoom = await this.prisma.room.findUnique({ where: { slug } });
    if (!dbRoom) {
      const fresh = createSeededDoc('architecture');
      const b64 = encodeDocState(fresh);
      dbRoom = await this.prisma.room.create({
        data: {
          slug,
          title: slug,
          description: 'Collaborative CRDT room',
          version: 1,
          stateBase64: b64,
          bytesSize: Buffer.from(b64, 'base64').length,
        },
      });
    }

    const doc = new Y.Doc();
    if (dbRoom.stateBase64) {
      applyBase64Update(doc, dbRoom.stateBase64, 'db');
    }

    const state: RoomState = {
      slug,
      doc,
      peers: new Map(),
      persistTimer: null,
      opsCount: 0,
    };
    this.rooms.set(slug, state);
    return state;
  }

  async handleConnection(ws: WebSocket, slug: string, peerName: string, peerColor: string) {
    const room = await this.getOrLoadRoom(slug);
    const peerId = crypto.randomBytes(4).toString('hex');
    const peer: PeerClient = { id: peerId, name: peerName, color: peerColor, ws };
    room.peers.set(peerId, peer);

    // Send initial full CRDT state
    this.sendSafe(ws, {
      type: 'sync_init',
      peerId,
      roomSlug: slug,
      state: encodeDocState(room.doc),
      peers: this.serializePeers(room),
      opsCount: room.opsCount,
    });

    this.broadcastPeers(room);

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          update?: string;
          x?: number;
          y?: number;
          name?: string;
        };

        if (msg.type === 'ping') {
          this.sendSafe(ws, { type: 'pong' });
          return;
        }
        if (msg.type === 'crdt_update' && typeof msg.update === 'string') {
          applyBase64Update(room.doc, msg.update, peerId);
          room.opsCount += 1;
          this.broadcastToRoom(room, { type: 'crdt_update', update: msg.update, senderId: peerId }, peerId);
          void this.pub.publish(
            `syncboard:room:${slug}`,
            JSON.stringify({
              instanceId: this.instanceId,
              roomSlug: slug,
              type: 'crdt_update',
              payload: { update: msg.update },
            }),
          );
          this.schedulePersist(room);
        } else if (msg.type === 'presence' && typeof msg.x === 'number' && typeof msg.y === 'number') {
          if (msg.name) peer.name = msg.name;
          const presencePayload = {
            peerId,
            name: peer.name,
            color: peer.color,
            x: msg.x,
            y: msg.y,
          };
          this.broadcastToRoom(room, { type: 'presence', ...presencePayload }, peerId);
          void this.pub.publish(
            `syncboard:room:${slug}`,
            JSON.stringify({
              instanceId: this.instanceId,
              roomSlug: slug,
              type: 'presence',
              payload: presencePayload,
            }),
          );
        }
      } catch (err: any) {
        this.logger.warn(`WS parse error: ${err?.message}`);
      }
    });

    ws.on('close', () => {
      room.peers.delete(peerId);
      this.broadcastToRoom(room, { type: 'peer_left', peerId });
      this.broadcastPeers(room);
    });
  }

  private schedulePersist(room: RoomState) {
    if (room.persistTimer) clearTimeout(room.persistTimer);
    room.persistTimer = setTimeout(() => {
      void this.persistRoom(room.slug);
    }, 1200);
  }

  private async persistRoom(slug: string) {
    const room = this.rooms.get(slug);
    if (!room) return;
    const b64 = encodeDocState(room.doc);
    const bytesSize = Buffer.from(b64, 'base64').length;
    const itemCount = room.doc.getMap('items').size;

    const updated = await this.prisma.room.update({
      where: { slug },
      data: {
        stateBase64: b64,
        bytesSize,
        version: { increment: 1 },
      },
    });

    await this.prisma.roomSnapshot.create({
      data: {
        roomId: updated.id,
        version: updated.version,
        bytesSize,
        itemCount,
        stateBase64: b64,
      },
    });
  }

  private serializePeers(room: RoomState) {
    return Array.from(room.peers.values()).map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
    }));
  }

  private broadcastPeers(room: RoomState) {
    this.broadcastToRoom(room, {
      type: 'peers_update',
      peers: this.serializePeers(room),
      opsCount: room.opsCount,
    });
  }

  private broadcastToRoom(room: RoomState, data: Record<string, unknown>, excludePeerId?: string) {
    const payload = JSON.stringify(data);
    for (const peer of room.peers.values()) {
      if (excludePeerId && peer.id === excludePeerId) continue;
      if (peer.ws.readyState === WebSocket.OPEN) {
        peer.ws.send(payload);
      }
    }
  }

  private sendSafe(ws: WebSocket, data: Record<string, unknown>) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(data));
    }
  }

  async listRooms() {
    const dbRooms = await this.prisma.room.findMany({ orderBy: { createdAt: 'asc' } });
    return dbRooms.map((r) => {
      const active = this.rooms.get(r.slug);
      return {
        id: r.id,
        slug: r.slug,
        title: r.title,
        description: r.description,
        version: r.version,
        bytesSize: r.bytesSize,
        activePeers: active ? active.peers.size : 0,
        updatedAt: r.updatedAt,
      };
    });
  }

  async getSnapshots(slug: string) {
    const room = await this.prisma.room.findUnique({ where: { slug } });
    if (!room) return [];
    const rows = await this.prisma.roomSnapshot.findMany({
      where: { roomId: room.id, NOT: { stateBase64: '' } },
      orderBy: { createdAt: 'desc' },
      take: 15,
    });
    return rows.map((r) => ({
      id: r.id,
      version: r.version,
      bytesSize: r.bytesSize,
      itemCount: r.itemCount,
      createdAt: r.createdAt,
    }));
  }

  async resetRoom(slug: string) {
    const kind = slug === 'product-roadmap' ? 'roadmap' : 'architecture';
    const freshDoc = createSeededDoc(kind);
    const b64 = encodeDocState(freshDoc);
    const bytesSize = Buffer.from(b64, 'base64').length;

    const updated = await this.prisma.room.update({
      where: { slug },
      data: { stateBase64: b64, bytesSize, version: { increment: 1 } },
    });

    await this.prisma.roomSnapshot.create({
      data: {
        roomId: updated.id,
        version: updated.version,
        bytesSize,
        itemCount: freshDoc.getMap('items').size,
        stateBase64: b64,
      },
    });

    const active = this.rooms.get(slug);
    if (active) {
      if (active.persistTimer) { clearTimeout(active.persistTimer); active.persistTimer = null; }
      active.doc = freshDoc;
      active.opsCount = 0;
      this.broadcastToRoom(active, { type: 'room_reset', state: b64 });
    }

    return { ok: true, slug, version: updated.version };
  }

  async createManualSnapshot(slug: string) {
    await this.getOrLoadRoom(slug);
    await this.persistRoom(slug);
    return this.getSnapshots(slug);
  }

  async restoreSnapshot(slug: string, snapshotId: string) {
    const snap = await this.prisma.roomSnapshot.findUnique({ where: { id: snapshotId } });
    if (!snap || !snap.stateBase64) {
      return { ok: false, message: 'Snapshot not found or has no state' };
    }
    const restoredDoc = new Y.Doc();
    applyBase64Update(restoredDoc, snap.stateBase64, 'restore');
    const b64 = encodeDocState(restoredDoc);
    const bytesSize = Buffer.from(b64, 'base64').length;

    const updated = await this.prisma.room.update({
      where: { slug },
      data: { stateBase64: b64, bytesSize, version: { increment: 1 } },
    });

    await this.prisma.roomSnapshot.create({
      data: {
        roomId: updated.id,
        version: updated.version,
        bytesSize,
        itemCount: restoredDoc.getMap('items').size,
        stateBase64: b64,
      },
    });

    const active = this.rooms.get(slug);
    if (active) {
      if (active.persistTimer) { clearTimeout(active.persistTimer); active.persistTimer = null; }
      active.doc = restoredDoc;
      this.broadcastToRoom(active, { type: 'room_reset', state: b64 });
    }
    return { ok: true, slug, restoredFromVersion: snap.version, version: updated.version };
  }
}
