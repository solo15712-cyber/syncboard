# SyncBoard — Real-Time Multiplayer CRDT Workspace

[![Live Demo](https://img.shields.io/badge/Live_Demo-sync.iranmatrixhub.online-10B981?style=for-the-badge)](https://sync.iranmatrixhub.online)
[![API Docs](https://img.shields.io/badge/API_Docs-Swagger_UI-2563EB?style=for-the-badge)](https://sync.iranmatrixhub.online/api/docs)

> **Live Demo:** [https://sync.iranmatrixhub.online](https://sync.iranmatrixhub.online) | **API Docs:** [https://sync.iranmatrixhub.online/api/docs](https://sync.iranmatrixhub.online/api/docs)

Conflict-free multiplayer whiteboard and collaborative architecture workspace built with **NestJS**, **Next.js 15**, **Yjs (CRDT)**, **WebSockets**, **Redis Pub/Sub**, and **PostgreSQL (Prisma)**.

## Core Engineering Highlights
- **Conflict-Free Replicated Data Types (Yjs CRDT):** Concurrent edits and offline changes merge deterministically without locks or data loss.
- **Offline-First Simulation:** Built-in **Go Offline** toggle lets reviewers queue edits locally and watch automatic CRDT reconciliation on reconnect.
- **Horizontal Scaling via Redis Pub/Sub:** Binary Yjs state updates broadcast across server instances via Redis channels.
- **PostgreSQL Binary Snapshot Persistence:** Debounced CRDT state snapshots stored in PostgreSQL with version history and 1-click room reset.
- **Live Presence & Cursors:** Low-latency multi-user cursor tracking and 1-click **Open Dual-Client Split View** for instant testing on a single screen.

## Quick Start (Docker)
```bash
cp .env.example .env
docker compose up --build -d
```
- **Workspace UI:** `http://localhost:3021`
- **API & Swagger Docs:** `http://localhost:4021/api/docs`
