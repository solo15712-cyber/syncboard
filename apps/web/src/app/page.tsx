'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import {
  Wifi,
  WifiOff,
  Trash2,
  Users,
  RefreshCw,
  Columns2,
  Database,
  Server,
  StickyNote,
  ExternalLink,
  History,
  GripHorizontal,
} from 'lucide-react';

interface BoardItem {
  id: string;
  kind: 'sticky' | 'service' | 'database';
  title: string;
  body: string;
  x: number;
  y: number;
  color: string;
  updatedBy: string;
}

interface Peer {
  id: string;
  name: string;
  color: string;
}

interface CursorState {
  peerId: string;
  name: string;
  color: string;
  x: number;
  y: number;
}

interface SnapshotRow {
  id: string;
  version: number;
  bytesSize: number;
  itemCount: number;
  createdAt: string;
}

const PEER_COLORS = ['#2563eb', '#059669', '#d97706', '#db2777', '#7c3aed', '#0891b2'];

function uint8ToBase64(u8: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < u8.length; i++) binary += String.fromCharCode(u8[i]);
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export default function SyncBoardPage() {
  const [roomSlug, setRoomSlug] = useState('arch-sprint-2026');
  const [userName, setUserName] = useState('');
  const [userColor, setUserColor] = useState('#2563eb');
  const [isEmbedded, setIsEmbedded] = useState(false);
  const [splitMode, setSplitMode] = useState(false);

  const [connected, setConnected] = useState(false);
  const [merging, setMerging] = useState(false);
  const [simulatedOffline, setSimulatedOffline] = useState(false);
  const [queuedOfflineOps, setQueuedOfflineOps] = useState(0);
  const [items, setItems] = useState<BoardItem[]>([]);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [cursors, setCursors] = useState<Record<string, CursorState>>({});
  const [stateBytes, setStateBytes] = useState(0);
  const [snapshots, setSnapshots] = useState<SnapshotRow[]>([]);
  const [showSnapshots, setShowSnapshots] = useState(false);
  const [showResetModal, setShowResetModal] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  const docRef = useRef<Y.Doc | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const offlineRef = useRef(false);
  const queuedOpsRef = useRef(0);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ id: string; offsetX: number; offsetY: number } | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const intentionalCloseRef = useRef(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const r = params.get('room');
    const embedded = params.get('embed') === '1';
    if (r) setRoomSlug(r);
    setIsEmbedded(embedded);
    setUserName(embedded ? 'Peer-B (Live)' : `Dev-${Math.floor(10 + Math.random() * 89)}`);
    setUserColor(PEER_COLORS[embedded ? 1 : Math.floor(Math.random() * PEER_COLORS.length)]);
  }, []);

  const syncItemsFromDoc = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    const map = doc.getMap<BoardItem>('items');
    const arr: BoardItem[] = [];
    map.forEach((val) => arr.push(val));
    setItems(arr);
    setStateBytes(Y.encodeStateAsUpdate(doc).length);
  }, []);

  const fetchSnapshots = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/rooms/${roomSlug}/snapshots`, { cache: 'no-store' });
      if (res.ok) setSnapshots(await res.json());
    } catch {
      // ignore
    }
  }, [roomSlug]);

  const attachDocListener = useCallback((doc: Y.Doc) => {
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'remote') return;
      const b64 = uint8ToBase64(update);
      if (offlineRef.current || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        queuedOpsRef.current += 1;
        setQueuedOfflineOps(queuedOpsRef.current);
      } else {
        wsRef.current.send(JSON.stringify({ type: 'crdt_update', update: b64 }));
      }
    });
  }, []);

  const connectSocket = useCallback(() => {
    if (!userName) return;
    intentionalCloseRef.current = false;
    const activeSlug = roomSlug;
    const boundDoc = docRef.current;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws/${encodeURIComponent(activeSlug)}?name=${encodeURIComponent(userName)}&color=${encodeURIComponent(userColor)}`;

    if (wsRef.current) {
      wsRef.current.onopen = null;
      wsRef.current.onmessage = null;
      wsRef.current.onclose = null;
      wsRef.current.close();
    }

    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      if (wsRef.current !== ws) return;
      setConnected(true);
      if (boundDoc && docRef.current === boundDoc && queuedOpsRef.current > 0) {
        const mergedUpdate = uint8ToBase64(Y.encodeStateAsUpdate(boundDoc));
        ws.send(JSON.stringify({ type: 'crdt_update', update: mergedUpdate }));
        queuedOpsRef.current = 0;
        setQueuedOfflineOps(0);
      }
      setMerging(false);
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws) return;
      const msg = JSON.parse(event.data);
      if (msg.roomSlug && msg.roomSlug !== activeSlug) return;
      const doc = docRef.current;
      if (!doc) return;

      if (msg.type === 'sync_init') {
        if (msg.state) {
          Y.applyUpdate(doc, base64ToUint8(msg.state), 'remote');
          syncItemsFromDoc();
        }
        setPeers(msg.peers || []);
      } else if (msg.type === 'crdt_update' && msg.update) {
        Y.applyUpdate(doc, base64ToUint8(msg.update), 'remote');
        syncItemsFromDoc();
      } else if (msg.type === 'room_reset' && msg.state) {
        queuedOpsRef.current = 0;
        setQueuedOfflineOps(0);
        const fresh = new Y.Doc();
        Y.applyUpdate(fresh, base64ToUint8(msg.state), 'remote');
        docRef.current = fresh;
        attachDocListener(fresh);
        syncItemsFromDoc();
      } else if (msg.type === 'peers_update') {
        const nextPeers: Peer[] = msg.peers || [];
        setPeers(nextPeers);
        const activeIds = new Set(nextPeers.map((p) => p.id));
        setCursors((prev) => {
          const cleaned: Record<string, CursorState> = {};
          for (const k of Object.keys(prev)) {
            if (activeIds.has(k)) cleaned[k] = prev[k];
          }
          return cleaned;
        });
      } else if (msg.type === 'presence') {
        setCursors((prev) => ({
          ...prev,
          [msg.peerId]: {
            peerId: msg.peerId,
            name: msg.name,
            color: msg.color,
            x: msg.x,
            y: msg.y,
          },
        }));
      } else if (msg.type === 'peer_left') {
        setCursors((prev) => {
          const next = { ...prev };
          delete next[msg.peerId];
          return next;
        });
      }
    };

    if (heartbeatRef.current) clearInterval(heartbeatRef.current);
    heartbeatRef.current = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));
      }
    }, 20000);

    ws.onclose = () => {
      setConnected(false);
      if (heartbeatRef.current) clearInterval(heartbeatRef.current);
      if (!offlineRef.current && !intentionalCloseRef.current) {
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = setTimeout(() => {
          if (!offlineRef.current && !intentionalCloseRef.current) connectSocket();
        }, 1500);
      }
    };
  }, [roomSlug, userName, userColor, attachDocListener, syncItemsFromDoc]);

  useEffect(() => {
    if (!userName) return;
    queuedOpsRef.current = 0;
    setQueuedOfflineOps(0);
    setItems([]);
    setCursors({});
    setPeers([]);
    const doc = new Y.Doc();
    docRef.current = doc;
    attachDocListener(doc);
    connectSocket();
    void fetchSnapshots();

    return () => {
      intentionalCloseRef.current = true;
      if (heartbeatRef.current) clearInterval(heartbeatRef.current);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (wsRef.current) {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [roomSlug, userName, attachDocListener, connectSocket, fetchSnapshots]);

  function toggleOffline() {
    const next = !simulatedOffline;
    setSimulatedOffline(next);
    offlineRef.current = next;
    if (next) {
      wsRef.current?.close();
      setConnected(false);
      setCursors({});
      setPeers([{ id: 'local', name: userName, color: userColor }]);
    } else {
      setMerging(true);
      connectSocket();
    }
  }

  function addItem(kind: BoardItem['kind']) {
    const doc = docRef.current;
    if (!doc) return;
    const id = `${kind}-${Date.now().toString(36)}`;
    const color = kind === 'service' ? '#0284c7' : kind === 'database' ? '#059669' : '#d97706';
    let x = 70;
    let y = 80;
    for (let attempt = 0; attempt < 40; attempt++) {
      const col = attempt % 3;
      const row = Math.floor(attempt / 3);
      const cx = 70 + col * 290;
      const cy = 80 + row * 190;
      const overlaps = items.some((it) => Math.abs(it.x - cx) < 250 && Math.abs(it.y - cy) < 150);
      if (!overlaps) {
        x = cx;
        y = cy;
        break;
      }
    }
    const newItem: BoardItem = {
      id,
      kind,
      title: kind === 'service' ? 'New Microservice' : kind === 'database' ? 'New Data Store' : 'New Sticky Note',
      body: 'Click to edit text — synced via Yjs CRDT',
      x,
      y,
      color,
      updatedBy: userName,
    };
    doc.getMap<BoardItem>('items').set(id, newItem);
    syncItemsFromDoc();
  }

  function updateItem(id: string, patch: Partial<BoardItem>) {
    const doc = docRef.current;
    if (!doc) return;
    const map = doc.getMap<BoardItem>('items');
    const cur = map.get(id);
    if (!cur) return;
    map.set(id, { ...cur, ...patch, updatedBy: userName });
    syncItemsFromDoc();
  }

  function deleteItem(id: string) {
    const doc = docRef.current;
    if (!doc) return;
    doc.getMap<BoardItem>('items').delete(id);
    syncItemsFromDoc();
  }

  function handleBoardMouseMove(e: React.MouseEvent<HTMLDivElement>) {
    const rect = boardRef.current?.getBoundingClientRect();
    if (!rect) return;
    const x = Math.round(e.clientX - rect.left);
    const y = Math.round(e.clientY - rect.top);

    if (dragRef.current) {
      updateItem(dragRef.current.id, {
        x: Math.max(8, x - dragRef.current.offsetX),
        y: Math.max(8, y - dragRef.current.offsetY),
      });
    }

    if (!offlineRef.current && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'presence', x, y, name: userName }));
    }
  }

  async function confirmResetRoom() {
    setShowResetModal(false);
    await fetch(`/api/v1/rooms/${roomSlug}/reset`, { method: 'POST' });
    setToast('Board reset to clean seeded state.');
    setTimeout(() => setToast(null), 3000);
    void fetchSnapshots();
  }

  return (
    <div className="flex h-screen flex-col bg-[#faf9f6] text-stone-900">
      {/* Studio Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-stone-200/90 bg-white/90 px-4 py-2.5 backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-stone-900 text-xs font-bold text-amber-300">
              SB
            </span>
            <span className="text-sm font-bold tracking-tight text-stone-900">SyncBoard</span>
          </div>

          <select
            value={roomSlug}
            onChange={(e) => setRoomSlug(e.target.value)}
            className="rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-xs font-medium text-stone-800 focus:border-stone-400 focus:outline-none"
          >
            <option value="arch-sprint-2026">arch-sprint-2026 (Architecture)</option>
            <option value="product-roadmap">product-roadmap (Roadmap)</option>
          </select>

          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
              simulatedOffline
                ? 'border border-amber-300 bg-amber-50 text-amber-800'
                : merging
                ? 'border border-sky-300 bg-sky-50 text-sky-800'
                : connected
                ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border border-rose-200 bg-rose-50 text-rose-700'
            }`}
          >
            {simulatedOffline ? <WifiOff className="h-3 w-3" /> : <Wifi className="h-3 w-3" />}
            {simulatedOffline
              ? `OFFLINE (${queuedOfflineOps} ops queued)`
              : merging
              ? 'Merging CRDT...'
              : connected
              ? 'CRDT Live Sync'
              : 'Connecting...'}
          </span>

          <span className="hidden font-mono text-[11px] text-stone-400 sm:inline">
            Yjs {stateBytes} B
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            onClick={toggleOffline}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
              simulatedOffline
                ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                : 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
            }`}
          >
            {simulatedOffline ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
            {simulatedOffline ? 'Reconnect & Merge' : 'Go Offline'}
          </button>

          {!isEmbedded && (
            <button
              onClick={() => setSplitMode((s) => !s)}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                splitMode
                  ? 'bg-stone-900 text-white'
                  : 'border border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
              }`}
            >
              <Columns2 className="h-3.5 w-3.5" /> {splitMode ? 'Close Split View' : 'Dual-Client Split View'}
            </button>
          )}

          {!isEmbedded && (
            <>
              <button
                onClick={() => {
                  setShowSnapshots((s) => !s);
                  void fetchSnapshots();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                <History className="h-3.5 w-3.5" /> Snapshots
              </button>
              <button
                onClick={() => setShowResetModal(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Reset
              </button>
              <a
                href="/api/docs"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                API <ExternalLink className="h-3 w-3 text-stone-400" />
              </a>
            </>
          )}

          <div className="flex items-center gap-1 rounded-full border border-stone-200 bg-stone-100 px-2.5 py-1 text-xs font-semibold text-stone-700">
            <Users className="h-3.5 w-3.5 text-stone-500" />
            <span>{peers.length}</span>
          </div>
        </div>
      </header>

      {/* Main Warm Paper Canvas */}
      <div className={`grid flex-1 overflow-hidden ${splitMode ? 'grid-cols-2 divide-x divide-stone-300' : 'grid-cols-1'}`}>
        <div
          ref={boardRef}
          onMouseMove={handleBoardMouseMove}
          onMouseUp={() => {
            dragRef.current = null;
          }}
          className="studio-dot-grid relative h-full w-full overflow-auto select-none"
        >
          {simulatedOffline && (
            <div className="sticky top-0 z-20 border-b border-amber-300 bg-amber-100/95 px-4 py-1.5 text-center text-xs font-semibold text-amber-950">
              OFFLINE SANDBOX — Local edits are queued in Yjs CRDT ({queuedOfflineOps} ops) and will merge automatically on reconnect.
            </div>
          )}

          {/* True Bottom-Center FigJam Studio Dock */}
          <div className="fixed bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-2xl border border-stone-300/90 bg-white/95 px-3 py-2 shadow-2xl shadow-stone-900/15 backdrop-blur-md">
            <button
              onClick={() => addItem('sticky')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-950 transition hover:bg-amber-200"
            >
              <StickyNote className="h-3.5 w-3.5" /> + Note
            </button>
            <button
              onClick={() => addItem('service')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-100 px-3 py-1.5 text-xs font-semibold text-sky-950 transition hover:bg-sky-200"
            >
              <Server className="h-3.5 w-3.5" /> + Service
            </button>
            <button
              onClick={() => addItem('database')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-100 px-3 py-1.5 text-xs font-semibold text-emerald-950 transition hover:bg-emerald-200"
            >
              <Database className="h-3.5 w-3.5" /> + DB
            </button>
            <span className="mx-1 h-5 w-px bg-stone-200" />
            <button
              onClick={() => setZoom((z) => Math.max(0.7, Number((z - 0.1).toFixed(2))))}
              className="rounded-lg px-2 py-1 font-mono text-xs font-bold text-stone-700 hover:bg-stone-100"
              title="Zoom Out"
            >
              −
            </button>
            <button
              onClick={() => setZoom(1)}
              className="rounded-lg px-2 py-1 font-mono text-[11px] font-semibold text-stone-600 hover:bg-stone-100"
              title="Reset Zoom"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              onClick={() => setZoom((z) => Math.min(1.3, Number((z + 0.1).toFixed(2))))}
              className="rounded-lg px-2 py-1 font-mono text-xs font-bold text-stone-700 hover:bg-stone-100"
              title="Zoom In"
            >
              +
            </button>
          </div>

          {/* Tactile Board Cards */}
          {items.map((item) => {
            const isSticky = item.kind === 'sticky';
            const cardBg = isSticky
              ? 'bg-[#fef9c3] border-amber-300/80 shadow-md shadow-amber-900/5'
              : 'bg-white border-stone-200/90 shadow-md shadow-stone-900/5';
            return (
              <div
                key={item.id}
                style={{ left: Math.round(item.x * zoom), top: Math.round(item.y * zoom), transform: `scale(${zoom})`, transformOrigin: 'top left' }}
                onMouseDown={(e) => {
                  if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') {
                    return;
                  }
                  const rect = boardRef.current?.getBoundingClientRect();
                  if (!rect) return;
                  dragRef.current = {
                    id: item.id,
                    offsetX: e.clientX - rect.left - item.x,
                    offsetY: e.clientY - rect.top - item.y,
                  };
                }}
                className={`absolute w-64 cursor-grab overflow-hidden rounded-xl border transition-shadow hover:shadow-lg active:cursor-grabbing ${cardBg}`}
              >
                {!isSticky && (
                  <div style={{ backgroundColor: item.color }} className="h-1 w-full" />
                )}
                <div className="p-3.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <GripHorizontal className="h-3.5 w-3.5 text-stone-400" />
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase ${
                          isSticky
                            ? 'bg-amber-200/70 text-amber-900'
                            : item.kind === 'database'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-sky-100 text-sky-800'
                        }`}
                      >
                        {item.kind}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-medium text-stone-400">{item.updatedBy}</span>
                      <button
                        onClick={() => deleteItem(item.id)}
                        className="text-stone-400 transition hover:text-rose-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <input
                    value={item.title}
                    onChange={(e) => updateItem(item.id, { title: e.target.value })}
                    className="w-full rounded bg-transparent px-1 text-sm font-bold text-stone-900 outline-none focus:bg-white/70 focus:ring-1 focus:ring-stone-300"
                  />
                  <textarea
                    value={item.body}
                    onChange={(e) => updateItem(item.id, { body: e.target.value })}
                    rows={2}
                    className="mt-1.5 w-full resize-none rounded bg-transparent px-1 text-xs leading-relaxed text-stone-600 outline-none focus:bg-white/70 focus:ring-1 focus:ring-stone-300"
                  />
                </div>
              </div>
            );
          })}

          {/* Figma-Style SVG Pointer Cursors */}
          {Object.values(cursors).map((c) => (
            <div
              key={c.peerId}
              style={{ transform: `translate(${c.x + 8}px, ${c.y + 8}px)` }}
              className="pointer-events-none absolute left-0 top-0 z-50 transition-transform duration-75"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                <path d="M1 1L6.2 14.2L8.4 8.6L14 6.4L1 1Z" fill={c.color} stroke="#ffffff" strokeWidth="1.2" />
              </svg>
              <span
                style={{ backgroundColor: c.color }}
                className="ml-3 -mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm"
              >
                {c.name}
              </span>
            </div>
          ))}

          {/* Snapshots Drawer */}
          {showSnapshots && (
            <div className="fixed bottom-4 right-4 z-40 w-80 rounded-xl border border-stone-200 bg-white/95 p-4 shadow-2xl backdrop-blur">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-stone-900">PostgreSQL Snapshots</span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={async () => {
                      await fetch(`/api/v1/rooms/${roomSlug}/snapshots`, { method: 'POST' });
                      setToast('Snapshot saved to PostgreSQL.');
                      setTimeout(() => setToast(null), 2500);
                      void fetchSnapshots();
                    }}
                    className="rounded-md bg-emerald-700 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-emerald-800"
                  >
                    + Save Now
                  </button>
                  <button
                    onClick={() => setShowSnapshots(false)}
                    className="text-xs font-medium text-stone-500 hover:text-stone-900"
                  >
                    Close
                  </button>
                </div>
              </div>
              <div className="max-h-52 space-y-1.5 overflow-y-auto text-[11px]">
                {snapshots.map((s) => (
                  <div
                    key={s.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-stone-100 bg-stone-50 px-2.5 py-1.5 font-mono"
                  >
                    <span className="font-semibold text-stone-900">v{s.version}</span>
                    <span className="text-stone-500">{s.itemCount} items</span>
                    <span className="text-emerald-700">{s.bytesSize} B</span>
                    <button
                      onClick={async () => {
                        const res = await fetch(`/api/v1/rooms/${roomSlug}/snapshots/${s.id}/restore`, { method: 'POST' });
                        const data = await res.json();
                        setToast(data.ok ? `Restored to v${s.version} (now v${data.version})` : 'Restore failed');
                        setTimeout(() => setToast(null), 3000);
                        void fetchSnapshots();
                      }}
                      className="rounded bg-stone-900 px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-stone-700"
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {splitMode && !isEmbedded && (
          <iframe
            src={`/?room=${encodeURIComponent(roomSlug)}&embed=1`}
            title="SyncBoard Peer B"
            className="h-full w-full border-0 bg-[#faf9f6]"
          />
        )}
      </div>

      {toast && (
        <div className="fixed bottom-4 left-4 z-50 rounded-xl border border-stone-200 bg-stone-900 px-4 py-2.5 text-xs font-medium text-white shadow-xl">
          {toast}
        </div>
      )}

      {showResetModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/40 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-xl border border-stone-200 bg-white p-6 shadow-2xl">
            <h3 className="text-base font-bold text-stone-950">Reset SyncBoard Room?</h3>
            <p className="mt-2 text-xs leading-relaxed text-stone-600">
              This will restore <strong>{roomSlug}</strong> to its clean seeded cards for all connected peers.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                onClick={() => setShowResetModal(false)}
                className="rounded-lg border border-stone-200 bg-white px-4 py-2 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                Cancel
              </button>
              <button
                onClick={() => void confirmResetRoom()}
                className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-rose-700"
              >
                Confirm Reset
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
